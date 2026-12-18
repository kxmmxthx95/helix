// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WriteRequest } from "./protocol";
import { schemaDb } from "./testdb";
import { handleWrite } from "./write";

let raw: ReturnType<typeof schemaDb>["raw"];
let env: { DB: D1Database; SUPABASE_URL: string; SUPABASE_ANON_KEY: string };
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
const lj = (t: string) => [{ type: "p", children: [{ text: t }] }];

async function write(as: string, r: Partial<WriteRequest>) {
  try {
    await handleWrite(new Request("https://w.test/w", { method: "POST", headers: { authorization: `Bearer ${as}` }, body: JSON.stringify({ filters: [], ors: [], ...r }) }), env as never, { writable: new Set(["exam_questions", "exam_question_choices"]) });
    return "ok";
  } catch (e: any) { return e.message as string; }
}
const byId = (id: string) => [{ col: "id", op: "eq", val: id }] as never;
const LOCKED = /มีนักเรียนตอบแล้ว/;

beforeEach(() => {
  const t = schemaDb({ rules: true });
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" };
  vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => Response.json({ id: ((init.headers as Record<string, string>).authorization ?? "").slice(7) }));
  run("INSERT INTO departments(id,code,name) VALUES ('d1','A','A')");
  run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES ('staff','s','s','d1'),('admin','a','a','d1')");
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('staff','staff'),('admin','super_admin')");
  for (const q of ["answered", "fresh"]) {
    run("INSERT INTO exam_questions(id,subject_id,question_type,prompt,prompt_json,created_by) VALUES (?, 's1','multiple_choice','p',?, 'staff')", q, JSON.stringify(lj("p")));
    run("INSERT INTO exam_question_choices(id,question_id,label,label_json,is_correct,position) VALUES (?,?, 'A', ?, 1, 0), (?,?, 'B', ?, 0, 1)", `${q}-a`, q, JSON.stringify(lj("A")), `${q}-b`, q, JSON.stringify(lj("B")));
  }
  run("INSERT INTO exam_attempt_answers(attempt_id,question_id,choice_id) VALUES ('at1','answered','answered-a')");
});
afterEach(() => vi.unstubAllGlobals());

describe("answered exam questions are locked", () => {
  it("lets anyone edit a question nobody answered yet", async () => {
    expect(await write("staff", { table: "exam_questions", op: "update", values: { prompt: "new" }, filters: byId("fresh") })).toBe("ok");
    expect(await write("staff", { table: "exam_question_choices", op: "delete", filters: [{ col: "question_id", op: "eq", val: "fresh" }] as never })).toBe("ok");
  });
  it("blocks prompt, answer key and choice changes for non-admins", async () => {
    expect(await write("staff", { table: "exam_questions", op: "update", values: { prompt: "new" }, filters: byId("answered") })).toMatch(LOCKED);
    expect(await write("staff", { table: "exam_questions", op: "update", values: { prompt_json: lj("new") }, filters: byId("answered") })).toMatch(LOCKED);
    expect(await write("staff", { table: "exam_question_choices", op: "update", values: { is_correct: false }, filters: byId("answered-a") })).toMatch(LOCKED);
    expect(await write("staff", { table: "exam_question_choices", op: "update", values: { label: "X" }, filters: byId("answered-b") })).toMatch(LOCKED);
    expect(await write("staff", { table: "exam_question_choices", op: "delete", filters: byId("answered-b") })).toMatch(LOCKED);
    expect(await write("staff", { table: "exam_question_choices", op: "insert", values: { question_id: "answered", label: "C", position: 2 } })).toMatch(LOCKED);
  });
  it("still allows tags, topic, difficulty and an unchanged save", async () => {
    expect(await write("staff", { table: "exam_questions", op: "update", values: { tags: ["a"], topic: "t", difficulty: "hard" }, filters: byId("answered") })).toBe("ok");
    // the editor resends every field; same content in other JSON formatting must not trip the lock
    expect(await write("staff", { table: "exam_questions", op: "update", values: { prompt: "p", prompt_json: lj("p"), correct_answer: null, tags: ["b"] }, filters: byId("answered") })).toBe("ok");
    expect(await write("staff", { table: "exam_question_choices", op: "update", values: { label: "A", label_json: lj("A"), is_correct: true, position: 0 }, filters: byId("answered-a") })).toBe("ok");
  });
  it("lets a super_admin correct it", async () => {
    expect(await write("admin", { table: "exam_questions", op: "update", values: { prompt: "fixed typo" }, filters: byId("answered") })).toBe("ok");
    expect(await write("admin", { table: "exam_question_choices", op: "update", values: { label: "A!" }, filters: byId("answered-a") })).toBe("ok");
  });
});
