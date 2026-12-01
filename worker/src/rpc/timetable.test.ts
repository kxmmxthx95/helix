// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiEnv } from "../api/query";
import { schemaDb } from "../api/testdb";
import { handleRpc } from "./index";

let raw: ReturnType<typeof schemaDb>["raw"];
let env: ApiEnv;
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
const rows = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as Record<string, any>[];
function ins(table: string, v: Record<string, unknown>) {
  const cols = raw.prepare(`SELECT name, type, "notnull" nn, dflt_value d, pk FROM pragma_table_info('${table}')`).all() as { name: string; type: string; nn: number; d: unknown; pk: number }[];
  const row: Record<string, unknown> = { ...v };
  for (const c of cols) if (!(c.name in row) && c.nn && c.d === null && !c.pk) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 1 : "x";
  run(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, ...Object.values(row));
}
let n = 0;
async function rpc(name: string, sub: string, args: object = {}) {
  vi.stubGlobal("fetch", async () => Response.json({ id: sub }));
  try {
    const res = await handleRpc(new Request("https://w/rpc", { method: "POST", headers: { authorization: `Bearer t${++n}` }, body: JSON.stringify(args) }), env, name);
    return { ok: true as const, data: res.data as any };
  } catch (e: any) {
    return { ok: false as const, message: e.message as string };
  }
}
const base = () => rows("SELECT id FROM timetable_versions WHERE department_id = 'd' AND effective_from = '0001-01-01'")[0]!.id as string;
const members = (version: string) => rows("SELECT se.day_of_week d, se.period_no p, m.room_id r FROM timetable_version_entries m JOIN schedule_entries se ON se.id = m.entry_id WHERE m.version_id = ? ORDER BY 1, 2", version);

beforeEach(() => {
  const t = schemaDb({ rules: true });
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" };
  run("INSERT INTO departments(id,code,name) VALUES ('d','SEC','x')");
  run("INSERT INTO departments(id,code,name) VALUES ('d2','S2','x')");
  for (const [id, dept] of [["boss", "d"], ["teacher", "d"], ["other", "d2"]]) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?,?,'L',?)", id, id, dept);
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('boss','dept_director')");
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('other','dept_director')");
  ins("grade_levels", { id: "g", department_id: "d" });
  ins("classrooms", { id: "c1", grade_level_id: "g", name: "1" });
  ins("classrooms", { id: "c2", grade_level_id: "g", name: "2" });
  ins("subjects", { id: "sb", department_id: "d", subject_type: "basic" });
  ins("academic_terms", { id: "term", department_id: "d", academic_year: 2569, term_type: "term1", status: "active" });
  ins("teaching_assignments", { id: "a1", teacher_id: "teacher", classroom_id: "c1", subject_id: "sb", academic_year: 2569, term: 1 });
  ins("teaching_assignments", { id: "a2", teacher_id: "teacher", classroom_id: "c2", subject_id: "sb", academic_year: 2569, term: 1 });
  ins("rooms", { id: "r1", department_id: "d", name: "A" });
  ins("timetable_versions", { id: "v2", department_id: "d", status: "draft" });
  for (const v of [base(), "v2"]) for (const p of [1, 2]) ins("period_definitions", { id: `pd-${v}-${p}`, department_id: "d", version_id: v, day_of_week: 1, period_no: p, period_type: "teaching", start_time: `0${7 + p}:00`, end_time: `0${7 + p}:50` });
});
afterEach(() => vi.unstubAllGlobals());

