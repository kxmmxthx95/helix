// @vitest-environment node
// Runs only with POS_PARITY (scripts/pos-parity-pg.py: a fixed cashier sequence per real student under real Postgres, rolled back) and SHADOW_DB.
// The same sequence runs on a COPY of the sqlite data (each student keeps their changes; students are independent), then results are compared step by step.
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { ApiEnv } from "../api/query";
import { sqliteD1 } from "../api/testdb";
import { handleRpc } from "./index";

const { POS_PARITY, SHADOW_DB } = process.env;
type Step = { i: number; step: string; ok: boolean; v: any };
const d: { admin: string; terminal: string | null; cards: { card_uid: string; student_id: string }[]; steps: Step[] } | undefined = POS_PARITY ? JSON.parse(readFileSync(POS_PARITY, "utf8")) : undefined;

/** ids and instants differ between the two systems; everything else (amounts, balances, flags, messages, order) must match */
function norm(v: any): any {
  if (Array.isArray(v)) return v.map(norm);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, k === "id" || k === "tx_id" || k.endsWith("_at") || k === "avatar_updated_at" ? "·" : norm(x)]));
  return v;
}
// Postgres ran the whole sequence in ONE transaction, where now() is the same instant for every row: the order of equal-time lists is not comparable
const unordered = (step: string, v: any) => (["recent", "topups"].includes(step) && Array.isArray(v) ? [...v].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)) : v);

describe.skipIf(!POS_PARITY || !SHADOW_DB)("POS sequence: Postgres vs the port, real students", () => {
  const copy = join(mkdtempSync(join(tmpdir(), "posparity-")), "db.sqlite");
  if (SHADOW_DB) copyFileSync(SHADOW_DB, copy);
  const { d1, raw } = sqliteD1(SHADOW_DB ? copy : undefined);
  const env = { DB: d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" } as ApiEnv;
  let n = 0;
  async function call(name: string, args: object) {
    vi.stubGlobal("fetch", async () => Response.json({ id: d!.admin }));
    try {
      return { ok: true, v: (await handleRpc(new Request("https://w/rpc", { method: "POST", headers: { authorization: `Bearer p${++n}` }, body: JSON.stringify(args) }), env, name)).data };
    } catch (e: any) {
      return { ok: false, v: e.message as string };
    }
  }
  afterAll(() => vi.unstubAllGlobals());
  it("is set up", () => {
    // the real cashier row may be missing from a stale copy; the profile must exist for recorded_by
    expect(raw.prepare("SELECT 1 x FROM profiles WHERE id = ?").get(d!.admin as never)).toBeTruthy();
  });

  it.each(d?.cards.map((c, i) => [`student ${i} ${c.student_id.slice(0, 8)}`, c, i] as const) ?? [])("%s", async (_n, c, i) => {
    // a student with two active cards would carry the first run's money into the second (Postgres rolled each back): compare the first only
    if (d!.cards.findIndex((x) => x.student_id === c.student_id) !== i) return;
    const T = d!.terminal;
    const tx = "00000000-0000-4000-8000-%s".replace("%s", String(i + 1).padStart(12, "0"));
    const got: Record<string, { ok: boolean; v: any }> = {};
    got.lookup = await call("pos_lookup", { p_card_uid: c.card_uid });
    got.sale_no_money = await call("pos_sale", { p_card_uid: c.card_uid, p_amount: 10, p_terminal_id: T });
    got.topup = await call("pos_topup_cash", { p_card_uid: c.card_uid, p_student_id: null, p_amount: 100, p_terminal_id: T, p_client_tx_id: tx });
    got.topup_replay = await call("pos_topup_cash", { p_card_uid: c.card_uid, p_student_id: null, p_amount: 100, p_terminal_id: T, p_client_tx_id: tx });
    got.topup_replay_other_amount = await call("pos_topup_cash", { p_card_uid: c.card_uid, p_student_id: null, p_amount: 120, p_terminal_id: T, p_client_tx_id: tx });
    got.sale = await call("pos_sale", { p_card_uid: c.card_uid, p_amount: 30.5, p_terminal_id: T });
    got.sale_bad_amount = await call("pos_sale", { p_card_uid: c.card_uid, p_amount: 10.005, p_terminal_id: T });
    got.sale_too_big = await call("pos_sale", { p_card_uid: c.card_uid, p_amount: 501, p_terminal_id: T });
    got.topup_small = await call("pos_topup_cash", { p_card_uid: c.card_uid, p_student_id: null, p_amount: 19, p_terminal_id: T });
    got.sale_over_balance = await call("pos_sale", { p_card_uid: c.card_uid, p_amount: 250, p_terminal_id: T });
    got.recent = await call("pos_student_recent", { p_student_id: c.student_id });
    got.topups = await call("pos_student_topups", { p_student_id: c.student_id });
    got.my_today = await call("pos_my_today", {});
    const txid = got.sale!.ok ? (got.sale!.v as any).tx_id : "none";
    got.void = await call("pos_void", { p_tx_id: txid, p_reason: " wrong item " });
    got.void_again = await call("pos_void", { p_tx_id: txid, p_reason: "again" });
    got.lookup_after = await call("pos_lookup", { p_card_uid: c.card_uid });

    const want = d!.steps.filter((s) => s.i === i);
    const diffs: string[] = [];
    for (const w of want) {
      const g = got[w.step]!;
      // my_today covers the whole cashier's day: only the first student's run is comparable with a clean slate
      if (w.step === "my_today") continue;
      if (g.ok !== w.ok || JSON.stringify(unordered(w.step, norm(g.v))) !== JSON.stringify(unordered(w.step, norm(w.v)))) diffs.push(`${w.step}: postgres=${JSON.stringify(norm(w.v))} port=${JSON.stringify(norm(g.v))}`);
    }
    expect(diffs).toEqual([]);
  });
});
