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
const asUser = (uid: string | null) => run("UPDATE _ctx SET uid = ?", uid);
const MON = "2026-11-23", TUE = "2026-11-24"; // isodow 1 and 2
const topicsOf = (ta: string) => rows("SELECT sl.slot_date d, sl.period_no p, GROUP_CONCAT(st.topic_id) t FROM teaching_plan_slots sl LEFT JOIN teaching_plan_slot_topics st ON st.slot_id = sl.id WHERE sl.teaching_assignment_id = ? GROUP BY sl.id ORDER BY sl.slot_date, sl.period_no", ta);
const addSlot = (id: string, ta: string, date: string, period = 1) => ins("teaching_plan_slots", { id, teaching_assignment_id: ta, slot_date: date, period_no: period });

beforeEach(() => {
  const t = schemaDb({ rules: true });
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" };
  run("INSERT INTO departments(id,code,name) VALUES ('d','SEC','x')");
  for (const id of ["t1", "t2", "t3", "boss"]) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?,?,'L','d')", id, id);
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('boss','super_admin')");
  ins("grade_levels", { id: "g", department_id: "d" });
  ins("classrooms", { id: "c1", grade_level_id: "g", name: "1" });
  ins("classrooms", { id: "c2", grade_level_id: "g", name: "2" });
  ins("subjects", { id: "sb", department_id: "d", subject_type: "basic", name_th: "คณิตศาสตร์พื้นฐาน" });
  ins("plan_subjects", { id: "ps", department_id: "d", name: "คณิตศาสตร์" });
  ins("plan_lessons", { id: "pl", subject_id: "ps", grade_level_id: "g" });
  ins("plan_topics", { id: "pt1", lesson_id: "pl" });
  ins("plan_topics", { id: "pt2", lesson_id: "pl" });
  ins("academic_terms", { id: "term", department_id: "d", academic_year: 2569, term_type: "term1", status: "active" });
  const baseVersion = (rows("SELECT id FROM timetable_versions WHERE department_id = 'd'")[0] as { id: string }).id;
  for (const p of [1, 2]) for (const dow of [1, 2]) ins("period_definitions", { id: `pd${p}${dow}`, department_id: "d", version_id: baseVersion, day_of_week: dow, period_no: p, period_type: "teaching", start_time: `0${7 + p}:00`, end_time: `0${7 + p}:50` });
  for (const [id, teacher, room] of [["ta1", "t1", "c1"], ["ta2", "t1", "c2"]] as const) {
    ins("teaching_assignments", { id, teacher_id: teacher, classroom_id: room, subject_id: "sb", academic_year: 2569, term: 1, group_id: "co" }); // one teacher teaching two classes in the same period = a shared (group) lesson
    ins("schedule_entries", { id: "se-" + id + "-mon", teaching_assignment_id: id, day_of_week: 1, period_no: 1 });
    ins("timetable_version_entries", { entry_id: "se-" + id + "-mon", version_id: baseVersion });
  }
  ins("schedule_entries", { id: "se-ta1-tue", teaching_assignment_id: "ta1", day_of_week: 2, period_no: 1 }); // only ta1 teaches on Tuesdays
  ins("timetable_version_entries", { entry_id: "se-ta1-tue", version_id: baseVersion });
});
afterEach(() => vi.unstubAllGlobals());

