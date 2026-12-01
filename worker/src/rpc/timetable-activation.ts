import type { Sql } from "../api/compile";
import { computeSlots, eventApplies, type GridEntry, type PlanEvent, type Scoped } from "../../../src/lib/planGrid";
import { NOW, fail } from "./common";
import type { Ctx, Rpc } from "./index";
import { bkkToday, mayEditVersion } from "./timetable";

/**
 * Switching a department to a draft timetable from a date D (docs/timetable-versions.md). One transaction:
 *  - untaught plan slots from D on stay where their period still exists, else move to the next free period of the new timetable after their old place
 *    (in order, topics and notes with them);
 *    topics that find no period are dropped (kept in the activation record, so undo brings them back)
 *  - pending period covers from D on whose period is not in the new timetable are cancelled
 *  - the teachers are told (LINE queue)
 *  - the draft becomes active from D. Until D the switch can be undone.
 * Everything that moves is recorded in timetable_activation_moves / _dropped / _covers.
 * The plan-mirroring triggers stand down meanwhile (_ctx.fixing = 1), because every assignment's plan is moved here, by its own grid.
 */

const s = (c: Ctx, k: string) => String(c.args[k] ?? "");
const thaiDate = (d: string) => `${Number(d.slice(8, 10))}/${Number(d.slice(5, 7))}/${Number(d.slice(0, 4)) + 543}`;
function chunks<T>(list: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
}
const CHUNK = 300; // rows per statement: a bound value is at most ~100 KB on D1

type Unit = { id: string; a: string; d: string; p: number; n: number; done: boolean; note: string | null };
interface Plan {
  department: string;
  version: string;
  from: string;
  moves: { id: string; od: string; op: number; nd: string; np: number }[];
  dropped: { id: string; a: string; topics: number }[];
  skipped: { a: string; why: "locked" | "no_term" }[];
  cancel: { id: string; staff: string; requester: string; date: string }[];
  confirmedOnRemoved: number;
  teachers: string[];
  messages: { p: string; m: string }[];
  summary: { assignments: number; moved: number; dropped_slots: number; dropped_topics: number; skipped: number; covers_cancelled: number; confirmed_covers_on_removed_slots: number; teachers: number };
}

