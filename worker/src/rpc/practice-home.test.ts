// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../index";
import { schemaDb } from "../api/testdb";

// practice_home answers the student page in one D1 call with the visibility written out as joins. It must show what the page shows and never
// more than the select engine's row-level security would.
let raw: ReturnType<typeof schemaDb>["raw"];
let env: Env;
let n = 0; // D1 calls
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
function ins(table: string, v: Record<string, unknown>) {
  const cols = raw.prepare(`SELECT name, type, "notnull" nn, dflt_value d, pk FROM pragma_table_info('${table}')`).all() as { name: string; type: string; nn: number; d: unknown; pk: number }[];
  const row: Record<string, unknown> = { ...v };
  for (const c of cols) if (!(c.name in row) && c.nn && c.d === null && !c.pk) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 1 : "x";
  run(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, ...Object.values(row));
}
const call = (path: string, as: string, body: object) =>
  worker.fetch(new Request("https://w.test" + path, { method: "POST", headers: { authorization: `Bearer ${as}`, "content-type": "application/json" }, body: JSON.stringify(body) }), env).then(async (r) => ({ status: r.status, timing: r.headers.get("server-timing"), body: (await r.json()) as any }));
const home = async (as: string, args: object = {}) => {
  const r = await call("/rpc/practice_home", as, args);
  return r.status === 200 ? { ok: true as const, data: r.body.data as any } : { ok: false as const, status: r.status };
};
/** set ids the select engine lets this caller read */
const visibleToEngine = async (as: string) => new Set(((await call("/q", as, { table: "practice_sets", columns: ["id"], filters: [], ors: [], order: [] })).body.data as { id: string }[]).map((r) => r.id));

beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  n = 0;
  const real = t.d1 as unknown as { prepare: (s: string) => Record<string, (...a: unknown[]) => unknown>; batch: (l: unknown[]) => unknown };
  const wrap = (st: Record<string, (...a: unknown[]) => unknown>): unknown => ({ bind: (...a: unknown[]) => wrap(st.bind!(...a) as never), all: () => (n++, st.all!()), first: () => (n++, st.first!()), run: () => (n++, st.run!()), __st: st });
  env = { DB: { prepare: (s: string) => wrap(real.prepare(s)), batch: (l: { __st: never }[]) => (n++, real.batch(l.map((x) => x.__st))) }, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" } as unknown as Env;
  vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => Response.json({ id: ((init.headers as Record<string, string>).authorization ?? "").replace("Bearer ", "") }));
  run("PRAGMA foreign_keys = OFF");
  run("INSERT INTO departments(id,code,name) VALUES ('d1','A','A')");
  for (const id of ["stu", "stu2", "par", "out"]) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?,?,'L','d1')", id, id);
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('stu','student'),('stu2','student'),('par','parent'),('out','student')");
  ins("grade_levels", { id: "g", department_id: "d1", code: "G1" });
  ins("grade_levels", { id: "g2", department_id: "d1", code: "G2" });
  ins("classrooms", { id: "c", grade_level_id: "g", name: "c" });
  ins("classrooms", { id: "c2", grade_level_id: "g2", name: "c2" });
  for (const [sid, p] of [["s1", "stu"], ["s2", "stu2"], ["s3", "out"]]) run("INSERT INTO students(id,student_code,first_name,last_name,department_id,profile_id) VALUES (?,?,'F','L','d1',?)", sid, sid, p);
  run("INSERT INTO guardianships(parent_id,student_id) VALUES ('par','s1')");
  ins("student_classroom_enrollments", { student_id: "s1", classroom_id: "c2", academic_year: 2568, created_at: "2000-01-01" }); // older: must not win
  ins("student_classroom_enrollments", { student_id: "s1", classroom_id: "c", academic_year: 2569 });
  ins("student_classroom_enrollments", { student_id: "s2", classroom_id: "c2", academic_year: 2569 });
  for (const [id, code] of [["sb", "S1"], ["sb2", "S2"], ["sb3", "S3"]]) ins("subjects", { id, code, name_th: code, subject_type: "basic", department_id: "d1" });
  ins("teaching_assignments", { id: "ta", classroom_id: "c", subject_id: "sb", academic_year: 2569, plan_group_id: "grp" });
  ins("teaching_assignments", { id: "ta-old", classroom_id: "c", subject_id: "sb3", academic_year: 2568 }); // last year's subject
  ins("teaching_assignments", { id: "ta2", classroom_id: "c2", subject_id: "sb2", academic_year: 2569 });
  run("INSERT INTO plan_subjects(id,department_id,name) VALUES ('ps','d1','plan')");
  run("INSERT INTO plan_lessons(id,subject_id,grade_level_id,name,sort_order) VALUES ('L','ps','g','lesson',2),('L2','ps','g','untagged',3),('L3','ps','g2','other grade',4)");
  run("INSERT INTO plan_topics(id,lesson_id,name,sort_order) VALUES ('T','L','topic',3),('T2','L2','untagged topic',1),('T3','L3','other topic',1),('T4','L3','another topic',2)");
  run("INSERT INTO plan_lesson_subjects(lesson_id,subject_id) VALUES ('L','sb'),('L','sb2'),('L2','sb2'),('L3','sb2')");
  ins("practice_sets", { id: "set1", subject_id: "sb", topic_id: null, title: "direct", is_teacher_curated: 1 });
  ins("practice_sets", { id: "set2", subject_id: null, topic_id: "T", is_teacher_curated: 1 }); // topic-only, lesson tagged with the room's subject
  ins("practice_sets", { id: "set3", subject_id: null, topic_id: "T2", is_teacher_curated: 1 }); // grade matches, lesson not tagged with the room's subjects
  ins("practice_sets", { id: "set4", subject_id: "sb2", topic_id: null, title: "other room", is_teacher_curated: 1 });
  ins("practice_sets", { id: "set5", subject_id: "sb", topic_id: "T4", is_teacher_curated: 1 }); // the room's subject, but a lesson of another grade
  ins("practice_sets", { id: "set6", subject_id: null, topic_id: "T3", is_teacher_curated: 1 }); // topic-only of grade g2
  ins("practice_sets", { id: "set7", subject_id: "sb", topic_id: null, title: "not curated", is_teacher_curated: 0 });
  for (const q of ["q1", "q2"]) ins("practice_set_questions", { set_id: "set2", question_id: q, position: q === "q1" ? 0 : 1 });
  ins("practice_attempts", { id: "a1", set_id: "set2", student_id: "s1", status: "submitted" });
  ins("practice_attempts", { id: "a2", set_id: "set1", student_id: "s1", status: "in_progress" });
  ins("practice_attempts", { id: "a3", set_id: "set6", student_id: "s2", status: "submitted" });
});
afterEach(() => vi.unstubAllGlobals());

