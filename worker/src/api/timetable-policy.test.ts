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

beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" };
  run("INSERT INTO departments(id,code,name) VALUES ('d1','A','A'), ('d2','B','B')");
  for (const [id, d] of [["boss1", "d1"], ["boss2", "d2"], ["teach", "d1"]]) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?, ?, 'L', ?)", id, id, d);
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('boss1','dept_director'), ('boss2','dept_director')");
  run("INSERT INTO timetable_versions(id,department_id,status,effective_from) VALUES ('v1','d1','active','0001-01-01')");
  vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => Response.json({ id: ((init.headers as Record<string, string>).authorization ?? "").slice(7) }));
});
afterEach(() => vi.unstubAllGlobals());

async function write(as: string, r: Partial<WriteRequest> & { table: string }) {
  const body = { filters: [], ors: [], ...r } as WriteRequest;
  try {
    await handleWrite(new Request("https://w/w", { method: "POST", headers: { authorization: `Bearer ${as}` }, body: JSON.stringify(body) }), env, { writable: new Set(["timetable_versions", "timetable_version_entries"]) } as never);
    return 200;
  } catch (e: any) {
    return e.status as number;
  }
}

describe("timetable tables: who may write", () => {
  it("a manager of the department creates a version; another department's manager and a teacher cannot", async () => {
    const draft = { op: "insert", table: "timetable_versions", values: { department_id: "d1", name: "ใหม่" } } as const;
    expect(await write("boss1", draft)).toBe(200);
    expect(await write("boss2", draft)).toBe(403);
    expect(await write("teach", draft)).toBe(403);
    expect(count("timetable_versions")).toBe(2);
  });

  it("the slot list of a version follows the version's department", async () => {
    run("INSERT INTO schedule_entries(id,teaching_assignment_id,day_of_week,period_no) VALUES ('e1','ta',1,1)");
    const add = { op: "insert", table: "timetable_version_entries", values: { version_id: "v1", entry_id: "e1" } } as const;
    expect(await write("boss2", add)).toBe(403);
    expect(await write("teach", add)).toBe(403);
    expect(await write("boss1", add)).toBe(200);
    expect(count("timetable_version_entries")).toBe(1);
  });
});
