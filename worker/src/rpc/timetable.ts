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
async function guard(c: Ctx) {
  const v = s(c, "p_version_id");
  if (!(await mayEditVersion(c, v))) fail("ไม่มีสิทธิ์แก้ตารางสอนนี้");
  return v;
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
    const version = await guard(c);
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
    const version = await guard(c);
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
};