describe("slot topic rules and mirroring between linked classes", () => {
  beforeEach(() => run("UPDATE teaching_assignments SET plan_group_id = 'grp'"));

  it("a topic must belong to the subject's plan for that grade; a taught slot is frozen", () => {
    ins("plan_subjects", { id: "ps2", department_id: "d", name: "วิทย์" });
    ins("plan_lessons", { id: "pl2", subject_id: "ps2", grade_level_id: "g" });
    ins("plan_topics", { id: "ptx", lesson_id: "pl2" });
    addSlot("s1", "ta1", MON);
    expect(() => run("INSERT INTO teaching_plan_slot_topics(slot_id, topic_id, position) VALUES ('s1', 'ptx', 1)")).toThrow(/ผังการเรียน/);
    run("INSERT INTO teaching_plan_slot_topics(slot_id, topic_id, position) VALUES ('s1', 'pt1', 1)");
    raw.exec("UPDATE teaching_plan_slots SET completed_at = '2026-11-23T05:00:00.000Z', completed_on_plan = 1 WHERE id = 's1'");
    expect(() => run("DELETE FROM teaching_plan_slot_topics WHERE slot_id = 's1'")).toThrow(/reopen the taught slot/);
  });

  it("a topic added to one class appears in the other class's slot (created if needed); removing it removes it there", () => {
    addSlot("s1", "ta1", MON);
    run("INSERT INTO teaching_plan_slot_topics(slot_id, topic_id, position) VALUES ('s1', 'pt1', 1)");
    expect(topicsOf("ta2")).toEqual([{ d: MON, p: 1, t: "pt1" }]);
    run("INSERT INTO teaching_plan_slot_topics(slot_id, topic_id, position) VALUES ('s1', 'pt2', 2)");
    expect(topicsOf("ta2")[0]!.t).toBe("pt1,pt2");
    run("DELETE FROM teaching_plan_slot_topics WHERE slot_id = 's1' AND topic_id = 'pt2'");
    expect(topicsOf("ta2")[0]!.t).toBe("pt1");
    run("DELETE FROM teaching_plan_slot_topics WHERE slot_id = 's1' AND topic_id = 'pt1'");
    expect(topicsOf("ta2")).toEqual([]); // the mate's slot went with its last topic
  });

  it("mates that cannot take it are skipped quietly: no period that day, a taught slot, a slot with other topics", () => {
    addSlot("tue", "ta1", TUE); // ta2 has no Tuesday period
    run("INSERT INTO teaching_plan_slot_topics(slot_id, topic_id, position) VALUES ('tue', 'pt1', 1)");
    expect(topicsOf("ta2")).toEqual([]);
    addSlot("m2", "ta2", MON);
    run("INSERT INTO teaching_plan_slot_topics(slot_id, topic_id, position) VALUES ('m2', 'pt2', 1)"); // mirrors to ta1 as a new slot
    addSlot("m1", "ta1", "2026-11-30"); addSlot("m2b", "ta2", "2026-11-30");
    run("INSERT INTO teaching_plan_slot_topics(slot_id, topic_id, position) VALUES ('m2b', 'pt2', 1)"); // ta1's 30th already exists (empty slot): topic mirrored into it
    expect(topicsOf("ta1").find((x) => x.d === "2026-11-30")!.t).toBe("pt2");
    // a mate with a DIFFERENT topic in the same slot keeps its own plan
    run("UPDATE teaching_assignments SET plan_group_id = NULL");
    addSlot("x1", "ta1", "2026-12-07"); addSlot("x2", "ta2", "2026-12-07");
    run("INSERT INTO teaching_plan_slot_topics(slot_id, topic_id, position) VALUES ('x1', 'pt1', 1), ('x2', 'pt2', 1)");
    run("UPDATE teaching_assignments SET plan_group_id = 'grp'");
    run("INSERT INTO teaching_plan_slot_topics(slot_id, topic_id, position) VALUES ('x1', 'pt2', 2)"); // ta2's slot holds pt2 only: pt2 is among x1's topics, so it is NOT divergent -> no new row, nothing breaks
    expect(topicsOf("ta2").find((x) => x.d === "2026-12-07")!.t).toBe("pt2");
    addSlot("y1", "ta1", "2026-12-14"); addSlot("y2", "ta2", "2026-12-14");
    run("UPDATE teaching_assignments SET plan_group_id = NULL");
    run("INSERT INTO teaching_plan_slot_topics(slot_id, topic_id, position) VALUES ('y2', 'pt2', 1)");
    run("UPDATE teaching_assignments SET plan_group_id = 'grp'");
    run("INSERT INTO teaching_plan_slot_topics(slot_id, topic_id, position) VALUES ('y1', 'pt1', 1)"); // y2 holds pt2 which y1 lacks: different plan, left alone
    expect(topicsOf("ta2").find((x) => x.d === "2026-12-14")!.t).toBe("pt2");
  });

  it("a taught mate slot is left alone; deleting a slot clears the identical slot of the mate", () => {
    addSlot("s1", "ta1", MON); addSlot("s2", "ta2", MON);
    raw.exec("UPDATE teaching_plan_slots SET completed_at = '2026-11-23T05:00:00.000Z', completed_on_plan = 1 WHERE id = 's2'");
    run("INSERT INTO teaching_plan_slot_topics(slot_id, topic_id, position) VALUES ('s1', 'pt1', 1)");
    expect(topicsOf("ta2")).toEqual([{ d: MON, p: 1, t: null }]);
    raw.exec("UPDATE teaching_plan_slots SET completed_at = NULL, completed_on_plan = NULL WHERE id = 's2'");
    run("INSERT INTO teaching_plan_slot_topics(slot_id, topic_id, position) VALUES ('s2', 'pt1', 1)");
    run("DELETE FROM teaching_plan_slots WHERE id = 's1'");
    expect(topicsOf("ta2")).toEqual([]);
  });
});

