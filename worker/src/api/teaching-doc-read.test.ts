// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../index";
import type { ApiResponse } from "./protocol";
import { schemaDb } from "./testdb";

let raw: ReturnType<typeof schemaDb>["raw"];
let env: Env;
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
function ins(table: string, v: Record<string, unknown>) {
  const cols = raw.prepare(`SELECT name, type, "notnull" nn, dflt_value d, pk FROM pragma_table_info('${table}')`).all() as { name: string; type: string; nn: number; d: unknown; pk: number }[];
  const row: Record<string, unknown> = { ...v };
  for (const c of cols) if (!(c.name in row) && c.nn && c.d === null && !c.pk) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 1 : "x";
  run(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, ...Object.values(row));
}
async function read(as: string, table: string, columns: string[]) {
  const res = await worker.fetch(new Request("https://w.test/q", { method: "POST", headers: { authorization: `Bearer ${as}` }, body: JSON.stringify({ table, columns, filters: [], ors: [], order: [{ col: columns[0], asc: true }], limit: 100, offset: 0 }) }), env);
  const body = (await res.json()) as ApiResponse<Record<string, unknown>[]>;
  if (body.error) throw new Error(body.error.message);
  return body.data;
}

beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" } as unknown as Env;
  vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => Response.json({ id: ((init.headers as Record<string, string>).authorization ?? "").replace("Bearer ", "") }));
  run("INSERT INTO departments(id,code,name) VALUES ('d1','A','A'),('d2','B','B')");
  for (const [id, d] of [["stu", "d1"], ["stu2", "d1"], ["t1", "d1"], ["far", "d2"]]) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?,?,'L',?)", id, id, d);
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('stu','student'),('stu2','student'),('t1','teacher'),('far','teacher')");
  ins("grade_levels", { id: "g", department_id: "d1", code: "G1" });
  ins("grade_levels", { id: "g2", department_id: "d1", code: "G2" });
  ins("classrooms", { id: "c", grade_level_id: "g", name: "c" });
  ins("classrooms", { id: "c2", grade_level_id: "g2", name: "c2" });
  for (const [sid, p, c] of [["s1", "stu", "c"], ["s2", "stu2", "c2"]]) {
    run("INSERT INTO students(id,student_code,first_name,last_name,department_id,profile_id) VALUES (?,?,'F','L','d1',?)", sid, sid, p);
    ins("student_classroom_enrollments", { student_id: sid, classroom_id: c, academic_year: 2569 });
  }
  ins("teaching_assignments", { id: "ta", classroom_id: "c", subject_id: "sb", academic_year: 2569 });
  run("INSERT INTO plan_subjects(id,department_id,name) VALUES ('ps','d1','x')");
  run("INSERT INTO plan_lessons(id,subject_id,grade_level_id,name) VALUES ('L','ps','g','l'),('L2','ps','g','l2')");
  run("INSERT INTO plan_topics(id,lesson_id,name) VALUES ('T','L','t')");
  run("INSERT INTO plan_lesson_subjects(lesson_id,subject_id) VALUES ('L','sb')"); // L2 is not taught in the student's room
  run("INSERT INTO learning_areas(id,code,name) VALUES ('la','X','x')");
  run("INSERT INTO doc_templates(id,learning_area_id,name) VALUES ('tpl','la','a')");
  run("INSERT INTO teaching_docs(id,lesson_id,topic_id,student_visible) VALUES ('dL','L',NULL,1),('dT','L','T',0),('dL2','L2',NULL,1)");
  run("INSERT INTO teaching_doc_pages(id,doc_id,template_id,sort_order) VALUES ('pL','dL','tpl',0),('pT','dT','tpl',0),('pL2','dL2','tpl',0)");
  run("INSERT INTO teaching_doc_blocks(page_id,slot_id,body) VALUES ('pL','s','a'),('pT','s','b'),('pL2','s','c')");
});
afterEach(() => vi.unstubAllGlobals());

describe("who reads teaching documents", () => {
  it("a student sees only visible documents of lessons their own room is taught, with their pages and blocks", async () => {
    expect((await read("stu", "teaching_docs", ["id"])).map((r) => r.id)).toEqual(["dL"]);
    expect((await read("stu", "teaching_doc_pages", ["id"])).map((r) => r.id)).toEqual(["pL"]);
    expect((await read("stu", "teaching_doc_blocks", ["page_id"])).map((r) => r.page_id)).toEqual(["pL"]);
  });
  it("a student of another grade sees nothing", async () => {
    expect(await read("stu2", "teaching_docs", ["id"])).toEqual([]);
  });
  it("a teacher of the department sees every document, including hidden ones; another department sees none", async () => {
    expect((await read("t1", "teaching_docs", ["id"])).map((r) => r.id)).toEqual(["dL", "dL2", "dT"]);
    expect(await read("far", "teaching_docs", ["id"])).toEqual([]);
  });
});
