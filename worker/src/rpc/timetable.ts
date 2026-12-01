import type { Sql } from "../api/compile";
import { fail } from "./common";
import type { Ctx, Rpc } from "./index";

/**
 * Timetable editing on versions (migration 0001_timetable_versions). A schedule_entries row is a slot (assignment + day + period) that keeps
 * its identity, so period attendance and covers stay valid; a version lists the slots it uses and the room it gives each. Each handler is ONE
 * batch: placing, moving and removing touch the slot row and the version's list together, and the triggers (clash, period type, room, locked
 * term) roll the whole call back. Slots left in no version are deleted unless they carry history (attendance, covers).
 */

const s = (c: Ctx, k: string) => String(c.args[k] ?? "");
/** today in Thailand (YYYY-MM-DD) */
export const bkkToday = () => new Date(Date.now() + 7 * 3_600_000).toISOString().slice(0, 10);
const yes = async (c: Ctx, name: string, ...args: unknown[]) => {
  const h = c.helper(name, ...args);
  return !!(await c.one<{ v: number }>(`SELECT ${h.sql} AS v`, ...h.params))?.v;
};

/** can_manage() and the version belongs to the caller's department (or the caller is school-wide) */
export async function mayEditVersion(c: Ctx, version: string) {
  if (!(await yes(c, "can_manage"))) return false;
  const dept = c.helper("auth_department"), org = c.helper("is_org_wide");
  return !!(await c.one(`SELECT 1 AS v FROM timetable_versions v WHERE v.id = ? AND (${org.sql} OR v.department_id = ${dept.sql})`, version, ...org.params, ...dept.params));
}
/** `entry`: the slot that would change or leave (its history is checked) */
async function guard(c: Ctx, entry?: string) {
  const v = s(c, "p_version_id");
  if (!(await mayEditVersion(c, v))) fail("ไม่มีสิทธิ์แก้ตารางสอนนี้");
  await assertEditable(c, v, entry);
  return v;
}

/**
 * A draft is free to edit. A timetable that has started is history for the days it ran: only what has no history yet may change. One that is
 * set to start later, or that a later timetable has replaced, is not edited at all (undo the switch first / it is the record of those days).
 */
async function assertEditable(c: Ctx, version: string, entry?: string) {
  const v = await c.one<{ department_id: string; status: string; effective_from: string | null }>(`SELECT department_id, status, effective_from FROM timetable_versions WHERE id = ?`, version);
  if (!v || v.status === "draft") return;
  const today = bkkToday();
  if ((v.effective_from as string) > today) fail("ตารางนี้ตั้งเวลาเริ่มใช้แล้ว ยกเลิกการสลับตารางก่อนจึงจะแก้ได้");
  if (await c.one(`SELECT 1 AS v FROM timetable_versions WHERE department_id = ? AND status = 'active' AND effective_from > ? AND effective_from <= ?`, v.department_id, v.effective_from, today))
    fail("ตารางนี้ถูกแทนที่ด้วยตารางใหม่แล้ว แก้ไขไม่ได้");
  if (!entry) return;
  const history = await c.one(
    `SELECT 1 AS v FROM schedule_entries se WHERE se.id = ?1 AND (
        EXISTS (SELECT 1 FROM period_attendance_records WHERE schedule_entry_id = se.id)
        OR EXISTS (SELECT 1 FROM attendance_covers WHERE schedule_entry_id = se.id AND status IN ('pending', 'confirmed'))
        OR EXISTS (SELECT 1 FROM teaching_plan_slots sl WHERE sl.teaching_assignment_id = se.teaching_assignment_id AND sl.completed_at IS NOT NULL
                     AND sl.period_no = se.period_no AND CAST(strftime('%u', sl.slot_date) AS INTEGER) = se.day_of_week))`, entry);
  if (history) fail("ตารางนี้ใช้งานอยู่และคาบนี้มีประวัติเช็คชื่อหรือการสอนแล้ว ให้สร้างตารางร่างแล้วสลับตารางแทน");
}
const slotInt = (c: Ctx, k: string) => {
  const n = Number(c.args[k]);
  if (!Number.isInteger(n) || n < 1) fail(`invalid ${k}`);
  return n;
};

