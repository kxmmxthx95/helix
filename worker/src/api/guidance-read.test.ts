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
async function ids(as: string) {
  const res = await worker.fetch(new Request("https://w.test/q", { method: "POST", headers: { authorization: `Bearer ${as}` }, body: JSON.stringify({ table: "guidance_results", columns: "*", filters: [], ors: [], order: [{ col: "created_at", asc: false }], limit: 100, offset: 0 }) }), env);
  const body = (await res.json()) as ApiResponse<{ id: string }[]>;
  if (body.error) throw new Error(body.error.message);
  return body.data.map((r) => r.id).sort();
}

beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" } as unknown as Env;
  vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => Response.json({ id: ((init.headers as Record<string, string>).authorization ?? "").replace("Bearer ", "") }));
  run("INSERT INTO departments(id,code,name) VALUES ('d1','A','A'),('d2','B','B')");
  for (const [id, d] of [["stu", "d1"], ["stu2", "d1"], ["par", "d1"], ["teach", "d1"], ["home", "d1"], ["other", "d1"], ["head", "d1"], ["headfar", "d2"], ["staff", "d2"]]) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?,?,'L',?)", id, id, d);
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('stu','student'),('stu2','student'),('par','parent'),('teach','teacher'),('home','teacher'),('other','teacher'),('head','dept_director'),('headfar','dept_director'),('staff','staff')");
  ins("grade_levels", { id: "g", department_id: "d1", code: "G1" });
  ins("classrooms", { id: "c", grade_level_id: "g", name: "c" });
  ins("classrooms", { id: "c2", grade_level_id: "g", name: "c2" });
  for (const [sid, p, c] of [["s1", "stu", "c"], ["s2", "stu2", "c2"]]) {
    run("INSERT INTO students(id,student_code,first_name,last_name,department_id,profile_id) VALUES (?,?,'F','L','d1',?)", sid, sid, p);
    ins("student_classroom_enrollments", { student_id: sid, classroom_id: c, academic_year: 2569 });
    ins("guidance_results", { id: "r-" + sid, student_id: sid, answers: "[]", score_r: 1, score_i: 1, score_a: 1, score_s: 1, score_e: 1, score_c: 1, code: "RIA" });
  }
  run("INSERT INTO guardianships(parent_id,student_id) VALUES ('par','s1')");
  ins("teaching_assignments", { id: "ta", classroom_id: "c", teacher_id: "teach", academic_year: 2569 });
  ins("classroom_homeroom_teachers", { classroom_id: "c", teacher_id: "home", academic_year: 2569 });
  ins("teaching_assignments", { id: "ta-old", classroom_id: "c2", teacher_id: "other", academic_year: 2568 }); // taught c2 in an earlier year only
});
afterEach(() => vi.unstubAllGlobals());

describe("who reads guidance results", () => {
  it.each([
    ["stu", ["r-s1"]], // own only
    ["par", ["r-s1"]], // own child
    ["teach", ["r-s1"]], // teaches the student's room this year
    ["home", ["r-s1"]], // homeroom teacher
    ["other", []], // taught the room only in another year
    ["head", ["r-s1", "r-s2"]], // dept head, same department
    ["headfar", []], // dept head, other department
    ["staff", ["r-s1", "r-s2"]], // org-wide
  ])("%s", async (who, want) => expect(await ids(who as string)).toEqual(want));
});