async function plan(c: Ctx, version: string, from: string): Promise<Plan> {
  const v = await c.one<{ id: string; department_id: string; status: string }>(`SELECT id, department_id, status FROM timetable_versions WHERE id = ?`, version);
  if (!v) fail("ไม่พบตารางสอนนี้");
  if (v!.status !== "draft") fail("ตารางนี้ถูกใช้งานแล้ว");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || new Date(`${from}T00:00:00Z`).toISOString().slice(0, 10) !== from) fail("วันที่เริ่มใช้ไม่ถูกต้อง");
  if (from <= bkkToday()) fail("วันที่เริ่มใช้ต้องเป็นพรุ่งนี้หรือหลังจากนั้น");
  const dept = v!.department_id;
  const last = await c.one<{ m: string | null }>(`SELECT MAX(effective_from) AS m FROM timetable_versions WHERE department_id = ? AND status = 'active'`, dept);
  if (last?.m && from <= last.m) fail(`วันที่เริ่มใช้ต้องอยู่หลังตารางที่ใช้อยู่ล่าสุด (${thaiDate(last.m)})`);
  if (await c.one(`SELECT 1 AS v FROM timetable_activations WHERE version_id = ? AND undone_at IS NULL`, version)) fail("ตารางนี้ถูกตั้งให้เริ่มใช้แล้ว");

  // the new timetable
  const slots = await c.all<{ a: string; d: number; p: number; g: string }>(
    `SELECT x.teaching_assignment_id AS a, x.day_of_week AS d, x.period_no AS p, x.grade_level_id AS g
       FROM timetable_version_entries m JOIN schedule_entry_ctx x ON x.entry_id = m.entry_id WHERE m.version_id = ?`, version);
  if (slots.length === 0) fail("ตารางร่างนี้ยังไม่มีคาบเรียน");
  const periods = await c.all<{ d: number; p: number; g: string | null; s: string; e: string }>(
    `SELECT day_of_week AS d, period_no AS p, grade_level_id AS g, start_time AS s, end_time AS e FROM period_definitions WHERE version_id = ?`, version);
  const timeOf = (d: number, p: number, g: string) => {
    const rows = periods.filter((x) => x.d === d && x.p === p);
    return rows.find((x) => x.g === g) ?? rows.find((x) => !x.g);
  };
  const byAssignment = new Map<string, { entries: GridEntry[]; grade: string }>();
  for (const x of slots) {
    const t = timeOf(x.d, x.p, x.g);
    const cur = byAssignment.get(x.a) ?? { entries: [], grade: x.g };
    cur.entries.push({ day_of_week: x.d, period_no: x.p, ...(t ? { start_time: t.s, end_time: t.e } : {}) });
    byAssignment.set(x.a, cur);
  }

  // events, scoped like the app does
  const evs = await c.all<{ id: string; start_date: string; end_date: string; students_attend: number; replaces_classes: number; start_time: string | null; end_time: string | null }>(
    `SELECT id, start_date, end_date, students_attend, replaces_classes, start_time, end_time FROM academic_events WHERE end_date >= ?`, from);
  const evDept = await c.all<{ event_id: string; department_id: string }>(`SELECT event_id, department_id FROM academic_event_departments`);
  const evGrade = await c.all<{ event_id: string; grade_level_id: string }>(`SELECT event_id, grade_level_id FROM academic_event_grade_levels`);
  const events: (PlanEvent & Scoped)[] = evs.map((e) => ({
    start_date: e.start_date, end_date: e.end_date, students_attend: !!e.students_attend, replaces_classes: !!e.replaces_classes, start_time: e.start_time, end_time: e.end_time,
    departmentIds: evDept.filter((x) => x.event_id === e.id).map((x) => x.department_id),
    gradeLevelIds: evGrade.filter((x) => x.event_id === e.id).map((x) => x.grade_level_id),
  }));

  // the plans of the department from D on
  const rows = await c.all<{ id: string; a: string; d: string; p: number; n: number; done: number; note: string | null; year: number; term: number | null; grade: string; teacher: string | null }>(
    `SELECT sl.id, sl.teaching_assignment_id AS a, sl.slot_date AS d, sl.period_no AS p, (SELECT COUNT(*) FROM teaching_plan_slot_topics x WHERE x.slot_id = sl.id) AS n,
            (sl.completed_at IS NOT NULL) AS done, sl.note, ta.academic_year AS year, ta.term, gl.id AS grade, ta.teacher_id AS teacher
       FROM teaching_plan_slots sl JOIN teaching_assignments ta ON ta.id = sl.teaching_assignment_id
       JOIN classrooms cl ON cl.id = ta.classroom_id JOIN grade_levels gl ON gl.id = cl.grade_level_id
      WHERE gl.department_id = ? AND sl.slot_date >= ? ORDER BY sl.teaching_assignment_id, sl.slot_date, sl.period_no`, dept, from);
  const terms = await c.all<{ year: number; type: string; start: string | null; end: string | null; status: string }>(
    `SELECT academic_year AS year, term_type AS type, start_date AS start, end_date AS end, status FROM academic_terms WHERE department_id = ?`, dept);

  const moves: Plan["moves"] = [], dropped: Plan["dropped"] = [], skipped: Plan["skipped"] = [];
  const perTeacher = new Map<string, { moved: number; topics: number }>();
  const assignments = [...new Set(rows.map((r) => r.a))];
  for (const a of assignments) {
    const mine = rows.filter((r) => r.a === a);
    const units: Unit[] = mine.filter((r) => !r.done && r.n > 0).map((r) => ({ id: r.id, a, d: r.d, p: r.p, n: r.n, done: false, note: r.note }));
    if (units.length === 0) continue;
    const first = mine[0]!;
    const own = terms.filter((t) => t.year === first.year && t.start && t.end && (first.term === null ? t.type !== "summer" : t.type === (first.term === 1 ? "term1" : "term2")));
    if (own.length === 0) { skipped.push({ a, why: "no_term" }); continue; }
    if (terms.some((t) => t.year === first.year && (first.term === null || t.type === (first.term === 1 ? "term1" : "term2")) && (t.status === "locked" || t.status === "archived"))) { skipped.push({ a, why: "locked" }); continue; }
    const end = own.map((t) => t.end as string).sort().reverse()[0] as string;
    const start = own.map((t) => t.start as string).sort()[0] as string;
    const timetable = byAssignment.get(a);
    const cells = !timetable || end < from ? [] : computeSlots({ start: start > from ? start : from, end }, timetable.entries, events.filter((e) => eventApplies(e, dept, first.grade)));
    // cells already taken by a taught slot or a slot with a note stay as they are
    const taken = new Set(mine.filter((r) => r.done || (r.n === 0 && (r.note ?? "") !== "")).map((r) => `${r.d}#${r.p}`));
    const free = cells.filter((x) => !taken.has(`${x.date}#${x.periodNo}`));
    const tally = perTeacher.get(first.teacher ?? "") ?? { moved: 0, topics: 0 };
    // Each unit stays where it is when its period still exists; otherwise it goes to the next free period after its old place. Order is kept
    // (never earlier than the unit before it) and a unit with no period left is dropped, together with all that follow it.
    let j = 0;
    for (const u of units) {
      while (j < free.length && (free[j]!.date < u.d || (free[j]!.date === u.d && free[j]!.periodNo < u.p))) j++;
      const to = free[j];
      if (!to) { dropped.push({ id: u.id, a, topics: u.n }); tally.topics += u.n; continue; }
      j++;
      if (to.date !== u.d || to.periodNo !== u.p) { moves.push({ id: u.id, od: u.d, op: u.p, nd: to.date, np: to.periodNo }); tally.moved += 1; }
    }
    if (first.teacher) perTeacher.set(first.teacher, tally);
  }

  // covers
  const coverSql = (status: string) => `SELECT ac.id, ac.cover_staff_id AS staff, lr.profile_id AS requester, ac.date
      FROM attendance_covers ac JOIN leave_requests lr ON lr.id = ac.leave_request_id
     WHERE ac.status = '${status}' AND ac.date >= ? AND ac.schedule_entry_id IS NOT NULL
       AND ac.schedule_entry_id IN (SELECT entry_id FROM schedule_entry_ctx WHERE department_id = ?)
       AND NOT EXISTS (SELECT 1 FROM timetable_version_entries m WHERE m.version_id = ? AND m.entry_id = ac.schedule_entry_id)`;
  const cancel = await c.all<{ id: string; staff: string; requester: string; date: string }>(coverSql("pending"), from, dept, version);
  const confirmedOnRemoved = (await c.all(coverSql("confirmed"), from, dept, version)).length;

  // who is told
  const teachers = [...new Set((await c.all<{ t: string }>(
    `SELECT DISTINCT ta.teacher_id AS t FROM timetable_version_entries m JOIN schedule_entry_ctx x ON x.entry_id = m.entry_id
       JOIN teaching_assignments ta ON ta.id = x.teaching_assignment_id WHERE m.version_id = ? AND ta.teacher_id IS NOT NULL`, version)).map((r) => r.t))];
  const messages: Plan["messages"] = teachers.map((t) => {
    const x = perTeacher.get(t);
    const extra = x && (x.moved || x.topics) ? ` แผนการสอนของคุณเลื่อน ${x.moved} คาบ${x.topics ? `, หัวข้อที่ไม่มีคาบรองรับ ${x.topics} รายการ (ตรวจสอบแผนการสอน)` : ""}` : "";
    return { p: t, m: `ตารางสอนใหม่มีผลตั้งแต่วันที่ ${thaiDate(from)}${extra}` };
  });
  for (const x of cancel)
    for (const p of new Set([x.staff, x.requester]))
      messages.push({ p, m: `ยกเลิกการเช็คชื่อแทนวันที่ ${thaiDate(x.date)} เพราะคาบนั้นไม่มีในตารางสอนใหม่` });

  const droppedTopics = dropped.reduce((n, x) => n + x.topics, 0);
  return {
    department: dept, version, from, moves, dropped, skipped, cancel, confirmedOnRemoved, teachers, messages,
    summary: {
      assignments: assignments.length, moved: moves.length, dropped_slots: dropped.length, dropped_topics: droppedTopics, skipped: skipped.length,
      covers_cancelled: cancel.length, confirmed_covers_on_removed_slots: confirmedOnRemoved, teachers: teachers.length,
    },
  };
}