const ids = (r: { sets: { id: string }[] }) => r.sets.map((s) => s.id).sort();

describe("practice_home", () => {
  it("a student gets their newest room, this year's subjects, links, the sets their room studies (with topic and question count) and the sets they submitted", async () => {
    const r = await home("stu");
    expect(r.ok && r.data.classroom).toEqual({ classroomId: "c", academicYear: 2569 });
    expect(r.ok && r.data.subjects.map((s: any) => s.id)).toEqual(["sb"]); // not last year's sb3, not the other room's sb2
    expect(r.ok && Object.keys(r.data.subjects[0]).sort()).toEqual(["code", "cover_focus_x", "cover_focus_y", "cover_path", "id", "learning_area_id", "name_th", "updated_at"]);
    expect(r.ok && r.data.links).toEqual([{ subject_id: "sb", plan_group_id: "grp" }]);
    expect(r.ok && ids(r.data)).toEqual(["set1", "set2"]); // not set3 (lesson untagged), set4 (other room), set5/set6 (other grade), set7 (not curated)
    const set2 = r.ok && r.data.sets.find((s: any) => s.id === "set2");
    expect(set2).toMatchObject({ id: "set2", subject_id: null, topic_id: "T", is_teacher_curated: true, question_count: 2, topic: { id: "T", name: "topic", sort_order: 3, lesson: { id: "L", name: "lesson", sort_order: 2, subject_id: "ps", tagged_subject_ids: ["sb"] } } });
    expect(r.ok && r.data.sets.find((s: any) => s.id === "set1").topic).toBeNull();
    expect(r.ok && r.data.tried).toEqual(["set2"]); // a1 submitted; a2 is still open
  });
  it("a guardian gets the chosen child's page, and only their children's", async () => {
    expect(await home("par", { p_student_id: "s1" })).toEqual(await home("stu"));
    expect((await home("par")).ok).toBe(false); // a parent has no page of their own
    expect((await home("par", { p_student_id: "s2" })).ok).toBe(false); // not their child
  });
  it("nobody else reads another student's page", async () => {
    expect((await home("stu", { p_student_id: "s2" })).ok).toBe(false);
    expect((await home("out", { p_student_id: "s1" })).ok).toBe(false);
    expect((await home("nobody")).ok).toBe(false);
  });
  it("each room gets its own sets", async () => {
    const r = await home("stu2");
    expect(r.ok && ids(r.data)).toEqual(["set4", "set6"]);
    expect(r.ok && r.data.tried).toEqual(["set6"]);
  });
  it("a student with no enrollment gets an empty page", async () => {
    const r = await home("out");
    expect(r.ok && [r.data.classroom, r.data.subjects, r.data.sets, r.data.tried]).toEqual([null, [], [], []]);
  });
  it("never shows a set the select engine would hide from the same caller", async () => {
    for (const [as, args] of [["stu", {}], ["stu2", {}], ["par", { p_student_id: "s1" }]] as const) {
      const r = await home(as, args);
      const allowed = await visibleToEngine(as);
      expect(r.ok && r.data.sets.every((s: { id: string }) => allowed.has(s.id))).toBe(true);
    }
  });
  it("is one D1 call, and says how long the function took (Server-Timing)", async () => {
    n = 0;
    const r = await call("/rpc/practice_home", "stu", {});
    expect(n).toBe(1);
    expect(r.timing).toMatch(/^rpc;dur=\d+$/);
  });
});
