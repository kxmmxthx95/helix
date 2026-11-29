// @vitest-environment node
// Runs only when WRITE_PARITY (scripts/write-parity-pg.py: what each real role may UPDATE/DELETE under real Postgres RLS) and SHADOW_DB are set.
// Every API write is rolled back, so the sqlite copy stays untouched. Real data: not in CI.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import worker, { type Env } from "../index";
import { sqliteD1 } from "./testdb";

const { WRITE_PARITY, SHADOW_DB } = process.env;
type R = { role: string; uid: string; table: string; op: "u" | "d"; key: string; pg: string };
const data: { keycols: Record<string, string>; setcols: Record<string, string | null>; rows: R[] } | undefined = WRITE_PARITY ? JSON.parse(readFileSync(WRITE_PARITY, "utf8")) : undefined;

const groups = new Map<string, R[]>();
for (const r of data?.rows ?? []) groups.set(`${r.role} ${r.uid.slice(0, 8)} → ${r.table}`, [...(groups.get(`${r.role} ${r.uid.slice(0, 8)} → ${r.table}`) ?? []), r]);

describe.skipIf(!WRITE_PARITY || !SHADOW_DB)("write policy parity with Postgres (real data, rolled back)", () => {
  afterEach(() => vi.unstubAllGlobals());
  let ctx: { raw: ReturnType<typeof sqliteD1>["raw"]; env: Env } | undefined;
  function setup() {
    if (ctx) return ctx;
    const { d1, raw } = sqliteD1(SHADOW_DB, { rollback: true });
    for (const t of raw.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all() as { name: string }[]) raw.exec(`DROP TRIGGER ${t.name}`);
    raw.exec("DROP TABLE IF EXISTS _ctx");
    for (const f of ["triggers", "triggers-validate", "triggers-set", "triggers-after"]) raw.exec(readFileSync(new URL(`../../d1/${f}.sql`, import.meta.url), "utf8"));
    return (ctx = { raw, env: { DB: d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" } as unknown as Env });
  }

  it.each([...groups.entries()])("%s", async (_n, rows) => {
    vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => Response.json({ id: ((init.headers as Record<string, string>).authorization ?? "").replace("Bearer ", "") }));
    const { raw, env } = setup();
    const diffs: string[] = [];
    for (const r of rows) {
      const kc = data!.keycols[r.table]!;
      const sc = data!.setcols[r.table];
      // a first-pk-column key that matches several rows (composite keys): setting one value on all of them collides on the unique key, a harness artifact
      if (r.op === "u" && Number(r.pg) > 1) continue;
      // ...or matches several rows of which the caller may write only some: one literal cannot be "its own value" for each
      if (r.op === "u" && (raw.prepare(`SELECT COUNT(*) n FROM "${r.table}" WHERE CAST("${kc}" AS TEXT) = ?`).get(r.key as never) as { n: number }).n > 1) continue;
      let values: Record<string, unknown> = {};
      if (r.op === "u") {
        const cur = raw.prepare(`SELECT "${sc}" v FROM "${r.table}" WHERE CAST("${kc}" AS TEXT) = ?`).get(r.key as never) as { v: unknown } | undefined;
        values = { [sc!]: cur?.v ?? null };
      }
      const res = await worker.fetch(new Request("https://w.test/w", { method: "POST", headers: { authorization: `Bearer ${r.uid}`, "content-type": "application/json" },
        body: JSON.stringify({ table: r.table, op: r.op === "u" ? "update" : "delete", values: r.op === "u" ? values : undefined, filters: [{ col: kc, op: "eq", val: r.key }], ors: [], returning: [kc] }) }), env);
      const body = (await res.json()) as { data: unknown[] | null; error: { code: string; message: string } | null };
      const got = body.error ? `E:${body.error.code}` : String(body.data?.length ?? 0);
      const want = r.pg.startsWith("E:") ? "E" : r.pg;
      if ((got.startsWith("E") ? "E" : got) !== want) diffs.push(`${r.op} ${r.key.slice(0, 12)}: postgres=${r.pg} api=${got}${body.error ? " " + body.error.message : ""}`);
    }
    expect(diffs).toEqual([]);
  }, 120_000);
});