describe("set_plan_link", () => {
  it("links the caller's classes: the plan is copied into empty slots, whatever does not fit is counted as skipped", async () => {
    addSlot("s1", "ta1", MON); addSlot("s2", "ta1", TUE);
    run("INSERT INTO teaching_plan_slot_topics(slot_id, topic_id, position) VALUES ('s1', 'pt1', 1), ('s1', 'pt2', 2), ('s2', 'pt1', 1)");
    asUser("t1");
    const r = await rpc("set_plan_link", "t1", { p_assignment: "ta1", p_mates: ["ta2"] });
    expect(r.data).toEqual([{ copied: 2, skipped: 1 }]); // Tuesday: ta2 has no period
    expect(topicsOf("ta2")).toEqual([{ d: MON, p: 1, t: "pt1,pt2" }]);
    const g = rows("SELECT id, plan_group_id g FROM teaching_assignments ORDER BY id");
    expect(g[0]!.g).toBeTruthy(); expect(g[0]!.g).toBe(g[1]!.g);
    // unlink: link ta1 with nobody -> a group of one is no group
    expect((await rpc("set_plan_link", "t1", { p_assignment: "ta1", p_mates: [] })).ok).toBe(true);
    expect(rows("SELECT plan_group_id g FROM teaching_assignments").map((x) => x.g)).toEqual([null, null]);
  });
  it("only the owner, only classes of the same teacher, year, term, grade and plan subject", async () => {
    expect(await rpc("set_plan_link", "t2", { p_assignment: "ta1", p_mates: ["ta2"] })).toMatchObject({ ok: false, message: "not your assignment" });
    ins("teaching_assignments", { id: "ta3", teacher_id: "t2", classroom_id: "c1", subject_id: "sb", academic_year: 2569, term: 1, group_id: "g3" });
    expect(await rpc("set_plan_link", "t1", { p_assignment: "ta1", p_mates: ["ta3"] })).toMatchObject({ ok: false, message: "cannot link assignment ta3" });
    expect(await rpc("set_plan_link", "t1", { p_assignment: "ta1", p_mates: ["ta1"] })).toMatchObject({ ok: false, message: "cannot link assignment ta1" });
  });
});

