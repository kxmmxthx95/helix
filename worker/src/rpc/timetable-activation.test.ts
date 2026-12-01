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
/** fixture rows that the business-rule triggers would refuse */
const loose = (f: () => void) => { run("UPDATE _ctx SET fixing = 1, uid = 'boss'"); try { f(); } finally { run("UPDATE _ctx SET fixing = 0, uid = NULL"); } };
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
const plan = (ta = "a1") => rows("SELECT sl.slot_date d, sl.period_no p, (SELECT group_concat(topic_id) FROM (SELECT topic_id FROM teaching_plan_slot_topics WHERE slot_id = sl.id ORDER BY position)) t FROM teaching_plan_slots sl WHERE sl.teaching_assignment_id = ? ORDER BY 1, 2", ta);
const fire = (version: string, from: string) => rpc("activate_timetable", "boss", { p_version_id: version, p_effective_from: from });

// 2026-12-01 is a Tuesday. Base timetable: a1 on Mondays period 1. Draft: a1 on Tuesdays periods 1 and 2.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T05:00:00Z"));
  const t = schemaDb({ rules: true });
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" };
  run("INSERT INTO departments(id,code,name) VALUES ('d','SEC','x')");
  for (const id of ["boss", "teacher", "t2"]) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?,?,'L','d')", id, id);
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('boss','dept_director')");
  ins("grade_levels", { id: "g", department_id: "d" });
  ins("classrooms", { id: "c1", grade_level_id: "g", name: "1" });
  ins("subjects", { id: "sb", department_id: "d", subject_type: "basic", name_th: "คณิตศาสตร์พื้นฐาน" });
  ins("plan_subjects", { id: "ps", department_id: "d", name: "คณิตศาสตร์" });
  ins("plan_lessons", { id: "pl", subject_id: "ps", grade_level_id: "g" });
  for (const id of ["pt1", "pt2", "pt3", "pt4"]) ins("plan_topics", { id, lesson_id: "pl" });
  ins("academic_terms", { id: "term", department_id: "d", academic_year: 2569, term_type: "term1", status: "active", start_date: "2026-11-01", end_date: "2027-03-31" });
  ins("teaching_assignments", { id: "a1", teacher_id: "teacher", classroom_id: "c1", subject_id: "sb", academic_year: 2569, term: 1 });
  const b = base();
  ins("timetable_versions", { id: "v2", department_id: "d", status: "draft" });
  for (const v of [b, "v2"]) for (const day of [1, 2]) for (const p of [1, 2]) ins("period_definitions", { id: `pd-${v}-${day}-${p}`, department_id: "d", version_id: v, day_of_week: day, period_no: p, period_type: "teaching", start_time: `0${7 + p}:00`, end_time: `0${7 + p}:50` });
  ins("schedule_entries", { id: "e1", teaching_assignment_id: "a1", day_of_week: 1, period_no: 1 });
  ins("timetable_version_entries", { version_id: b, entry_id: "e1" });
  // the draft: Tuesdays 1 and 2
  ins("schedule_entries", { id: "e2", teaching_assignment_id: "a1", day_of_week: 2, period_no: 1 });
  ins("schedule_entries", { id: "e3", teaching_assignment_id: "a1", day_of_week: 2, period_no: 2 });
  ins("timetable_version_entries", { version_id: "v2", entry_id: "e2" });
  ins("timetable_version_entries", { version_id: "v2", entry_id: "e3" });
  // plan: topics on four Mondays (12-07 is before the switch)
  [["s1", "2026-12-07", "pt1"], ["s2", "2026-12-14", "pt2"], ["s3", "2026-12-21", "pt3"], ["s4", "2026-12-28", "pt4"]].forEach(([id, date, topic]) => {
    ins("teaching_plan_slots", { id, teaching_assignment_id: "a1", slot_date: date, period_no: 1 });
    ins("teaching_plan_slot_topics", { slot_id: id, topic_id: topic, position: 0 });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("activate_timetable", () => {
  it("previews, then moves the untaught plan to the next period of the new timetable and starts it", async () => {
    const preview = await rpc("preview_timetable_activation", "boss", { p_version_id: "v2", p_effective_from: "2026-12-08" });
    expect(preview.data).toMatchObject({ assignments: 1, moved: 3, dropped_slots: 0, teachers: 1 });
    expect(plan()).toHaveLength(4); // a preview changes nothing
    const r = await fire("v2", "2026-12-08");
    expect(r.ok).toBe(true);
    expect(plan()).toEqual([
      { d: "2026-12-07", p: 1, t: "pt1" }, // before the switch: untouched
      { d: "2026-12-15", p: 1, t: "pt2" }, // was Monday 14th: the next Tuesday period
      { d: "2026-12-22", p: 1, t: "pt3" },
      { d: "2026-12-29", p: 1, t: "pt4" },
    ]);
    expect(rows("SELECT status, effective_from FROM timetable_versions WHERE id = 'v2'")[0]).toEqual({ status: "active", effective_from: "2026-12-08" });
    expect(rows("SELECT profile_id, message FROM line_notifications").map((x) => x.profile_id)).toEqual(["teacher"]);
    expect(rows("SELECT message FROM line_notifications")[0]!.message).toMatch(/ตารางสอนใหม่มีผลตั้งแต่วันที่ 8\/12\/2569/);
  });

  it("a holiday has no period: the plan skips it", async () => {
    ins("academic_events", { id: "ev", name: "หยุด", event_type: "holiday", start_date: "2026-12-15", end_date: "2026-12-15", students_attend: 0 });
    await fire("v2", "2026-12-08");
    expect(plan().map((x) => `${x.d}#${x.p}`)).toEqual(["2026-12-07#1", "2026-12-22#1", "2026-12-22#2", "2026-12-29#1"]);
  });

  it("topics with no period left are dropped and the teacher is told; undo brings everything back", async () => {
    run("DELETE FROM timetable_version_entries WHERE version_id = 'v2' AND entry_id = 'e3'");
    ins("subjects", { id: "sb2", department_id: "d", subject_type: "basic", name_th: "x", code: "S2" });
    // term ends 12-16: the new timetable has Tuesdays 12-08 and 12-15 (period 1) only: the first topic (14th) goes to the 15th, the other two have no period
    run("UPDATE academic_terms SET end_date = '2026-12-16'");
    const r = await fire("v2", "2026-12-08");
    expect(r.data).toMatchObject({ moved: 1, dropped_slots: 2, dropped_topics: 2 });
    expect(plan()).toEqual([{ d: "2026-12-07", p: 1, t: "pt1" }, { d: "2026-12-15", p: 1, t: "pt2" }]);
    expect(rows("SELECT message FROM line_notifications")[0]!.message).toMatch(/หัวข้อที่ไม่มีคาบรองรับ 2/);

    expect((await rpc("undo_timetable_activation", "boss", { p_version_id: "v2" })).ok).toBe(true);
    expect(plan()).toEqual([
      { d: "2026-12-07", p: 1, t: "pt1" }, { d: "2026-12-14", p: 1, t: "pt2" }, { d: "2026-12-21", p: 1, t: "pt3" }, { d: "2026-12-28", p: 1, t: "pt4" },
    ]);
    expect(rows("SELECT status, effective_from FROM timetable_versions WHERE id = 'v2'")[0]).toEqual({ status: "draft", effective_from: null });
    expect(rows("SELECT count(*) n FROM timetable_activation_moves")[0]!.n).toBe(0);
    expect((await fire("v2", "2026-12-09")).ok).toBe(true); // it can be started again
  });

  it("cancels pending covers whose period is not in the new timetable; the others stay", async () => {
    ins("timetable_version_entries", { version_id: base(), entry_id: "e2" }); // Tuesday period 1 exists in both timetables
    ins("leave_requests", { id: "lr", profile_id: "teacher", start_date: "2026-12-07", end_date: "2026-12-31", status: "approved" });
    loose(() => {
      ins("attendance_covers", { id: "cv-old", leave_request_id: "lr", date: "2026-12-14", schedule_entry_id: "e1", cover_staff_id: "t2", proposed_by: "boss", status: "pending" }); // Monday: gone
      ins("attendance_covers", { id: "cv-keep", leave_request_id: "lr", date: "2026-12-15", schedule_entry_id: "e2", cover_staff_id: "t2", proposed_by: "boss", status: "pending" }); // Tuesday p1: still there
      ins("attendance_covers", { id: "cv-before", leave_request_id: "lr", date: "2026-12-07", schedule_entry_id: "e1", cover_staff_id: "t2", proposed_by: "boss", status: "pending" }); // before D
      ins("attendance_covers", { id: "cv-conf", leave_request_id: "lr", date: "2026-12-21", schedule_entry_id: "e1", cover_staff_id: "t2", proposed_by: "boss" }); // confirmed: reported, not touched
      run("UPDATE _ctx SET fixing = 1"); // the insert trigger switched it off again
      run("UPDATE attendance_covers SET status = 'confirmed' WHERE id = 'cv-conf'");
    });
    const r = await fire("v2", "2026-12-08");
    expect(r.data).toMatchObject({ covers_cancelled: 1, confirmed_covers_on_removed_slots: 1 });
    expect(Object.fromEntries(rows("SELECT id, status FROM attendance_covers").map((x) => [x.id, x.status]))).toEqual({ "cv-old": "cancelled", "cv-keep": "pending", "cv-before": "pending", "cv-conf": "confirmed" });
    expect(rows("SELECT profile_id FROM line_notifications WHERE message LIKE 'ยกเลิก%' ORDER BY 1").map((x) => x.profile_id)).toEqual(["t2", "teacher"]);
    await rpc("undo_timetable_activation", "boss", { p_version_id: "v2" });
    expect(rows("SELECT status FROM attendance_covers WHERE id = 'cv-old'")[0]!.status).toBe("pending");
  });

  it("refuses: today or the past, a date before the running timetable, no rights, a second start", async () => {
    expect(await fire("v2", "2026-12-01")).toMatchObject({ ok: false, message: expect.stringMatching(/พรุ่งนี้/) });
    expect(await fire("v2", "2026-11-30")).toMatchObject({ ok: false });
    expect(await fire("v2", "2026-02-30")).toMatchObject({ ok: false, message: expect.stringMatching(/ไม่ถูกต้อง/) });
    expect(await rpc("activate_timetable", "teacher", { p_version_id: "v2", p_effective_from: "2026-12-08" })).toMatchObject({ ok: false });
    expect((await fire("v2", "2026-12-08")).ok).toBe(true);
    expect(await fire("v2", "2026-12-09")).toMatchObject({ ok: false, message: expect.stringMatching(/ใช้งานแล้ว/) });
    ins("timetable_versions", { id: "v3", department_id: "d", status: "draft" });
    expect(await fire("v3", "2026-12-08")).toMatchObject({ ok: false, message: expect.stringMatching(/หลังตารางที่ใช้อยู่/) });
  });

  it("an empty draft cannot be started", async () => {
    ins("timetable_versions", { id: "v3", department_id: "d", status: "draft" });
    expect(await fire("v3", "2026-12-08")).toMatchObject({ ok: false, message: expect.stringMatching(/ยังไม่มีคาบ/) });
  });

  it("undo is refused once the date has come, or when the plan was edited meanwhile", async () => {
    await fire("v2", "2026-12-08");
    run("UPDATE teaching_plan_slots SET completed_at = '2026-12-15T03:00:00Z', completed_on_plan = 1 WHERE slot_date = '2026-12-15' AND period_no = 1");
    expect(await rpc("undo_timetable_activation", "boss", { p_version_id: "v2" })).toMatchObject({ ok: false, message: expect.stringMatching(/แผนการสอนถูกแก้ไข/) });
    vi.setSystemTime(new Date("2026-12-08T05:00:00Z"));
    expect(await rpc("undo_timetable_activation", "boss", { p_version_id: "v2" })).toMatchObject({ ok: false, message: expect.stringMatching(/เริ่มใช้แล้ว/) });
  });

  it("a taught slot keeps its cell: the plan moves around it", async () => {
    loose(() => ins("teaching_plan_slots", { id: "taught", teaching_assignment_id: "a1", slot_date: "2026-12-15", period_no: 1, completed_at: "2026-12-15T03:00:00Z", completed_on_plan: 1 }));
    await fire("v2", "2026-12-08");
    expect(plan().map((x) => `${x.d}#${x.p}#${x.t}`)).toEqual(["2026-12-07#1#pt1", "2026-12-15#1#null", "2026-12-15#2#pt2", "2026-12-22#1#pt3", "2026-12-29#1#pt4"]);
    expect(rows("SELECT id FROM teaching_plan_slots WHERE slot_date = '2026-12-15' AND period_no = 1")[0]!.id).toBe("taught");
  });

  /** a2 is a linked class of a1: same teacher, same shared lesson, same plan */
  const linkClasses = () => {
    ins("classrooms", { id: "c2", grade_level_id: "g", name: "2" });
    ins("teaching_assignments", { id: "a2", teacher_id: "teacher", classroom_id: "c2", subject_id: "sb", academic_year: 2569, term: 1, group_id: "gp", plan_group_id: "pg" });
    loose(() => run("UPDATE teaching_assignments SET group_id = 'gp', plan_group_id = 'pg' WHERE id = 'a1'"));
    ins("schedule_entries", { id: "e4", teaching_assignment_id: "a2", day_of_week: 1, period_no: 1 });
    ins("schedule_entries", { id: "e5", teaching_assignment_id: "a2", day_of_week: 2, period_no: 1 });
    ins("schedule_entries", { id: "e6", teaching_assignment_id: "a2", day_of_week: 2, period_no: 2 });
    ins("timetable_version_entries", { version_id: base(), entry_id: "e4" });
    ins("timetable_version_entries", { version_id: "v2", entry_id: "e5" });
    ins("timetable_version_entries", { version_id: "v2", entry_id: "e6" });
    // a2 has the same plan as a1 (what the mirroring triggers produce for linked classes)
    loose(() => {
      [["b1", "2026-12-07", "pt1"], ["b2", "2026-12-14", "pt2"], ["b3", "2026-12-21", "pt3"], ["b4", "2026-12-28", "pt4"]].forEach(([id, d, t]) => {
        ins("teaching_plan_slots", { id, teaching_assignment_id: "a2", slot_date: d, period_no: 1 });
        ins("teaching_plan_slot_topics", { slot_id: id, topic_id: t, position: 0 });
      });
    });
  };

  it("linked classes (one shared plan) each move once: the mirroring triggers stand down", async () => {
    linkClasses();
    const r = await fire("v2", "2026-12-08");
    expect(r.ok).toBe(true);
    const expected = [{ d: "2026-12-07", p: 1, t: "pt1" }, { d: "2026-12-15", p: 1, t: "pt2" }, { d: "2026-12-22", p: 1, t: "pt3" }, { d: "2026-12-29", p: 1, t: "pt4" }];
    expect(plan("a1")).toEqual(expected);
    expect(plan("a2")).toEqual(expected);
  });

  it("linked classes: dropping and undoing leaves both plans whole, with no mirror doubling", async () => {
    linkClasses();
    run("UPDATE academic_terms SET end_date = '2026-12-16'");
    run("DELETE FROM timetable_version_entries WHERE version_id = 'v2' AND entry_id IN ('e3', 'e6')"); // Tuesday period 1 only: two periods for three topics
    const before = [plan("a1"), plan("a2")];
    expect((await fire("v2", "2026-12-08")).data).toMatchObject({ assignments: 2, dropped_slots: 4 });
    expect(plan("a1")).toHaveLength(2);
    expect(plan("a2")).toHaveLength(2);
    expect((await rpc("undo_timetable_activation", "boss", { p_version_id: "v2" })).ok).toBe(true);
    expect([plan("a1"), plan("a2")]).toEqual(before);
    expect(rows("SELECT count(*) n FROM teaching_plan_slot_topics")[0]!.n).toBe(8);
  });
});
