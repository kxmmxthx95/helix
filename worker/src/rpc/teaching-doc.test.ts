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
const base = { p_lesson_id: "L", p_topic_id: null, p_version: 0, p_pages: [{ template_id: "tpl", blocks: { s1: '[{"type":"p","children":[{"text":"hi"}]}]', s2: "" } }] };

beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" };
  vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => Response.json({ id: JSON.parse(atob(((init.headers as Record<string, string>).authorization ?? "").slice(7).split(".")[1]!)).sub }));
  run("INSERT INTO departments(id,code,name) VALUES ('d1','A','A'),('d2','B','B')");
  for (const [id, d] of [["t1", "d1"], ["t2", "d1"], ["far", "d2"], ["stu", "d1"], ["dir", "d2"]]) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?,?,'L',?)", id, id, d);
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('t1','teacher'),('t2','teacher'),('far','teacher'),('stu','student'),('dir','director')");
  run("INSERT INTO learning_areas(id,code,name) VALUES ('la','X','x')");
  run("INSERT INTO doc_templates(id,learning_area_id,name) VALUES ('tpl','la','a'),('tpl2','la','b')");
  run("INSERT INTO plan_subjects(id,department_id,name) VALUES ('ps','d1','x')");
  run("INSERT INTO grade_levels(id,department_id,code,name,sort_order) VALUES ('g','d1','M1','M1',1)");
  run("INSERT INTO plan_lessons(id,subject_id,grade_level_id,name) VALUES ('L','ps','g','l'),('L2','ps','g','l2')");
  run("INSERT INTO plan_topics(id,lesson_id,name) VALUES ('T','L','t')");
});
afterEach(() => vi.unstubAllGlobals());

describe("teaching_doc_save", () => {
  it("creates version 1, drops empty blocks, and a department teacher / the director may write while others may not", async () => {
    expect((await save("stu", base)).ok).toBe(false);
    expect((await save("far", base)).ok).toBe(false); // teacher of another department
    const r = await save("t1", base);
    expect(r).toMatchObject({ ok: true, data: { version: 1 } });
    expect(rows("SELECT slot_id FROM teaching_doc_blocks")).toEqual([{ slot_id: "s1" }]);
    expect((await save("dir", { ...base, p_version: 1 })).ok).toBe(true); // org-wide role, other department
  });

  it("a stale version is refused, the document is left as the first saver wrote it", async () => {
    await save("t1", base);
    expect(await save("t2", { ...base, p_pages: [{ template_id: "tpl2", blocks: { s1: "other" } }] })).toMatchObject({ ok: false, message: expect.stringContaining("แก้ไขโดยคนอื่น") });
    expect(rows("SELECT template_id FROM teaching_doc_pages")).toEqual([{ template_id: "tpl" }]);
    const again = await save("t2", { ...base, p_version: 1, p_pages: [{ template_id: "tpl2", blocks: { s1: "other" } }, { template_id: "tpl", blocks: {} }] });
    expect(again.data.version).toBe(2);
    expect(rows("SELECT template_id t FROM teaching_doc_pages ORDER BY sort_order")).toEqual([{ t: "tpl2" }, { t: "tpl" }]);
    expect(rows("SELECT body FROM teaching_doc_blocks")).toEqual([{ body: "other" }]);
  });

  it("lesson and topic have their own documents; a topic must belong to the lesson; unknown templates are refused", async () => {
    await save("t1", base);
    expect((await save("t1", { ...base, p_topic_id: "T" })).ok).toBe(true);
    expect(rows("SELECT count(*) n FROM teaching_docs")[0]!.n).toBe(2);
    expect((await save("t1", { ...base, p_lesson_id: "L2", p_topic_id: "T" })).message).toContain("ไม่อยู่ในบทนี้");
    expect((await save("t1", { ...base, p_version: 1, p_pages: [{ template_id: "nope", blocks: {} }] })).message).toContain("เทมเพลต");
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