describe("handover_teaching_assignments", () => {
  beforeEach(() => {
    run("UPDATE _ctx SET settings = '{\"helix.exam_approval\":\"1\"}'");
    ins("exam_topic_sets", { id: "ets", teacher_id: "t1", subject_id: "sb", teaching_assignment_id: "ta1", approval_status: "approved" });
    ins("exam_topic_sets", { id: "ets2", teacher_id: "t1", subject_id: "sb", teaching_assignment_id: "ta2", approval_status: "approved" });
    run("UPDATE _ctx SET settings = NULL");
    ins("exam_sessions", { id: "e1", topic_set_id: "ets", teacher_id: "t1", subject_id: "sb" });
    ins("exam_session_targets", { session_id: "e1", teaching_assignment_id: "ta1" });
    ins("exam_sessions", { id: "e2", topic_set_id: "ets", teacher_id: "t1", subject_id: "sb" });
    run("UPDATE _ctx SET fixing = 1"); // fixtures: a session spanning two classes
    ins("exam_session_targets", { session_id: "e2", teaching_assignment_id: "ta1" });
    ins("exam_session_targets", { session_id: "e2", teaching_assignment_id: "ta2" });
    run("UPDATE _ctx SET fixing = 0");
  });
  const go = (as: string, items: unknown, extra: object = {}) => rpc("handover_teaching_assignments", as, { p_items: items, ...extra });

  it("moves the class, its topic sets, the sessions fully inside the move, and records the history", async () => {
    const r = await go("boss", [{ assignment_id: "ta1", to_teacher: "t3" }]);
    expect(r.data).toEqual({ moved: 1, topic_sets: 1, sessions_moved: 1, sessions_left: 1, plans_unlinked: 0 }); // e2 also covers ta2, which stays with t1
    expect(rows("SELECT id, teacher_id t FROM teaching_assignments ORDER BY id")).toEqual([{ id: "ta1", t: "t3" }, { id: "ta2", t: "t1" }]);
    expect(rows("SELECT id, teacher_id t FROM exam_topic_sets ORDER BY id")).toEqual([{ id: "ets", t: "t3" }, { id: "ets2", t: "t1" }]);
    expect(rows("SELECT id, teacher_id t FROM exam_sessions ORDER BY id")).toEqual([{ id: "e1", t: "t3" }, { id: "e2", t: "t1" }]);
    // the assignment was created today, so t1's row had no length when closed today: dropped (as in Postgres); t3's row is open from today
    expect(rows("SELECT teacher_id t, from_date f, to_date FROM teaching_assignment_teachers WHERE assignment_id = 'ta1'")).toEqual([{ t: "t3", f: new Date().toISOString().slice(0, 10), to_date: null }]);
    // handing over with an earlier effective date closes t3's row on that date and opens the next
    const earlier = "2000-01-01";
    expect((await go("boss", [{ assignment_id: "ta1", to_teacher: "t2" }], { p_effective: earlier })).ok).toBe(false); // before the previous handover: refused
  });
  it("both classes to the same receiver: the shared session follows; a linked plan stays", async () => {
    run("UPDATE teaching_assignments SET plan_group_id = 'grp'");
    const r = await go("boss", [{ assignment_id: "ta1", to_teacher: "t3" }, { assignment_id: "ta2", to_teacher: "t3" }]);
    expect(r.data).toMatchObject({ moved: 2, topic_sets: 2, sessions_moved: 2, sessions_left: 0, plans_unlinked: 0 });
    expect(rows("SELECT DISTINCT plan_group_id g FROM teaching_assignments")).toEqual([{ g: "grp" }]);
  });
  it("one class of a linked pair moves: the moved one leaves the group and the other is left alone (group of one dissolves)", async () => {
    run("UPDATE teaching_assignments SET plan_group_id = 'grp'");
    const r = await go("boss", [{ assignment_id: "ta1", to_teacher: "t3" }]);
    expect(r.data.plans_unlinked).toBe(1);
    expect(rows("SELECT plan_group_id g FROM teaching_assignments").map((x) => x.g)).toEqual([null, null]);
  });
  it("refuses: no rights, bad date, empty list, same teacher, inactive receiver, unknown assignment", async () => {
    expect(await go("t2", [{ assignment_id: "ta1", to_teacher: "t3" }])).toMatchObject({ ok: false, message: "ไม่มีสิทธิ์ส่งต่อภาระงาน" });
    expect(await go("boss", [{ assignment_id: "ta1", to_teacher: "t3" }], { p_effective: "2999-01-01" })).toMatchObject({ message: "วันที่มีผลต้องไม่เกินวันนี้" });
    expect(await go("boss", [])).toMatchObject({ message: "ไม่มีรายการให้ส่งต่อ" });
    expect(await go("boss", [{ assignment_id: "ta1", to_teacher: "t1" }])).toMatchObject({ message: "เลือกครูผู้รับที่ไม่ใช่ครูเดิม" });
    run("UPDATE profiles SET is_active = 0 WHERE id = 't3'");
    expect(await go("boss", [{ assignment_id: "ta1", to_teacher: "t3" }])).toMatchObject({ message: "ครูผู้รับไม่ได้อยู่ในสถานะใช้งาน" });
    expect(await go("boss", [{ assignment_id: "nope", to_teacher: "t3" }])).toMatchObject({ message: "ไม่พบภาระงาน" });
    expect(rows("SELECT teacher_id t FROM teaching_assignments WHERE id = 'ta1'")[0]!.t).toBe("t1");
  });
});
