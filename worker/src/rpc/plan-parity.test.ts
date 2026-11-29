// @vitest-environment node
// Runs only with PLAN_PARITY (scripts/plan-parity-pg.py) and SHADOW_DB: the same scenarios per real linked plan group on a copy of the sqlite data,
// each wrapped in a transaction that is rolled back, and the resulting slots of the group compared with what Postgres produced.
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { ApiEnv } from "../api/query";
import { sqliteD1 } from "../api/testdb";
import { handleRpc } from "./index";

const { PLAN_PARITY, SHADOW_DB } = process.env;
type Step = { g: number; name: string; ok: boolean; v: any };
const d: { groups: { g: string; t: string; ids: string[] }[]; steps: Step[] } | undefined = PLAN_PARITY ? JSON.parse(readFileSync(PLAN_PARITY, "utf8")) : undefined;

describe.skipIf(!PLAN_PARITY || !SHADOW_DB)("plan link: Postgres vs the port, real linked groups", () => {
  const copy = join(mkdtempSync(join(tmpdir(), "planparity-")), "db.sqlite");
  if (SHADOW_DB) copyFileSync(SHADOW_DB, copy);
  const { d1, raw } = sqliteD1(SHADOW_DB ? copy : undefined);
  // current triggers, not the stale ones inside the snapshot
  if (SHADOW_DB) {
    for (const t of raw.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all() as { name: string }[]) raw.exec(`DROP TRIGGER ${t.name}`);
    raw.exec("DROP TABLE IF EXISTS _ctx");
    for (const f of ["triggers", "triggers-validate", "triggers-set", "triggers-after"]) raw.exec(readFileSync(new URL(`../../d1/${f}.sql`, import.meta.url), "utf8"));
  }
  const env = { DB: d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" } as ApiEnv;
  let n = 0;
  const state = (ids: string[]) =>
    (raw.prepare(`SELECT sl.teaching_assignment_id ta, sl.slot_date date, sl.period_no period, sl.completed_at IS NOT NULL done, sl.id FROM teaching_plan_slots sl WHERE sl.teaching_assignment_id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(ids) as never) as any[])
      .map((s) => ({ ta: s.ta, date: s.date, period: s.period, done: !!s.done, topics: (raw.prepare("SELECT topic_id FROM teaching_plan_slot_topics WHERE slot_id = ? ORDER BY topic_id").all(s.id as never) as any[]).map((x) => x.topic_id) }))
      .sort((a, b) => (a.ta + a.date + a.period < b.ta + b.date + b.period ? -1 : 1));
  async function link(teacher: string, a0: string, others: string[]) {
    vi.stubGlobal("fetch", async () => Response.json({ id: teacher }));
    const res = await handleRpc(new Request("https://w/rpc", { method: "POST", headers: { authorization: `Bearer pl${++n}` }, body: JSON.stringify({ p_assignment: a0, p_mates: others }) }), env, "set_plan_link");
    return res.data;
  }
  afterAll(() => vi.unstubAllGlobals());

  it.each(d?.groups.map((g, i) => [`group ${i} (${g.ids.length} classes)`, g, i] as const) ?? [])("%s", async (_n, g, i) => {
    const want = (name: string) => d!.steps.find((s) => s.g === i && s.name === name)!;
    const ids = g.ids, a0 = ids[0]!, others = ids.slice(1);
    const q = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
    const run = async (name: string, act: () => Promise<unknown> | unknown) => {
      raw.exec("BEGIN");
      try {
        const res = await act();
        const w = want(name);
        expect({ step: name, ok: true, state: state(ids), res: ["A", "B", "D"].includes(name) ? res : null }).toEqual({ step: name, ok: w.ok, state: w.v.state, res: ["A", "B", "D"].includes(name) ? w.v.res : null });
      } finally {
        raw.exec("ROLLBACK");
      }
    };
    await run("initial", () => null);
    await run("A", () => link(g.t, a0, others));
    await run("B", async () => {
      q(`UPDATE teaching_assignments SET plan_group_id = NULL WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids));
      q(`DELETE FROM teaching_plan_slots WHERE teaching_assignment_id IN (SELECT value FROM json_each(?))`, JSON.stringify(others));
      return link(g.t, a0, others);
    });
    await run("D", async () => {
      const last = ids[ids.length - 1]!, rest = ids.slice(0, -1);
      q(`UPDATE teaching_assignments SET plan_group_id = NULL WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(ids));
      q(`DELETE FROM teaching_plan_slots WHERE teaching_assignment_id IN (SELECT value FROM json_each(?))`, JSON.stringify(rest));
      return link(g.t, last, rest);
    });
    await run("C1", () => {
      const t = raw.prepare(`SELECT st.slot_id, st.topic_id FROM teaching_plan_slot_topics st JOIN teaching_plan_slots sl ON sl.id = st.slot_id WHERE sl.teaching_assignment_id = ? AND sl.completed_at IS NULL ORDER BY sl.slot_date, sl.period_no, st.position, st.topic_id LIMIT 1`).get(a0 as never) as { slot_id: string; topic_id: string } | undefined;
      if (t) q("DELETE FROM teaching_plan_slot_topics WHERE slot_id = ? AND topic_id = ?", t.slot_id, t.topic_id); // a group with an empty plan has nothing to delete
    });
    await run("C2", () => q(`DELETE FROM teaching_plan_slots WHERE id = (SELECT id FROM teaching_plan_slots WHERE teaching_assignment_id = ? AND completed_at IS NULL ORDER BY slot_date, period_no LIMIT 1)`, a0));
  });
});
