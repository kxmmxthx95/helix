// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { schemaDb } from "../api/testdb";
import { applyEmployeeEndDates, autoClockOutOpenRecords, autoSubmitExpiredExamAttempts } from "./jobs";

let raw: ReturnType<typeof schemaDb>["raw"];
let d1: D1Database;
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
const rows = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as Record<string, any>[];
function ins(table: string, v: Record<string, unknown>) {
  const cols = raw.prepare(`SELECT name, type, "notnull" nn, dflt_value d, pk FROM pragma_table_info('${table}')`).all() as { name: string; type: string; nn: number; d: unknown; pk: number }[];
  const row: Record<string, unknown> = { ...v };
  for (const c of cols) if (!(c.name in row) && c.nn && c.d === null && !c.pk) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 1 : "x";
  run(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, ...Object.values(row));
}
beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  d1 = t.d1;
  run("INSERT INTO departments(id,code,name) VALUES ('d','SEC','x')");
});

describe("exam-auto-submit", () => {
  const attempt = (id: string, started: string, extra: object = {}) => ins("exam_attempts", { id, session_id: "e1", student_id: "s-" + id, status: "in_progress", started_at: started, ...extra });
  beforeEach(() => {
    ins("exam_sessions", { id: "e1", closes_at: "2026-11-30T05:00:00.000Z", duration_minutes: 60 });
    ins("exam_questions", { id: "q1", subject_id: "sub", question_type: "short_answer", correct_answer: "yes" });
    ins("exam_session_questions", { session_id: "e1", question_id: "q1", points: 3 });
  });

  it("submits at the deadline (start + duration, or the closing time if earlier), grades, and leaves attempts that are still within the grace period", async () => {
    attempt("a1", "2026-11-30T03:00:00.000Z"); // deadline 04:00, 2+ minutes ago at 04:05
    ins("exam_attempt_answers", { attempt_id: "a1", question_id: "q1", short_answer: " YES " });
    attempt("a2", "2026-11-30T04:30:00.000Z"); // deadline 05:00 (closing), still in the future at 04:05
    attempt("a3", "2026-11-30T03:05:00.000Z"); // deadline 04:05: not yet 2 minutes past
    expect(await autoSubmitExpiredExamAttempts(d1, { iso: "2026-11-30T04:05:30.000Z" })).toBe(1);
    expect(rows("SELECT id, status, submitted_at, score FROM exam_attempts ORDER BY id")).toEqual([
      { id: "a1", status: "submitted", submitted_at: "2026-11-30T04:00:00.000Z", score: 3 },
      { id: "a2", status: "in_progress", submitted_at: null, score: null },
      { id: "a3", status: "in_progress", submitted_at: null, score: null },
    ]);
    expect(rows("SELECT is_correct, points_awarded FROM exam_attempt_answers")).toEqual([{ is_correct: 1, points_awarded: 3 }]);
  });

  it("closing time wins over a longer duration; no duration means only the closing time counts; running it twice changes nothing", async () => {
    run("UPDATE exam_sessions SET duration_minutes = 600");
    attempt("a1", "2026-11-30T03:00:00.000Z");
    expect(await autoSubmitExpiredExamAttempts(d1, { iso: "2026-11-30T05:01:00.000Z" })).toBe(0); // closes 05:00, only 1 minute past
    expect(await autoSubmitExpiredExamAttempts(d1, { iso: "2026-11-30T05:03:00.000Z" })).toBe(1);
    expect(rows("SELECT submitted_at FROM exam_attempts")).toEqual([{ submitted_at: "2026-11-30T05:00:00.000Z" }]);
    expect(await autoSubmitExpiredExamAttempts(d1, { iso: "2026-11-30T09:00:00.000Z" })).toBe(0);
    run("UPDATE exam_sessions SET duration_minutes = NULL");
    attempt("a9", "2026-11-30T01:00:00.000Z");
    expect(await autoSubmitExpiredExamAttempts(d1, { iso: "2026-11-30T05:01:00.000Z" })).toBe(0);
  });
});

describe("auto-clock-out", () => {
  beforeEach(() => {
    run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES ('p1','a','b','d'), ('p2','a','b',NULL)");
    ins("department_settings", { department_id: "d", work_end_time: "17:00:00" });
    ins("time_clock_records", { id: "t-old", profile_id: "p1", date: "2026-11-27", clock_in_time: "2026-11-27T01:00:00.000Z" });
    ins("time_clock_records", { id: "t-today", profile_id: "p1", date: "2026-11-30", clock_in_time: "2026-11-30T01:00:00.000Z" });
    ins("time_clock_records", { id: "t-nodept", profile_id: "p2", date: "2026-11-27", clock_in_time: "2026-11-27T01:00:00.000Z" });
  });
  const out = () => rows("SELECT id, clock_out_time, auto_clock_out FROM time_clock_records ORDER BY id");

  it("closes earlier days at the end of work (Bangkok time), and today only 30 minutes after it", async () => {
    await autoClockOutOpenRecords(d1, { iso: "2026-11-30T10:20:00.000Z" }); // 17:20 in Bangkok: not yet
    expect(out().filter((r) => r.clock_out_time).map((r) => r.id)).toEqual(["t-old"]);
    expect(out().find((r) => r.id === "t-old")).toMatchObject({ clock_out_time: "2026-11-27T10:00:00.000Z", auto_clock_out: 1 });
    await autoClockOutOpenRecords(d1, { iso: "2026-11-30T10:30:00.000Z" }); // 17:30
    expect(out().find((r) => r.id === "t-today")).toMatchObject({ clock_out_time: "2026-11-30T10:00:00.000Z", auto_clock_out: 1 });
    expect(out().find((r) => r.id === "t-nodept")!.clock_out_time).toBeNull(); // no department settings
  });

  it("never clocks out before the clock-in", async () => {
    run("UPDATE time_clock_records SET clock_in_time = '2026-11-27T12:00:00.000Z' WHERE id = 't-old'"); // clocked in at 19:00, after the end of work
    await autoClockOutOpenRecords(d1, { iso: "2026-11-30T10:30:00.000Z" });
    expect(out().find((r) => r.id === "t-old")!.clock_out_time).toBe("2026-11-27T12:00:00.000Z");
  });
});

describe("employee-end-dates", () => {
  it("deactivates people whose position ended before today", async () => {
    run("INSERT INTO profiles(id,first_name,last_name,is_active) VALUES ('p1','a','b',1), ('p2','a','b',1), ('p3','a','b',1)");
    ins("employee_positions", { profile_id: "p1", end_date: "2026-11-29" });
    ins("employee_positions", { profile_id: "p2", end_date: "2026-11-30" });
    await applyEmployeeEndDates(d1, { iso: "2026-11-30T03:00:00.000Z" });
    expect(rows("SELECT id, is_active FROM profiles ORDER BY id")).toEqual([{ id: "p1", is_active: 0 }, { id: "p2", is_active: 1 }, { id: "p3", is_active: 1 }]);
  });
});
