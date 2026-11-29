// @vitest-environment node
// Runs only with SEATING_PARITY (scripts/seating-parity-pg.py or read-rpc-parity-pg.py: results of read-only RPCs under real Postgres, per real user) and SHADOW_DB.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sqliteD1 } from "../api/testdb";
import type { ApiEnv } from "../api/query";
import { handleRpc } from "./index";

const { SEATING_PARITY, SHADOW_DB } = process.env;
type Call = { uid: string; rpc: string; args: Record<string, unknown>; result?: any; error?: string };
const calls: Call[] = SEATING_PARITY ? JSON.parse(readFileSync(SEATING_PARITY, "utf8")) : [];
const iso = (v: unknown) => (typeof v === "string" && /^\d{4}-\d\d-\d\dT/.test(v) ? new Date(v.replace(/([+-]\d\d)$/, "$1:00")).getTime() : v);
const canon = (rows: Record<string, unknown>[]) => rows.map((r) => Object.fromEntries(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, iso(v)])));

describe.skipIf(!SEATING_PARITY || !SHADOW_DB)("seating RPCs: Postgres vs the port (real data)", () => {
  afterEach(() => vi.unstubAllGlobals());
  const { d1 } = sqliteD1(SHADOW_DB);
  const env = { DB: d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" } as ApiEnv;
  it.each(calls.map((c, i) => [`${i} ${c.rpc} ${c.uid.slice(0, 8)} ${Object.values(c.args).join(",").slice(0, 20)}`, c] as const))("%s", async (_n, c) => {
    vi.stubGlobal("fetch", async () => Response.json({ id: c.uid }));
    let got: any;
    try {
      got = (await handleRpc(new Request("https://w/rpc", { method: "POST", headers: { authorization: `Bearer t-${c.uid}-${_n}` }, body: JSON.stringify(c.args) }), env, c.rpc)).data;
    } catch (e: any) { got = `error: ${e.message}`; }
    if (c.error !== undefined) return expect(got).toBe(`error: ${c.error.replace(/[\\"\s]+$/, "")}`);
    const key = (r: Record<string, unknown>) => JSON.stringify(Object.fromEntries(Object.entries(r).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, iso(v)])));
    const sort = (a: Record<string, unknown>[]) => [...a].sort((x, y) => (key(x) < key(y) ? -1 : 1));
    // lists whose order depends on the collation of the database (names) or on equal timestamps are compared as sets; shapes, values and counts are exact
    const deep = (v: any): any => (Array.isArray(v) ? v.map(deep).sort((a: any, b: any) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, deep(iso(x))])) : iso(v));
    if (!Array.isArray(got)) return expect(deep(got)).toEqual(deep(c.result));
    expect(canon(sort(got as Record<string, unknown>[]))).toEqual(canon(sort(c.result ?? [])));
  });
});