async function guard(c: Ctx) {
  const v = s(c, "p_version_id");
  if (!(await mayEditVersion(c, v))) fail("ไม่มีสิทธิ์แก้ตารางสอนนี้");
  return v;
}

const fixing = (on: boolean): Sql => ({ sql: `UPDATE _ctx SET fixing = ${on ? 1 : 0}`, params: [] });
/**
 * Run the statements with the validation and mirroring triggers standing down. The ported "set" triggers (triggers-set.sql) switch the flag off again
 * when they finish, so it is raised again before every statement rather than once for the batch.
 */
const quiet = (stmts: Sql[]): Sql[] => [...stmts.flatMap((x) => [fixing(true), x]), fixing(false)];
const json = (v: unknown) => JSON.stringify(v);

export const timetableActivation: Record<string, Rpc> = {
  /** What activate_timetable would do, without doing it. */
  async preview_timetable_activation(c) {
    const version = await guard(c);
    return (await plan(c, version, s(c, "p_effective_from"))).summary;
  },

  /** Make a draft timetable the one in force from `p_effective_from` (tomorrow or later). Returns the summary and the activation id. */
  async activate_timetable(c) {
    const version = await guard(c);
    const p = await plan(c, version, s(c, "p_effective_from"));
    const act = crypto.randomUUID();
    const droppedIds = p.dropped.map((x) => x.id);
    const stmts: Sql[] = [
      { sql: `INSERT INTO timetable_activations (id, version_id, department_id, effective_from, activated_by, summary) VALUES (?, ?, ?, ?, ?, ?)`, params: [act, version, p.department, p.from, c.who.uid, json(p.summary)] },
      ...chunks(p.moves, CHUNK).map((m): Sql => ({
        sql: `INSERT INTO timetable_activation_moves (activation_id, slot_id, old_date, old_period, new_date, new_period)
              SELECT ?, json_extract(value, '$.id'), json_extract(value, '$.od'), json_extract(value, '$.op'), json_extract(value, '$.nd'), json_extract(value, '$.np') FROM json_each(?)`,
        params: [act, json(m)],
      })),
      ...chunks(droppedIds, CHUNK).map((ids): Sql => ({
        sql: `INSERT INTO timetable_activation_dropped (activation_id, slot_id, teaching_assignment_id, slot_date, period_no, note, created_at, topics)
              SELECT ?, s.id, s.teaching_assignment_id, s.slot_date, s.period_no, s.note, s.created_at,
                     COALESCE((SELECT json_group_array(json_object('t', x.topic_id, 'p', x.position)) FROM teaching_plan_slot_topics x WHERE x.slot_id = s.id), '[]')
                FROM teaching_plan_slots s WHERE s.id IN (SELECT value FROM json_each(?))`,
        params: [act, json(ids)],
      })),
      ...chunks(p.cancel.map((x) => x.id), CHUNK).map((ids): Sql => ({ sql: `INSERT INTO timetable_activation_covers (activation_id, cover_id) SELECT ?, value FROM json_each(?)`, params: [act, json(ids)] })),
      // plan: park the moving slots, put them on their new periods, delete what found no period
      { sql: `UPDATE teaching_plan_slots SET slot_date = 'moving:' || id WHERE id IN (SELECT slot_id FROM timetable_activation_moves WHERE activation_id = ?)`, params: [act] },
      {
        sql: `UPDATE teaching_plan_slots SET slot_date = (SELECT m.new_date FROM timetable_activation_moves m WHERE m.activation_id = ?1 AND m.slot_id = teaching_plan_slots.id),
                     period_no = (SELECT m.new_period FROM timetable_activation_moves m WHERE m.activation_id = ?1 AND m.slot_id = teaching_plan_slots.id), updated_at = ${NOW}
               WHERE id IN (SELECT slot_id FROM timetable_activation_moves WHERE activation_id = ?1)`,
        params: [act],
      },
      { sql: `DELETE FROM teaching_plan_slot_topics WHERE slot_id IN (SELECT slot_id FROM timetable_activation_dropped WHERE activation_id = ?)`, params: [act] },
      { sql: `DELETE FROM teaching_plan_slots WHERE id IN (SELECT slot_id FROM timetable_activation_dropped WHERE activation_id = ?)`, params: [act] },
      // covers whose period is gone
      { sql: `UPDATE attendance_covers SET status = 'cancelled', updated_at = ${NOW} WHERE id IN (SELECT cover_id FROM timetable_activation_covers WHERE activation_id = ?)`, params: [act] },
      ...chunks(p.messages, CHUNK).map((m): Sql => ({ sql: `INSERT INTO line_notifications (profile_id, message) SELECT json_extract(value, '$.p'), json_extract(value, '$.m') FROM json_each(?)`, params: [json(m)] })),
      { sql: `UPDATE timetable_versions SET status = 'active', effective_from = ? WHERE id = ? AND status = 'draft'`, params: [p.from, version] },
    ];
    await c.write(quiet(stmts));
    return { ...p.summary, activation_id: act };
  },

  /** Undo an activation before its date: plan slots, dropped topics and cancelled covers come back, the timetable is a draft again. */
  async undo_timetable_activation(c) {
    const version = await guard(c);
    const act = await c.one<{ id: string; effective_from: string; department_id: string }>(`SELECT id, effective_from, department_id FROM timetable_activations WHERE version_id = ? AND undone_at IS NULL`, version);
    if (!act) fail("ตารางนี้ไม่ได้ตั้งให้เริ่มใช้ไว้");
    if (act!.effective_from <= bkkToday()) fail("ตารางใหม่เริ่มใช้แล้ว ย้อนกลับไม่ได้");
    const id = act!.id;
    // the plans must be as the activation left them
    const changed = await c.one<{ n: number }>(
      `SELECT COUNT(*) AS n FROM timetable_activation_moves m LEFT JOIN teaching_plan_slots s ON s.id = m.slot_id
        WHERE m.activation_id = ? AND (s.id IS NULL OR s.completed_at IS NOT NULL OR s.slot_date <> m.new_date OR s.period_no <> m.new_period)`, id);
    if (changed?.n) fail("แผนการสอนถูกแก้ไขหลังสลับตาราง จึงย้อนกลับไม่ได้");
    const clash = await c.one<{ n: number }>(
      `SELECT COUNT(*) AS n FROM (
         SELECT m.slot_id AS sid, m.old_date AS d, m.old_period AS p, (SELECT teaching_assignment_id FROM teaching_plan_slots WHERE id = m.slot_id) AS a FROM timetable_activation_moves m WHERE m.activation_id = ?1
         UNION ALL SELECT d.slot_id, d.slot_date, d.period_no, d.teaching_assignment_id FROM timetable_activation_dropped d WHERE d.activation_id = ?1) back
        WHERE EXISTS (SELECT 1 FROM teaching_plan_slots o WHERE o.teaching_assignment_id = back.a AND o.slot_date = back.d AND o.period_no = back.p AND o.id <> back.sid
                        AND o.id NOT IN (SELECT slot_id FROM timetable_activation_moves WHERE activation_id = ?1))`, id);
    if (clash?.n) fail("มีแผนการสอนใหม่ที่ทับคาบเดิม จึงย้อนกลับไม่ได้");
    const teachers = (await c.all<{ t: string }>(
      `SELECT DISTINCT ta.teacher_id AS t FROM timetable_version_entries m JOIN schedule_entry_ctx x ON x.entry_id = m.entry_id
         JOIN teaching_assignments ta ON ta.id = x.teaching_assignment_id WHERE m.version_id = ? AND ta.teacher_id IS NOT NULL`, version)).map((r) => r.t);
    const msg = `ยกเลิกการเปลี่ยนตารางสอนที่จะเริ่มใช้วันที่ ${thaiDate(act!.effective_from)} ใช้ตารางเดิมต่อไป`;
    await c.write(quiet([
      { sql: `UPDATE teaching_plan_slots SET slot_date = 'moving:' || id WHERE id IN (SELECT slot_id FROM timetable_activation_moves WHERE activation_id = ?)`, params: [id] },
      {
        sql: `UPDATE teaching_plan_slots SET slot_date = (SELECT m.old_date FROM timetable_activation_moves m WHERE m.activation_id = ?1 AND m.slot_id = teaching_plan_slots.id),
                     period_no = (SELECT m.old_period FROM timetable_activation_moves m WHERE m.activation_id = ?1 AND m.slot_id = teaching_plan_slots.id), updated_at = ${NOW}
               WHERE id IN (SELECT slot_id FROM timetable_activation_moves WHERE activation_id = ?1)`,
        params: [id],
      },
      { sql: `INSERT INTO teaching_plan_slots (id, teaching_assignment_id, slot_date, period_no, note, created_at) SELECT slot_id, teaching_assignment_id, slot_date, period_no, note, created_at FROM timetable_activation_dropped WHERE activation_id = ?`, params: [id] },
      {
        sql: `INSERT INTO teaching_plan_slot_topics (slot_id, topic_id, position) SELECT d.slot_id, json_extract(t.value, '$.t'), json_extract(t.value, '$.p') FROM timetable_activation_dropped d, json_each(d.topics) t WHERE d.activation_id = ?`,
        params: [id],
      },
      { sql: `UPDATE attendance_covers SET status = 'pending', updated_at = ${NOW} WHERE status = 'cancelled' AND id IN (SELECT cover_id FROM timetable_activation_covers WHERE activation_id = ?)`, params: [id] },
      { sql: `DELETE FROM timetable_activation_moves WHERE activation_id = ?`, params: [id] },
      { sql: `DELETE FROM timetable_activation_dropped WHERE activation_id = ?`, params: [id] },
      { sql: `DELETE FROM timetable_activation_covers WHERE activation_id = ?`, params: [id] },
      ...chunks(teachers.map((t) => ({ p: t, m: msg })), CHUNK).map((m): Sql => ({ sql: `INSERT INTO line_notifications (profile_id, message) SELECT json_extract(value, '$.p'), json_extract(value, '$.m') FROM json_each(?)`, params: [json(m)] })),
      { sql: `UPDATE timetable_versions SET status = 'draft', effective_from = NULL WHERE id = ?`, params: [version] },
      { sql: `UPDATE timetable_activations SET undone_at = ${NOW}, undone_by = ? WHERE id = ?`, params: [c.who.uid, id] },
    ]));
    return null;
  },
};
