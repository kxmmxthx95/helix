import { gradeStatements, gradebookStatements } from "../rpc/exam";
import type { Sql } from "../api/compile";

/**
 * The pg_cron jobs, as D1 SQL. They act as the system (no `_ctx.uid`), like the SECURITY DEFINER functions did: the audit triggers stay quiet.
 * `now` is injectable so tests (and the parity runs against Postgres) can pin the clock.
 */
export interface Clock { iso: string }
export const clockNow = (): Clock => ({ iso: new Date().toISOString() });

const FMT = "%Y-%m-%dT%H:%M:%fZ";
type Db = D1Database;
const run = (db: Db, stmts: Sql[]) => db.batch(stmts.map((s) => db.prepare(s.sql).bind(...s.params)));

/** exam-auto-submit (every minute): attempts still in progress two minutes past their deadline (closing time or start + duration) are submitted at the deadline and graded. One bad attempt does not block the rest. */
export async function autoSubmitExpiredExamAttempts(db: Db, clock: Clock = clockNow()): Promise<number> {
  const due = (await db.prepare(
    `SELECT ea.id, MIN(es.closes_at, strftime('${FMT}', ea.started_at, '+' || COALESCE(es.duration_minutes, 100000) || ' minutes')) AS deadline
       FROM exam_attempts ea JOIN exam_sessions es ON es.id = ea.session_id
      WHERE ea.status = 'in_progress'
        AND MIN(es.closes_at, strftime('${FMT}', ea.started_at, '+' || COALESCE(es.duration_minutes, 100000) || ' minutes')) < strftime('${FMT}', ?, '-2 minutes')`,
  ).bind(clock.iso).all<{ id: string; deadline: string }>()).results ?? [];
  let n = 0;
  const reader = {
    one: async (sql: string, ...p: unknown[]) => (await db.prepare(sql).bind(...p).first()) as never,
    read: async (stmts: Sql[]) => (await run(db, stmts)).map((r) => (r.results ?? []) as Record<string, unknown>[]),
  };
  for (const r of due) {
    try {
      await run(db, [
        { sql: `UPDATE exam_attempts SET status = 'submitted', submitted_at = ? WHERE id = ? AND status = 'in_progress'`, params: [r.deadline, r.id] },
        ...gradeStatements(r.id),
        ...(await gradebookStatements(reader, r.id)), // grade_exam_attempt synced to the gradebook in Postgres too
      ]);
      n++;
    } catch (e) {
      console.warn(`auto submit failed for attempt ${r.id}: ${(e as Error).message}`);
    }
  }
  return n;
}

/** auto-clock-out (every 5 minutes): open time-clock records are closed at the department's end of work (never before the clock-in), a day later or 30 minutes after it today. */
export async function autoClockOutOpenRecords(db: Db, clock: Clock = clockNow()): Promise<void> {
  await db.prepare(
    `UPDATE time_clock_records SET
       clock_out_time = MAX(clock_in_time, strftime('${FMT}', date || ' ' || (SELECT ds.work_end_time FROM department_settings ds JOIN profiles p ON p.department_id = ds.department_id WHERE p.id = time_clock_records.profile_id), '-7 hours')),
       auto_clock_out = 1
     WHERE clock_in_time IS NOT NULL AND clock_out_time IS NULL
       AND EXISTS (SELECT 1 FROM profiles p JOIN department_settings ds ON ds.department_id = p.department_id
                    WHERE p.id = time_clock_records.profile_id AND ds.work_end_time IS NOT NULL
                      AND (time_clock_records.date < date(?1, '+7 hours')
                           OR (time_clock_records.date = date(?1, '+7 hours') AND strftime('%H:%M:%S', ?1, '+7 hours') >= strftime('%H:%M:%S', '2000-01-01 ' || ds.work_end_time, '+30 minutes'))))`,
  ).bind(clock.iso).run();
}

/** employee-end-dates (daily): staff whose position ended before today become inactive. */
export async function applyEmployeeEndDates(db: Db, clock: Clock = clockNow()): Promise<void> {
  await db.prepare(
    `UPDATE profiles SET is_active = 0 WHERE is_active AND id IN (SELECT profile_id FROM employee_positions WHERE end_date < date(?))`,
  ).bind(clock.iso).run();
}
