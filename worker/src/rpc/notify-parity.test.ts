// @vitest-environment node
// Runs only with NOTIFY_PARITY (scripts/notify-parity-pg.py: events on real rows under real Postgres, rolled back, and the notifications each queued) and SHADOW_DB.
// The same SQL runs on a copy of the sqlite data with the current triggers, each scenario inside a transaction that is rolled back.
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sqliteD1 } from "../api/testdb";

const { NOTIFY_PARITY, SHADOW_DB } = process.env;
type Sc = { name: string; stmts: string[]; ok: boolean; v: any };
const scenarios: Sc[] = NOTIFY_PARITY ? JSON.parse(readFileSync(NOTIFY_PARITY, "utf8")) : [];

describe.skipIf(!NOTIFY_PARITY || !SHADOW_DB)("notification triggers: Postgres vs the port, real rows", () => {
  const copy = join(mkdtempSync(join(tmpdir(), "notifyparity-")), "db.sqlite");
  if (SHADOW_DB) copyFileSync(SHADOW_DB, copy);
  const { raw } = sqliteD1(SHADOW_DB ? copy : undefined);
  if (SHADOW_DB) {
    for (const t of raw.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all() as { name: string }[]) raw.exec(`DROP TRIGGER ${t.name}`);
    raw.exec("DROP TABLE IF EXISTS _ctx");
    for (const f of ["triggers", "triggers-validate", "triggers-set", "triggers-after"]) raw.exec(readFileSync(new URL(`../../d1/${f}.sql`, import.meta.url), "utf8"));
  }
  const key = (r: { p: string; m: string; i: string | null }) => JSON.stringify([r.p, r.m, r.i]);
  it.each(scenarios.map((s) => [s.name, s] as const))("%s", (_n, s) => {
    const before = (raw.prepare("SELECT COALESCE(MAX(rowid), 0) m FROM line_notifications").get() as { m: number }).m;
    raw.exec("BEGIN");
    let ok = true, err = "";
    try {
      for (const q of s.stmts) raw.exec(q);
    } catch (e: any) { ok = false; err = String(e.message); }
    const got = ok ? (raw.prepare("SELECT profile_id p, message m, score_item_id i FROM line_notifications WHERE rowid > ?").all(before as never) as { p: string; m: string; i: string | null }[]) : [];
    raw.exec("ROLLBACK");
    // a refusal must be a refusal on both sides (the wording of constraint errors differs)
    expect(ok).toBe(s.ok);
    if (s.ok) expect(got.map(key).sort()).toEqual((s.v as { p: string; m: string; i: string | null }[]).map(key).sort());
  });
});
