// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDb } from "../../../src/lib/db";
import { fetchPracticeHome } from "../../../src/lib/practiceHome";
import worker, { type Env } from "../index";
import { schemaDb } from "./testdb";

// The student แบบฝึกหัด page loads through the practice_home rpc (src/lib/practiceHome.ts). Run it through the real client and the worker; the rpc's own rules are in rpc/practice-home.test.ts.
let raw: ReturnType<typeof schemaDb>["raw"];
let n = 0; // D1 calls since the last read of calls()
const calls = () => { const c = n; n = 0; return c; };
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
function ins(table: string, v: Record<string, unknown>) {
  const cols = raw.prepare(`SELECT name, type, "notnull" nn, dflt_value d, pk FROM pragma_table_info('${table}')`).all() as { name: string; type: string; nn: number; d: unknown; pk: number }[];
  const row: Record<string, unknown> = { ...v };
  for (const c of cols) if (!(c.name in row) && c.nn && c.d === null && !c.pk) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 1 : "x";
  run(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, ...Object.values(row));
}
const as = (token: string) => createDb({ baseUrl: "https://w.test", getToken: async () => token }) as never;
const home = (token: string, studentId: string) => fetchPracticeHome(as(token), studentId);

beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  n = 0;
  const real = t.d1 as unknown as { prepare: (s: string) => Record<string, (...a: unknown[]) => unknown>; batch: (l: unknown[]) => unknown };
  const wrap = (st: Record<string, (...a: unknown[]) => unknown>): unknown => ({ bind: (...a: unknown[]) => wrap(st.bind!(...a) as never), all: () => (n++, st.all!()), first: () => (n++, st.first!()), run: () => (n++, st.run!()), __st: st });
  const counted = { prepare: (s: string) => wrap(real.prepare(s)), batch: (l: { __st: never }[]) => (n++, real.batch(l.map((x) => x.__st))) };
  const env = { DB: counted, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" } as unknown as Env;
  // calls to the API go to the worker; everything else is the worker's own auth lookup (the bearer token is the user id)
  vi.stubGlobal("fetch", async (u: string | Request, init: RequestInit) =>
    String(typeof u === "string" ? u : u.url).startsWith("https://w.test") ? worker.fetch(new Request(u, init), env) : Response.json({ id: ((init.headers as Record<string, string>).authorization ?? "").replace("Bearer ", "") }));
  run("PRAGMA foreign_keys = OFF");
  run("INSERT INTO departments(id,code,name) VALUES ('d1','A','A')");
  for (const id of ["stu", "stu2"]) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?,?,'L','d1')", id, id);
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('stu','student'),('stu2','student')");
  ins("grade_levels", { id: "g", department_id: "d1", code: "G1" });
  ins("grade_levels", { id: "g2", department_id: "d1", code: "G2" });
  ins("classrooms", { id: "c", grade_level_id: "g", name: "c" });
  ins("classrooms", { id: "c2", grade_level_id: "g2", name: "c2" });
  for (const [sid, p, c] of [["s1", "stu", "c"], ["s2", "stu2", "c2"]]) {
    run("INSERT INTO students(id,student_code,first_name,last_name,department_id,profile_id) VALUES (?,?,'F','L','d1',?)", sid, sid, p);
    ins("student_classroom_enrollments", { student_id: sid, classroom_id: c, academic_year: 2569 });
  }
  ins("student_classroom_enrollments", { student_id: "s1", classroom_id: "c", academic_year: 2568, created_at: "2000-01-01" }); // an older enrollment must not win
  for (const [id, code] of [["sb", "S1"], ["sb2", "S2"], ["sb3", "S3"]]) ins("subjects", { id, code, name_th: code, subject_type: "basic", department_id: "d1" });
  ins("teaching_assignments", { id: "ta", classroom_id: "c", subject_id: "sb", academic_year: 2569, plan_group_id: "grp" });
  ins("teaching_assignments", { id: "ta-old", classroom_id: "c", subject_id: "sb3", academic_year: 2568 }); // last year's subject
  ins("teaching_assignments", { id: "ta2", classroom_id: "c2", subject_id: "sb2", academic_year: 2569 });
  run("INSERT INTO plan_subjects(id,department_id,name) VALUES ('ps','d1','plan')");
  run("INSERT INTO plan_lessons(id,subject_id,grade_level_id,name) VALUES ('L','ps','g','lesson')");
  run("INSERT INTO plan_topics(id,lesson_id,name,sort_order) VALUES ('T','L','topic',3)");
  run("INSERT INTO plan_lesson_subjects(lesson_id,subject_id) VALUES ('L','sb')");
  ins("practice_sets", { id: "set", subject_id: "sb", topic_id: "T", is_teacher_curated: 1 });
  ins("practice_sets", { id: "set2", subject_id: "sb2", topic_id: null, title: "other grade", is_teacher_curated: 1 });
  for (const q of ["q1", "q2"]) ins("practice_set_questions", { set_id: "set", question_id: q, position: q === "q1" ? 0 : 1 });
});
afterEach(() => vi.unstubAllGlobals());

