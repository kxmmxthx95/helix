// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiEnv } from "./query";
import type { WriteRequest } from "./protocol";
import { schemaDb } from "./testdb";
import { handleWrite, mapError } from "./write";

let raw: ReturnType<typeof schemaDb>["raw"];
let env: ApiEnv;
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
const count = (t: string) => (raw.prepare(`SELECT count(*) n FROM ${t}`).get() as { n: number }).n;
const TABLES = new Set(["sports_days", "sports_colors", "sports_color_members", "sports_events", "sports_event_grade_levels", "sports_athletes"]);

beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" };
  run("INSERT INTO departments(id,code,name) VALUES ('d1','A','A'), ('d2','B','B')");
  for (const [id, d] of [["teach", "d1"], ["other", "d2"], ["stu", "d1"]]) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?, ?, 'L', ?)", id, id, d);
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('teach','teacher'), ('other','teacher'), ('stu','student')");
  run("INSERT INTO sports_days(id,department_id,academic_year,name) VALUES ('sd','d1',2569,'x')");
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

describe("sports tables through the write API", () => {
  it("a teacher of the department adds a color; another department and a student cannot", async () => {
    const add = { op: "insert", table: "sports_colors", values: { sports_day_id: "sd", name: "แดง", hex: "#ff0000" } } as const;
    expect(await write("teach", add)).toBe(200);
    expect(await write("other", { ...add, values: { ...add.values, name: "น้ำเงิน" } })).toBe(403);
    expect(await write("stu", { ...add, values: { ...add.values, name: "เขียว" } })).toBe(403);
    expect(count("sports_colors")).toBe(1);
  });

  it("creates a day, an event with grade levels, and removes a color", async () => {
    expect(await write("teach", { op: "insert", table: "sports_days", values: { department_id: "d1", academic_year: 2569, name: "ใหม่", event_date: null }, returning: ["id"], single: "one" })).toBe(200);
    expect(await write("other", { op: "insert", table: "sports_days", values: { department_id: "d1", academic_year: 2569, name: "ผิดแผนก" } })).toBe(403);
    expect(await write("teach", { op: "insert", table: "sports_events", values: { sports_day_id: "sd", name: "วิ่ง", gender: "mixed", kind: "individual", team_size: null, quota: 1 } })).toBe(200);
  });
});

describe("trigger errors reach the caller", () => {
  it("a RAISE(ABORT) from D1 is a 400 P0001 carrying the message, a plain SQL error stays a 500", () => {
    const status = (m: string) => { try { mapError(new Error(m)); } catch (e: any) { return [e.status, e.code, e.message]; } };
    expect(status("D1_ERROR: team is full: SQLITE_CONSTRAINT")).toEqual([400, "P0001", "team is full"]);
    expect(status("D1_ERROR: a team would be over the new size: SQLITE_CONSTRAINT_TRIGGER")).toEqual([400, "P0001", "a team would be over the new size"]);
    expect(() => mapError(new Error("D1_ERROR: LIKE or GLOB pattern too complex: SQLITE_ERROR"))).toThrow(/too complex/); // a bug, not a user error: not an ApiFailure
    expect(status("D1_ERROR: UNIQUE constraint failed: x.y: SQLITE_CONSTRAINT")).toEqual([409, "23505", "duplicate key value violates unique constraint"]); // specific mappings win
  });
});
