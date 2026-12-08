// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiEnv } from "./query";
import type { WriteRequest } from "./protocol";
import { schemaDb } from "./testdb";
import { handleWrite } from "./write";

let raw: ReturnType<typeof schemaDb>["raw"];
let env: ApiEnv;
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
const count = (t: string) => (raw.prepare(`SELECT count(*) n FROM ${t}`).get() as { n: number }).n;
const TABLES = new Set(["doc_style", "doc_templates", "doc_template_slots"]);

beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" };
  run("INSERT INTO departments(id,code,name) VALUES ('d1','A','A')");
  for (const id of ["head", "teach", "dir"]) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?, ?, 'L', 'd1')", id, id);
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('teach','teacher'), ('dir','director')");
  run("INSERT INTO position_titles(id,code,name) VALUES ('pt','H','หัวหน้า')");
  run("INSERT INTO profile_roles(profile_id,role,position_title_id) VALUES ('head','dept_head','pt')");
  run("INSERT INTO doc_style(id) VALUES (1)");
  vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => Response.json({ id: ((init.headers as Record<string, string>).authorization ?? "").slice(7) }));
});
afterEach(() => vi.unstubAllGlobals());

async function write(as: string, r: Partial<WriteRequest> & { table: string }) {
  const body = { filters: [], ors: [], ...r } as WriteRequest;
  try {
    await handleWrite(new Request("https://w/w", { method: "POST", headers: { authorization: `Bearer ${as}` }, body: JSON.stringify(body) }), env, { writable: TABLES });
    return 200;
  } catch (e: any) {
    return e.status ?? e.message;
  }
}

describe("document templates through the write API", () => {
  const tpl = { op: "insert", table: "doc_templates", values: { id: "t1", name: "ปกบท" } } as const;
  it("a head and the director write templates; a teacher cannot", async () => {
    expect(await write("teach", tpl)).toBe(403);
    expect(await write("head", tpl)).toBe(200);
    expect(await write("dir", { ...tpl, values: { ...tpl.values, id: "t2", name: "อื่น" } })).toBe(200);
    expect(count("doc_templates")).toBe(2);
  });

  it("a template name is unique across the whole school", async () => {
    expect(await write("head", tpl)).toBe(200);
    expect(await write("head", { ...tpl, values: { id: "t2", name: "ปกบท" } })).not.toBe(200);
    expect(count("doc_templates")).toBe(1);
  });

  it("slots must stay inside the 12x16 page", async () => {
    await write("head", tpl);
    const slot = (v: object) => write("head", { op: "insert", table: "doc_template_slots", values: { template_id: "t1", kind: "content", col: 0, row: 0, w: 12, h: 16, ...v } });
    expect(await slot({})).toBe(200);
    expect(await slot({ col: 1 })).not.toBe(200); // 1 + 12 > 12: CHECK fails
    expect(await slot({ kind: "video" })).not.toBe(200);
    expect(count("doc_template_slots")).toBe(1);
  });

  it("stores numeric starter text on content slots only", async () => {
    await write("head", tpl);
    const values = { template_id: "t1", col: 0, row: 0, w: 12, h: 5, starter_text: "3x + 7 = 25" };
    expect(await write("head", { op: "insert", table: "doc_template_slots", values: { ...values, kind: "image" } })).not.toBe(200);
    expect(await write("head", { op: "insert", table: "doc_template_slots", values: { ...values, kind: "content", id: "slot" } })).toBe(200);
    expect(raw.prepare("SELECT starter_text FROM doc_template_slots WHERE id = 'slot'").get()).toEqual({ starter_text: values.starter_text });
  });

  it("only the director edits the school-wide style", async () => {
    const edit = { op: "update", table: "doc_style", values: { accent: "#ff0000" }, filters: [{ col: "id", op: "eq", val: 1 }] } as const;
    const accent = () => (raw.prepare("SELECT accent a FROM doc_style").get() as { a: string }).a;
    await write("head", edit); // RLS hides the row from the head: no error, nothing changes
    expect(accent()).toBe("#1d4ed8");
    expect(await write("dir", edit)).toBe(200);
    expect(accent()).toBe("#ff0000");
    expect(await write("dir", { ...edit, values: { accent: "red" } })).not.toBe(200);
  });
});
