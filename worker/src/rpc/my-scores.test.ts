// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../index";
import { schemaDb } from "../api/testdb";

// my_scores answers the student "ดูคะแนน" page in one D1 call: published columns only, the caller must be the student or a guardian.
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
const call = (as: string, body: object) =>
  worker.fetch(new Request("https://w.test/rpc/my_scores", { method: "POST", headers: { authorization: `Bearer ${as}`, "content-type": "application/json" }, body: JSON.stringify(body) }), env).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));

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
  ins("classrooms", { id: "c", grade_level_id: "g", name: "c" });
  ins("classrooms", { id: "c2", grade_level_id: "g", name: "c2" });
  for (const [sid, p] of [["s1", "stu"], ["s2", "stu2"], ["s3", "out"]]) run("INSERT INTO students(id,student_code,first_name,last_name,department_id,profile_id) VALUES (?,?,'F','L','d1',?)", sid, sid, p);
  run("INSERT INTO guardianships(parent_id,student_id) VALUES ('par','s1')");
  ins("student_classroom_enrollments", { student_id: "s1", classroom_id: "c", academic_year: 2569 });
  ins("student_classroom_enrollments", { student_id: "s2", classroom_id: "c2", academic_year: 2569 });
  ins("subjects", { id: "sb", code: "S1", name_th: "S1", subject_type: "basic", department_id: "d1" });
  ins("subjects", { id: "sb2", code: "S2", name_th: "S2", subject_type: "basic", department_id: "d1" });
  ins("teaching_assignments", { id: "ta", classroom_id: "c", subject_id: "sb", academic_year: 2569 });
  ins("teaching_assignments", { id: "ta-old", classroom_id: "c", subject_id: "sb", academic_year: 2568 }); // last year
  ins("teaching_assignments", { id: "ta2", classroom_id: "c2", subject_id: "sb2", academic_year: 2569 }); // another room
  run("INSERT INTO department_settings(department_id,score_collect_pct,score_exam_pct) VALUES ('d1',60,40)");
  ins("score_items", { id: "i1", teaching_assignment_id: "ta", kind: "exam", label: "mid", max_score: 40, publish_at: "2000-01-01T00:00:00.000Z" });
  ins("score_items", { id: "i2", teaching_assignment_id: "ta", kind: "collect", label: "later", max_score: 10, publish_at: "2999-01-01T00:00:00.000Z" }); // scheduled
  ins("score_items", { id: "i3", teaching_assignment_id: "ta-old", kind: "exam", label: "old", max_score: 10, publish_at: "2000-01-01T00:00:00.000Z" });
  ins("score_items", { id: "i4", teaching_assignment_id: "ta2", kind: "exam", label: "other room", max_score: 10, publish_at: "2000-01-01T00:00:00.000Z" });
  ins("student_item_scores", { score_item_id: "i1", student_id: "s1", score: 30 });
  ins("student_item_scores", { score_item_id: "i2", student_id: "s1", score: 9 }); // typed early: must not leave the server
  ins("student_item_scores", { score_item_id: "i4", student_id: "s2", score: 5 });
});
afterEach(() => vi.unstubAllGlobals());

describe("my_scores", () => {
  it("returns this year's subjects of the student's room with only published columns and their scores", async () => {
    const r = await call("stu", {});
    expect(r.status).toBe(200);
    const d = r.body.data;
    expect(d.assignments.map((a: any) => a.id)).toEqual(["ta"]);
    expect([d.assignments[0].dept_collect_pct, d.assignments[0].dept_exam_pct]).toEqual([60, 40]);
    expect(d.items.map((i: any) => i.id)).toEqual(["i1"]);
    expect(d.scores.map((s: any) => [s.score_item_id, s.score])).toEqual([["i1", 30]]);
  });
  it("a guardian sees their child; another student's or a stranger's id is refused", async () => {
    expect((await call("par", { p_student_id: "s1" })).body.data.items.map((i: any) => i.id)).toEqual(["i1"]);
    expect((await call("par", { p_student_id: "s2" })).status).toBe(400);
    expect((await call("stu2", { p_student_id: "s1" })).status).toBe(400);
    expect((await call("out", {})).body.data.assignments).toEqual([]); // a student with no enrollment: an empty page, not an error
  });
  it("is one D1 call", async () => {
    n = 0;
    await call("stu", {});
    expect(n).toBe(1);
  });
});