describe("timetable slot RPCs", () => {
  it("places a slot in a version; another version reuses the same slot row", async () => {
    const a = await rpc("place_timetable_slot", "boss", { p_version_id: base(), p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 1, p_room_id: "r1" });
    const b = await rpc("place_timetable_slot", "boss", { p_version_id: "v2", p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 1 });
    expect(a.ok && b.ok && a.data === b.data).toBe(true);
    expect(rows("SELECT count(*) n FROM schedule_entries")[0]!.n).toBe(1);
    expect(members(base())).toEqual([{ d: 1, p: 1, r: "r1" }]);
    expect(members("v2")).toEqual([{ d: 1, p: 1, r: null }]);
  });

  it("a refused placement leaves nothing behind (the new slot row is rolled back too)", async () => {
    await rpc("place_timetable_slot", "boss", { p_version_id: base(), p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 1 });
    const r = await rpc("place_timetable_slot", "boss", { p_version_id: base(), p_assignment_id: "a2", p_day_of_week: 1, p_period_no: 1 }); // same teacher
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/already booked/) });
    expect(rows("SELECT count(*) n FROM schedule_entries")[0]!.n).toBe(1);
    const dup = await rpc("place_timetable_slot", "boss", { p_version_id: base(), p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 1 });
    expect(dup.ok).toBe(false);
  });

  it("moving a lesson in one version leaves the other version where it was; the room goes along", async () => {
    const e = (await rpc("place_timetable_slot", "boss", { p_version_id: base(), p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 1, p_room_id: "r1" })).data;
    await rpc("place_timetable_slot", "boss", { p_version_id: "v2", p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 1, p_room_id: "r1" });
    const mv = await rpc("move_timetable_slot", "boss", { p_version_id: "v2", p_entry_id: e, p_day_of_week: 1, p_period_no: 2 });
    expect(mv.ok).toBe(true);
    expect(members(base())).toEqual([{ d: 1, p: 1, r: "r1" }]);
    expect(members("v2")).toEqual([{ d: 1, p: 2, r: "r1" }]);
    expect(rows("SELECT count(*) n FROM schedule_entries")[0]!.n).toBe(2);
  });

  it("a slot that no version uses any more is deleted, unless attendance or a cover points at it", async () => {
    const e1 = (await rpc("place_timetable_slot", "boss", { p_version_id: "v2", p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 1 })).data;
    const e2 = (await rpc("place_timetable_slot", "boss", { p_version_id: "v2", p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 2 })).data;
    ins("students", { id: "s1", student_code: "1", first_name: "F", last_name: "L", department_id: "d" });
    ins("period_attendance_records", { id: "pa", schedule_entry_id: e2, student_id: "s1", date: "2026-11-23", status: "present" });
    expect((await rpc("remove_timetable_slot", "boss", { p_version_id: "v2", p_entry_id: e1 })).ok).toBe(true);
    expect((await rpc("remove_timetable_slot", "boss", { p_version_id: "v2", p_entry_id: e2 })).ok).toBe(true);
    expect(rows("SELECT id FROM schedule_entries").map((r) => r.id)).toEqual([e2]); // history kept
    expect(members("v2")).toEqual([]);
    const again = await rpc("place_timetable_slot", "boss", { p_version_id: "v2", p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 2 });
    expect(again.data).toBe(e2); // the same slot comes back, so its attendance is attached again
  });

  it("sets and clears the room of one version only", async () => {
    const e = (await rpc("place_timetable_slot", "boss", { p_version_id: base(), p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 1 })).data;
    await rpc("place_timetable_slot", "boss", { p_version_id: "v2", p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 1 });
    expect((await rpc("set_timetable_slot_room", "boss", { p_version_id: "v2", p_entry_id: e, p_room_id: "r1" })).ok).toBe(true);
    expect(members("v2")[0]!.r).toBe("r1");
    expect(members(base())[0]!.r).toBeNull();
    await rpc("set_timetable_slot_room", "boss", { p_version_id: "v2", p_entry_id: e, p_room_id: null });
    expect(members("v2")[0]!.r).toBeNull();
  });

  it("only a manager of the version's department may edit it", async () => {
    const args = { p_version_id: base(), p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 1 };
    expect(await rpc("place_timetable_slot", "teacher", args)).toMatchObject({ ok: false });
    expect(await rpc("place_timetable_slot", "other", args)).toMatchObject({ ok: false });
    expect(rows("SELECT count(*) n FROM schedule_entries")[0]!.n).toBe(0);
  });

  it("a draft is a copy of the running timetable (grid and slots); slots of a locked term stay behind", async () => {
    ins("academic_terms", { id: "t2", department_id: "d", academic_year: 2568, term_type: "term2", status: "upcoming" });
    ins("teaching_assignments", { id: "old", teacher_id: "teacher", classroom_id: "c2", subject_id: "sb", academic_year: 2568, term: 2 });
    await rpc("place_timetable_slot", "boss", { p_version_id: base(), p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 1, p_room_id: "r1" });
    await rpc("place_timetable_slot", "boss", { p_version_id: base(), p_assignment_id: "old", p_day_of_week: 1, p_period_no: 2 });
    run("UPDATE academic_terms SET status = 'locked' WHERE id = 't2'");
    const r = await rpc("create_timetable_draft", "boss", { p_department_id: "d", p_name: "ตารางเทอม 2" });
    expect(r.ok).toBe(true);
    expect(rows("SELECT name, status, effective_from FROM timetable_versions WHERE id = ?", r.data)[0]).toEqual({ name: "ตารางเทอม 2", status: "draft", effective_from: null });
    expect(members(r.data)).toEqual([{ d: 1, p: 1, r: "r1" }]);
    expect(rows("SELECT count(*) n FROM period_definitions WHERE version_id = ?", r.data)[0]!.n).toBe(2);
    expect((await rpc("create_timetable_draft", "teacher", { p_department_id: "d" })).ok).toBe(false);
    expect((await rpc("create_timetable_draft", "other", { p_department_id: "d" })).ok).toBe(false);
  });

  it("a draft can be created when no timetable is in force: it starts empty", async () => {
    run("DELETE FROM timetable_versions WHERE status = 'active'");
    const r = await rpc("create_timetable_draft", "boss", { p_department_id: "d", p_name: "แรก" });
    expect(r.ok).toBe(true);
    expect(members(r.data)).toEqual([]);
    expect(rows("SELECT count(*) n FROM period_definitions WHERE version_id = ?", r.data)[0]!.n).toBe(0);
  });

  it("p_blank gives an empty draft even when a timetable is in force", async () => {
    await rpc("place_timetable_slot", "boss", { p_version_id: base(), p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 1 });
    const r = await rpc("create_timetable_draft", "boss", { p_department_id: "d", p_blank: true });
    expect(r.ok).toBe(true);
    expect(members(r.data)).toEqual([]);
    expect(rows("SELECT count(*) n FROM period_definitions WHERE version_id = ?", r.data)[0]!.n).toBe(0);
  });

  it("deleting a draft removes its slots unless another timetable or history uses them", async () => {
    const e1 = (await rpc("place_timetable_slot", "boss", { p_version_id: base(), p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 1 })).data;
    await rpc("place_timetable_slot", "boss", { p_version_id: "v2", p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 1 });
    const e2 = (await rpc("place_timetable_slot", "boss", { p_version_id: "v2", p_assignment_id: "a2", p_day_of_week: 1, p_period_no: 2 })).data;
    expect((await rpc("delete_timetable_draft", "boss", { p_version_id: "v2" })).ok).toBe(true);
    expect(rows("SELECT id FROM schedule_entries").map((x) => x.id)).toEqual([e1]); // e2 was only in the draft
    expect(rows("SELECT count(*) n FROM timetable_versions WHERE id = 'v2'")[0]!.n).toBe(0);
    expect(rows("SELECT count(*) n FROM period_definitions WHERE version_id = 'v2'")[0]!.n).toBe(0);
    expect(e2).toBeTruthy();
    expect((await rpc("delete_timetable_draft", "boss", { p_version_id: base() })).ok).toBe(false); // a running timetable is not a draft
  });

  it("a timetable that is set to start later, or has been replaced, is not edited; one that is running keeps its history", async () => {
    const e = (await rpc("place_timetable_slot", "boss", { p_version_id: base(), p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 1 })).data;
    ins("students", { id: "s1", student_code: "1", first_name: "F", last_name: "L", department_id: "d" });
    const e2 = (await rpc("place_timetable_slot", "boss", { p_version_id: base(), p_assignment_id: "a2", p_day_of_week: 1, p_period_no: 2 })).data;
    ins("period_attendance_records", { id: "pa", schedule_entry_id: e, student_id: "s1", date: "2026-11-23", status: "present" });
    // running: a slot with attendance is protected, one without is free
    expect(await rpc("remove_timetable_slot", "boss", { p_version_id: base(), p_entry_id: e })).toMatchObject({ ok: false, message: expect.stringMatching(/มีประวัติ/) });
    expect(await rpc("move_timetable_slot", "boss", { p_version_id: base(), p_entry_id: e, p_day_of_week: 1, p_period_no: 2 })).toMatchObject({ ok: false });
    expect((await rpc("remove_timetable_slot", "boss", { p_version_id: base(), p_entry_id: e2 })).ok).toBe(true);
    // scheduled for the future: closed
    run("UPDATE timetable_versions SET status = 'active', effective_from = '2999-01-01' WHERE id = 'v2'");
    expect(await rpc("place_timetable_slot", "boss", { p_version_id: "v2", p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 1 })).toMatchObject({ ok: false, message: expect.stringMatching(/ยกเลิกการสลับ/) });
    // replaced: closed
    run("UPDATE timetable_versions SET effective_from = '2000-01-01' WHERE id = 'v2'");
    expect(await rpc("place_timetable_slot", "boss", { p_version_id: base(), p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 2 })).toMatchObject({ ok: false, message: expect.stringMatching(/แทนที่/) });
  });
});