describe("fetchPracticeHome (room, sets with topics and counts, tried sets: one rpc)", () => {
  it("returns the newest enrollment's room with this year's subjects and รวมแผน links only", async () => {
    const r = await home("stu", "s1");
    expect(r.classroom).toEqual({ classroomId: "c", academicYear: 2569 });
    expect(r.subjects.map((s) => s.id)).toEqual(["sb"]); // not last year's sb3, not the other room's sb2
    expect([...r.links]).toEqual([["sb", "grp"]]);
    expect(Object.keys(r.subjects[0]!).sort()).toEqual(["cover_focus_x", "cover_focus_y", "cover_path", "code", "id", "learning_area_id", "name_th", "updated_at"].sort()); // only what the page uses
  });
  it("a student with no enrollment gets an empty room", async () => {
    run("DELETE FROM student_classroom_enrollments WHERE student_id = 's1'");
    const r = await home("stu", "s1");
    expect([r.classroom, r.subjects, [...r.links]]).toEqual([null, [], []]);
  });
  it("a student gets their room's set with its topic, lesson tags and question count, and none of another room's", async () => {
    const r = await home("stu", "s1");
    expect(r.sets.map((s) => s.id)).toEqual(["set"]);
    expect("practice_set_questions" in r.sets[0]!).toBe(false); // embeds are stripped from the set
    // plan_subjects is teachers-only, so a student reads its name as null: same as the by-id lookup this replaces
    expect(r.topics).toEqual([{ id: "T", name: "topic", lessonId: "L", lessonName: "lesson", planSubjectId: "ps", planSubjectName: "—", order: [0, 3], taggedSubjectIds: ["sb"] }]);
    expect([...r.qCounts]).toEqual([["T", { setId: "set", count: 2 }]]);
  });
  it("a student of another room does not see it", async () => {
    expect((await home("stu2", "s2")).sets.map((s) => s.id)).toEqual(["set2"]);
  });
  it("lists the sets the student has submitted, and only their own", async () => {
    ins("practice_attempts", { id: "a1", set_id: "set", student_id: "s1", status: "submitted" });
    ins("practice_attempts", { id: "a2", set_id: "set2", student_id: "s1", status: "in_progress" });
    ins("practice_attempts", { id: "a3", set_id: "set2", student_id: "s2", status: "submitted" });
    expect([...(await home("stu", "s1")).tried]).toEqual(["set"]);
  });
  it("is one D1 call", async () => {
    calls();
    await home("stu", "s1");
    expect(calls()).toBe(1);
  });
});

it("shows exam practice prompts and choices only to the targeted class, without answers or live questions", async () => {
  ins("exam_topic_sets", { id: "ts", approval_status: "approved" });
  ins("exam_sessions", { id: "exam", topic_set_id: "ts", is_enabled: 1 });
  ins("exam_session_targets", { session_id: "exam", teaching_assignment_id: "ta" });
  for (const id of ["practice", "live"]) {
    ins("exam_questions", { id, question_type: "multiple_choice", subject_id: "sb", prompt: id });
    ins("exam_question_choices", { id: id + "-a", question_id: id, label: "A", is_correct: 1 });
  }
  ins("exam_session_practice_questions", { session_id: "exam", question_id: "practice" });
  ins("exam_session_questions", { session_id: "exam", question_id: "live" });
  for (const token of ["stu", "stu2"]) {
    const db = createDb({ baseUrl: "https://w.test", getToken: async () => token });
    const allowed = token === "stu";
    expect((await db.from("exam_session_practice_questions").select("question_id")).data).toEqual(allowed ? [{ question_id: "practice" }] : []);
    const questions = await db.from("exam_questions_for_attempt").select("*");
    const choices = await db.from("exam_question_choices_for_attempt").select("*");
    expect(questions.data?.map(q => q.id)).toEqual(allowed ? ["practice"] : []);
    expect(choices.data?.map(c => c.id)).toEqual(allowed ? ["practice-a"] : []);
    if (allowed) {
      expect(questions.data![0]).not.toHaveProperty("correct_answer");
      expect(choices.data![0]).not.toHaveProperty("is_correct");
    }
  }
});