const makeSlot = (id: string, assignment: string, day: number, period: number): Sql => ({
  sql: `INSERT INTO schedule_entries (id, teaching_assignment_id, day_of_week, period_no)
        SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM schedule_entries WHERE teaching_assignment_id = ? AND day_of_week = ? AND period_no = ?)`,
  params: [id, assignment, day, period, assignment, day, period],
});
/** a slot that no version lists and nothing refers to is garbage */
const dropIfUnused = (entry: string): Sql => ({
  sql: `DELETE FROM schedule_entries WHERE id = ?
          AND NOT EXISTS (SELECT 1 FROM timetable_version_entries WHERE entry_id = schedule_entries.id)
          AND NOT EXISTS (SELECT 1 FROM period_attendance_records WHERE schedule_entry_id = schedule_entries.id)
          AND NOT EXISTS (SELECT 1 FROM attendance_covers WHERE schedule_entry_id = schedule_entries.id)`,
  params: [entry],
});

async function entryOf(c: Ctx, version: string, entry: string) {
  const row = await c.one<{ teaching_assignment_id: string; day_of_week: number; period_no: number; room_id: string | null }>(
    `SELECT se.teaching_assignment_id, se.day_of_week, se.period_no, m.room_id FROM timetable_version_entries m JOIN schedule_entries se ON se.id = m.entry_id WHERE m.version_id = ? AND m.entry_id = ?`,
    version,
    entry,
  );
  if (!row) fail("ไม่พบคาบนี้ในตารางสอน");
  return row!;
}

