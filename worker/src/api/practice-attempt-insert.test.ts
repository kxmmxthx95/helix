// @vitest-environment node
import { beforeEach, expect, it, vi } from "vitest";
import { schemaDb } from "./testdb";
import { handleWrite } from "./write";
let raw: any; let env: any;
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...p);
beforeEach(() => {
  const t = schemaDb(); raw = t.raw; env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" };
  vi.stubGlobal("fetch", async (_u: string, init: any) => Response.json({ id: (init.headers.authorization ?? "").slice(7) }));
});
const ins = async (set: string) => {
  try { await handleWrite(new Request("https://w.test/w", { method: "POST", headers: { authorization: "Bearer u-stu" }, body: JSON.stringify({ table: "practice_attempts", op: "insert", filters: [], ors: [], values: { set_id: set, student_id: "s1", question_order: ["a"] }, returning: "*", single: "one" }) }), env); return 200; } catch (e: any) { return e.status + " " + e.message; }
};
it("a student can start a practice attempt (insert returning needs the select policy on the new row)", async () => {
  run("INSERT INTO departments(id,code,name) VALUES ('d1','A','A')");
  run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES ('u-stu','a','b','d1'),('u-t','t','t','d1')");
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('u-stu','student')");
  run("INSERT INTO grade_levels(id,code,name,department_id) VALUES ('g1','M1','M1','d1')");
  run("INSERT INTO classrooms(id,grade_level_id,name) VALUES ('c1','g1','1')");
  run("INSERT INTO students(id,student_code,first_name,last_name,department_id,profile_id) VALUES ('s1','1','a','b','d1','u-stu')");
  run("INSERT INTO student_classroom_enrollments(student_id,classroom_id,academic_year) VALUES ('s1','c1',2569)");
  run("INSERT INTO learning_areas(id,code,name) VALUES ('la','L','L')");
  run("INSERT INTO subjects(id,code,name_th,learning_area_id,subject_type,credits,hours_per_week,department_id) VALUES ('sub1','X','Bio','la','additional',1,2,'d1')");
  run("INSERT INTO teaching_assignments(teacher_id,subject_id,classroom_id,academic_year,periods_per_week) VALUES ('u-t','sub1','c1',2569,2)");
  run("INSERT INTO plan_subjects(id,department_id,name) VALUES ('ps1','d1','Bio')");
  run("INSERT INTO plan_lessons(id,subject_id,grade_level_id,name) VALUES ('l1','ps1','g1','L')");
  run("INSERT INTO plan_topics(id,lesson_id,name) VALUES ('t1','l1','T'),('t2','l1','T2')");
  run("INSERT INTO practice_sets(id,subject_id,created_by,topic_id) VALUES ('setA','sub1','u-t',NULL),('setB','sub1','u-t','t1'),('setC',NULL,'u-t','t2')");
  expect([await ins("setA"), await ins("setB"), await ins("setC")]).toEqual([200, 200, 200]);
});
