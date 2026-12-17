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
async function submit(as: string, answers: unknown, p_test?: unknown) {
  try {
    const res = await handleRpc(new Request("https://w.test/rpc/guidance_submit", { method: "POST", headers: { authorization: `Bearer ${token(as)}` }, body: JSON.stringify({ p_answers: answers, ...(p_test === undefined ? {} : { p_test }) }) }), env, "guidance_submit");
    return { ok: true as const, data: res.data as any };
  } catch (e: any) {
    return { ok: false as const, message: e.message as string };
  }
}
/** every answer 1 except the given group index (0=R … 5=C) = 5 */
const only = (g: number, hi = 5) => Array.from({ length: 48 }, (_, k) => (k % 6 === g ? hi : 1));

beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" };
  vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => Response.json({ id: JSON.parse(atob(((init.headers as Record<string, string>).authorization ?? "").slice(7).split(".")[1]!)).sub }));
  run("INSERT INTO departments(id,code,name) VALUES ('d1','A','A')");
  for (const id of ["stu", "tea"]) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?,?,'L','d1')", id, id);
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('stu','student'),('tea','teacher')");
  run("INSERT INTO students(id,student_code,first_name,last_name,department_id,profile_id) VALUES ('S1','1','a','b','d1','stu')");
});
afterEach(() => vi.unstubAllGlobals());

describe("guidance_submit", () => {
  it("scores each group from its own 8 answers and keeps the raw answers", async () => {
    const r = await submit("stu", only(3)); // S high
    expect(r).toMatchObject({ ok: true, data: { code: "SRI", scores: { r: 8, i: 8, a: 8, s: 40, e: 8, c: 8 } } });
    expect(rows("SELECT student_id, score_s, code, answers FROM guidance_results")).toEqual([{ student_id: "S1", score_s: 40, code: "SRI", answers: JSON.stringify(only(3)) }]);
  });
  it("code is the top three groups, highest first", async () => {
    const a = Array.from({ length: 48 }, (_, k) => [1, 5, 1, 4, 1, 3][k % 6]!); // I=40, S=32, C=24
    expect((await submit("stu", a)).data.code).toBe("ISC");
  });
  it("repeat attempts add rows", async () => {
    await submit("stu", only(0));
    await submit("stu", only(1));
    expect(rows("SELECT code FROM guidance_results ORDER BY created_at, code").length).toBe(2);
  });
  it("stores which test it was (riasec by default) and refuses an unknown one", async () => {
    await submit("stu", only(0));
    await submit("stu", only(1), "riasec");
    expect(rows("SELECT test FROM guidance_results").map((r) => r.test)).toEqual(["riasec", "riasec"]);
    expect((await submit("stu", only(0), "mbti")).ok).toBe(false);
    expect((await submit("stu", only(0), 5)).ok).toBe(false);
    expect(rows("SELECT 1 FROM guidance_results").length).toBe(2);
  });
  it("rejects bad answers and non-students", async () => {
    expect((await submit("stu", only(0).slice(1))).ok).toBe(false); // 47
    expect((await submit("stu", [...only(0).slice(1), 6])).ok).toBe(false); // out of range
    expect((await submit("stu", [...only(0).slice(1), 2.5])).ok).toBe(false);
    expect((await submit("tea", only(0))).ok).toBe(false);
    expect(rows("SELECT 1 FROM guidance_results").length).toBe(0);
  });
});
