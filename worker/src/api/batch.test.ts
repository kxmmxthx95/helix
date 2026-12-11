// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../index";
import type { ApiResponse, SelectRequest } from "./protocol";
import { schemaDb } from "./testdb";

let raw: ReturnType<typeof schemaDb>["raw"];
let env: Env;
let n = 0; // D1 calls
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
const sel = (table: string, extra: Partial<SelectRequest> = {}): SelectRequest => ({ table, columns: ["id"], filters: [], ors: [], order: [{ col: "id", asc: true }], ...extra });
async function batch(as: string | null, queries: unknown) {
  const res = await worker.fetch(new Request("https://w.test/qb", { method: "POST", headers: { ...(as ? { authorization: `Bearer ${as}` } : {}), "content-type": "application/json" }, body: JSON.stringify({ queries }) }), env);
  return { status: res.status, body: (await res.json()) as ApiResponse<ApiResponse<Record<string, unknown>[]>[]> };
}

async function single(as: string, q: SelectRequest) {
  const res = await worker.fetch(new Request("https://w.test/q", { method: "POST", headers: { authorization: `Bearer ${as}`, "content-type": "application/json" }, body: JSON.stringify(q) }), env);
  return (await res.json()) as ApiResponse<Record<string, unknown>[]>;
}

beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  n = 0;
  const real = t.d1 as unknown as { prepare: (s: string) => Record<string, (...a: unknown[]) => unknown>; batch: (l: unknown[]) => unknown };
  const wrap = (st: Record<string, (...a: unknown[]) => unknown>): unknown => ({ bind: (...a: unknown[]) => wrap(st.bind!(...a) as never), all: () => (n++, st.all!()), first: () => (n++, st.first!()), run: () => (n++, st.run!()), __st: st });
  env = { DB: { prepare: (s: string) => wrap(real.prepare(s)), batch: (l: { __st: never }[]) => (n++, real.batch(l.map((x) => x.__st))) }, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" } as unknown as Env;
  vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => Response.json({ id: ((init.headers as Record<string, string>).authorization ?? "").replace("Bearer ", "") }));
  run("INSERT INTO departments(id,code,name) VALUES ('d1','A','A'),('d2','B','B')");
  run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES ('a','A','L','d1'),('b','B','L','d1'),('far','F','L','d2')");
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('a','teacher'),('far','teacher')");
});
afterEach(() => vi.unstubAllGlobals());

describe("POST /qb", () => {
  it("answers every query in order and in one D1 call, exactly as the same query sent to /q would", async () => {
    const qs = [sel("departments"), sel("profiles"), sel("profiles", { filters: [{ col: "id", op: "eq", val: "b" }] }), sel("profiles", { head: true, count: true, columns: ["id"] })];
    for (const as of ["a", "far"]) {
      n = 0;
      const r = await batch(as, qs);
      expect(r.status).toBe(200);
      expect(n).toBe(1);
      expect(r.body.data).toEqual(await Promise.all(qs.map((q) => single(as, q))));
    }
  });
  it("each query keeps its own row-level security (a teacher sees only their department's profiles)", async () => {
    const [mineA, mineFar] = await Promise.all(["a", "far"].map((as) => batch(as, [sel("profiles")])));
    expect(mineA!.body.data![0]!.data!.map((p) => p.id)).toEqual(["a", "b"]);
    expect(mineFar!.body.data![0]!.data!.map((p) => p.id)).toEqual(["far"]);
  });
  it("needs a login", async () => {
    expect((await batch(null, [sel("departments")])).status).toBe(401);
    expect(n).toBe(0);
  });
  it("takes 1 to 8 queries", async () => {
    expect((await batch("a", [])).status).toBe(400);
    expect((await batch("a", "nope")).status).toBe(400);
    expect((await batch("a", Array.from({ length: 9 }, () => sel("departments")))).status).toBe(400);
    expect((await batch("a", Array.from({ length: 8 }, () => sel("departments")))).status).toBe(200);
  });
  it("a query that is unknown, not allowed or malformed fails the whole request before anything runs", async () => {
    n = 0;
    expect((await batch("a", [sel("departments"), sel("no_such_table")])).status).toBeGreaterThanOrEqual(400);
    expect((await batch("a", [sel("departments"), { table: "profiles" }])).status).toBe(400);
    expect(n).toBe(0);
  });
  it(".single() that finds the wrong number of rows fails only its own entry", async () => {
    const r = await batch("a", [sel("profiles", { single: "one" }), sel("departments")]);
    expect(r.status).toBe(200);
    expect(r.body.data![0]!.error?.code).toBe("PGRST116");
    expect(r.body.data![1]!.data!.map((d) => d.id)).toEqual(["d1", "d2"]);
  });
});
