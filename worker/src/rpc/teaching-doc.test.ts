// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiEnv } from "../api/query";
import { schemaDb } from "../api/testdb";
import { handleRpc } from "./index";

let raw: ReturnType<typeof schemaDb>["raw"];
let env: ApiEnv;
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
const rows = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as Record<string, any>[];
const token = (sub: string) => `h.${btoa(JSON.stringify({ sub, session_id: "s" }))}.s`;
async function save(as: string, args: object, name = "teaching_doc_save") {
  try {
    const res = await handleRpc(new Request("https://w.test/rpc/" + name, { method: "POST", headers: { authorization: `Bearer ${token(as)}` }, body: JSON.stringify(args) }), env, name);
    return { ok: true as const, data: res.data as any };
  } catch (e: any) {
    return { ok: false as const, message: e.message as string };
  }
}
const HI = '[{"type":"p","children":[{"text":"hi"}]}]';
const base = { p_lesson_id: "L", p_topic_id: null, p_version: 0, p_body: HI };

beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" };
  vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => Response.json({ id: JSON.parse(atob(((init.headers as Record<string, string>).authorization ?? "").slice(7).split(".")[1]!)).sub }));
  run("INSERT INTO departments(id,code,name) VALUES ('d1','A','A'),('d2','B','B')");
  for (const [id, d] of [["t1", "d1"], ["t2", "d1"], ["far", "d2"], ["stu", "d1"], ["dir", "d2"]]) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?,?,'L',?)", id, id, d);
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('t1','teacher'),('t2','teacher'),('far','teacher'),('stu','student'),('dir','director')");
  run("INSERT INTO doc_templates(id,name) VALUES ('tpl','a'),('tpl2','b')");
  run("INSERT INTO plan_subjects(id,department_id,name) VALUES ('ps','d1','x')");
  run("INSERT INTO grade_levels(id,department_id,code,name,sort_order) VALUES ('g','d1','M1','M1',1)");
  run("INSERT INTO plan_lessons(id,subject_id,grade_level_id,name) VALUES ('L','ps','g','l'),('L2','ps','g','l2')");
  run("INSERT INTO plan_topics(id,lesson_id,name) VALUES ('T','L','t')");
});
afterEach(() => vi.unstubAllGlobals());

describe("teaching_doc_save", () => {
  it("creates version 1 with the body, and a department teacher / the director may write while others may not", async () => {
    expect((await save("stu", base)).ok).toBe(false);
    expect((await save("far", base)).ok).toBe(false); // teacher of another department
    const r = await save("t1", base);
    expect(r).toMatchObject({ ok: true, data: { version: 1 } });
    expect(rows("SELECT body, version FROM teaching_docs")).toEqual([{ body: HI, version: 1 }]);
    expect((await save("dir", { ...base, p_version: 1 })).ok).toBe(true); // org-wide role, other department
  });

  it("a stale version is refused, the document is left as the first saver wrote it", async () => {
    await save("t1", base);
    expect(await save("t2", { ...base, p_body: "[]" })).toMatchObject({ ok: false, message: expect.stringContaining("แก้ไขโดยคนอื่น") });
    expect(rows("SELECT body FROM teaching_docs")).toEqual([{ body: HI }]);
    const again = await save("t2", { ...base, p_version: 1, p_body: "[]" });
    expect(again.data.version).toBe(2);
    expect(rows("SELECT body FROM teaching_docs")).toEqual([{ body: "[]" }]);
  });

  it("lesson and topic have their own documents; a topic must belong to the lesson", async () => {
    await save("t1", base);
    expect((await save("t1", { ...base, p_topic_id: "T" })).ok).toBe(true);
    expect(rows("SELECT count(*) n FROM teaching_docs")[0]!.n).toBe(2);
    expect((await save("t1", { ...base, p_lesson_id: "L2", p_topic_id: "T" })).message).toContain("ไม่อยู่ในบทนี้");
  });

  it("refuses a body that is not a JSON array, carries an un-uploaded picture, or is over 1 MB in UTF-8", async () => {
    expect((await save("t1", { ...base, p_body: "{}" })).message).toContain("ไม่ถูกต้อง");
    expect((await save("t1", { ...base, p_body: "nope" })).message).toContain("ไม่ถูกต้อง");
    expect((await save("t1", { ...base, p_body: '[{"type":"img","url":"data:image/png;base64,AAA","children":[{"text":""}]}]' })).message).toContain("รูป");
    const thai = JSON.stringify([{ type: "p", children: [{ text: "ก".repeat(340_000) }] }]); // ~1.02 MB in UTF-8, ~340k characters
    expect((await save("t1", { ...base, p_body: thai })).message).toContain("1 MB");
    expect(rows("SELECT count(*) n FROM teaching_docs")[0]!.n).toBe(0);
  });

  it("a teacher of the department hides and shows a document for students; a student or another department cannot", async () => {
    await save("t1", base);
    const id = rows("SELECT id FROM teaching_docs")[0]!.id;
    const vis = (as: string, v: boolean) => save(as, { p_doc_id: id, p_visible: v }, "teaching_doc_set_visible");
    expect((await vis("t2", false)).ok).toBe(true);
    expect(rows("SELECT student_visible v, version FROM teaching_docs")).toEqual([{ v: 0, version: 1 }]);
    expect((await vis("stu", true)).ok).toBe(false);
    expect((await vis("far", true)).ok).toBe(false);
    expect(rows("SELECT student_visible v FROM teaching_docs")).toEqual([{ v: 0 }]);
  });
});