export const timetable: Record<string, Rpc> = {
  /** Put an assignment into a day+period of a version. Returns the slot id. */
  async place_timetable_slot(c) {
    const version = await guard(c);
    const assignment = s(c, "p_assignment_id"), day = slotInt(c, "p_day_of_week"), period = slotInt(c, "p_period_no");
    const room = c.args.p_room_id ? s(c, "p_room_id") : null;
    await c.write([
      makeSlot(crypto.randomUUID(), assignment, day, period),
      {
        sql: `INSERT INTO timetable_version_entries (version_id, entry_id, room_id)
              SELECT ?, id, ? FROM schedule_entries WHERE teaching_assignment_id = ? AND day_of_week = ? AND period_no = ?`,
        params: [version, room, assignment, day, period],
      },
    ]);
    return (await c.one<{ id: string }>(`SELECT id FROM schedule_entries WHERE teaching_assignment_id = ? AND day_of_week = ? AND period_no = ?`, assignment, day, period))?.id ?? null;
  },

  /** Drag-move inside one version: the room goes with the lesson, other versions keep the old slot. */
  async move_timetable_slot(c) {
    const version = await guard(c, s(c, "p_entry_id"));
    const entry = s(c, "p_entry_id"), day = slotInt(c, "p_day_of_week"), period = slotInt(c, "p_period_no");
    const old = await entryOf(c, version, entry);
    if (old.day_of_week === day && old.period_no === period) return entry;
    await c.write([
      makeSlot(crypto.randomUUID(), old.teaching_assignment_id, day, period),
      {
        sql: `INSERT INTO timetable_version_entries (version_id, entry_id, room_id)
              SELECT ?, id, ? FROM schedule_entries WHERE teaching_assignment_id = ? AND day_of_week = ? AND period_no = ?`,
        params: [version, old.room_id, old.teaching_assignment_id, day, period],
      },
      { sql: `DELETE FROM timetable_version_entries WHERE version_id = ? AND entry_id = ?`, params: [version, entry] },
      dropIfUnused(entry),
    ]);
    return (await c.one<{ id: string }>(`SELECT id FROM schedule_entries WHERE teaching_assignment_id = ? AND day_of_week = ? AND period_no = ?`, old.teaching_assignment_id, day, period))?.id ?? null;
  },

  /** Take a slot out of one version. */
  async remove_timetable_slot(c) {
    const version = await guard(c, s(c, "p_entry_id"));
    const entry = s(c, "p_entry_id");
    await entryOf(c, version, entry);
    await c.write([{ sql: `DELETE FROM timetable_version_entries WHERE version_id = ? AND entry_id = ?`, params: [version, entry] }, dropIfUnused(entry)]);
    return null;
  },

  /** Set or clear the room of a slot in one version. */
  async set_timetable_slot_room(c) {
    const version = await guard(c);
    const entry = s(c, "p_entry_id");
    await entryOf(c, version, entry);
    await c.write([{ sql: `UPDATE timetable_version_entries SET room_id = ? WHERE version_id = ? AND entry_id = ?`, params: [c.args.p_room_id ? s(c, "p_room_id") : null, version, entry] }]);
    return null;
  },

  /** A draft timetable: a copy of the one in force today (its period grid and its slots; slots of locked terms stay behind), or empty when p_blank is set or none is in force yet. Returns the draft's id. */
  async create_timetable_draft(c) {
    const dept = s(c, "p_department_id");
    if (!(await yes(c, "can_manage"))) fail("ไม่มีสิทธิ์แก้ตารางสอนนี้");
    const d = c.helper("auth_department"), org = c.helper("is_org_wide");
    if (!(await c.one(`SELECT 1 AS v FROM departments WHERE id = ?1 AND (${org.sql} OR id = ${d.sql})`, dept, ...org.params, ...d.params))) fail("ไม่มีสิทธิ์แก้ตารางสอนนี้");
    const source = c.args.p_blank
      ? null
      : await c.one<{ id: string }>(`SELECT id FROM timetable_versions WHERE department_id = ? AND status = 'active' AND effective_from <= ? ORDER BY effective_from DESC LIMIT 1`, dept, bkkToday());
    const id = crypto.randomUUID();
    const name = s(c, "p_name").trim() || `ตารางร่าง ${bkkToday()}`;
    const insert: Sql = { sql: `INSERT INTO timetable_versions (id, department_id, name, status) VALUES (?, ?, ?, 'draft')`, params: [id, dept, name] };
    // blank was asked for, or no timetable is in force yet: the draft starts empty
    if (!source) await c.write([insert]);
    else
      await c.write([
        insert,
        {
          sql: `INSERT INTO period_definitions (department_id, day_of_week, period_no, period_type, label, start_time, end_time, grade_level_id, version_id)
                SELECT department_id, day_of_week, period_no, period_type, label, start_time, end_time, grade_level_id, ? FROM period_definitions WHERE version_id = ?`,
          params: [id, source.id],
        },
        {
          sql: `INSERT INTO timetable_version_entries (version_id, entry_id, room_id)
                SELECT ?1, m.entry_id, m.room_id FROM timetable_version_entries m JOIN schedule_entry_ctx x ON x.entry_id = m.entry_id
                 WHERE m.version_id = ?2 AND NOT EXISTS (SELECT 1 FROM academic_terms t WHERE t.department_id = x.department_id AND t.academic_year = x.academic_year
                         AND (x.term IS NULL OR t.term_type = CASE x.term WHEN 1 THEN 'term1' ELSE 'term2' END) AND t.status IN ('locked', 'archived'))`,
          params: [id, source.id],
        },
      ]);
    return id;
  },

  /** Throw a draft away (its slots that no other timetable uses go too, unless they carry history). */
  async delete_timetable_draft(c) {
    const version = s(c, "p_version_id");
    if (!(await mayEditVersion(c, version))) fail("ไม่มีสิทธิ์แก้ตารางสอนนี้");
    const v = await c.one<{ status: string }>(`SELECT status FROM timetable_versions WHERE id = ?`, version);
    if (!v) fail("ไม่พบตารางสอนนี้");
    if (v!.status !== "draft") fail("ลบได้เฉพาะตารางร่าง");
    await c.write([
      {
        sql: `DELETE FROM schedule_entries WHERE id IN (SELECT entry_id FROM timetable_version_entries WHERE version_id = ?1)
                AND NOT EXISTS (SELECT 1 FROM timetable_version_entries o WHERE o.entry_id = schedule_entries.id AND o.version_id <> ?1)
                AND NOT EXISTS (SELECT 1 FROM period_attendance_records WHERE schedule_entry_id = schedule_entries.id)
                AND NOT EXISTS (SELECT 1 FROM attendance_covers WHERE schedule_entry_id = schedule_entries.id)`,
        params: [version],
      },
      { sql: `DELETE FROM timetable_version_entries WHERE version_id = ?`, params: [version] },
      { sql: `DELETE FROM period_definitions WHERE version_id = ?`, params: [version] },
      { sql: `DELETE FROM timetable_versions WHERE id = ? AND status = 'draft'`, params: [version] },
    ]);
    return null;
  },
};
