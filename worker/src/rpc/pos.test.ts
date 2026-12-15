// @vitest-environment node
import bcrypt from "bcryptjs";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiEnv } from "../api/query";
import { schemaDb } from "../api/testdb";
import { handleRpc } from "./index";

let raw: ReturnType<typeof schemaDb>["raw"];
let env: ApiEnv;
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
const rows = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as Record<string, any>[];
const one = (sql: string, ...p: unknown[]) => rows(sql, ...p)[0]!;
function ins(table: string, v: Record<string, unknown>) {
  const cols = raw.prepare(`SELECT name, type, "notnull" nn, dflt_value d, pk FROM pragma_table_info('${table}')`).all() as { name: string; type: string; nn: number; d: unknown; pk: number }[];
  const row: Record<string, unknown> = { ...v };
  for (const c of cols) if (!(c.name in row) && c.nn && c.d === null && !c.pk) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 1 : "x";
  run(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, ...Object.values(row));
}
let n = 0;
async function rpc(name: string, sub: string, args: object = {}) {
  vi.stubGlobal("fetch", async () => Response.json({ id: sub }));
  try {
    const res = await handleRpc(new Request("https://w/rpc", { method: "POST", headers: { authorization: `Bearer t${++n}` }, body: JSON.stringify(args) }), env, name);
    return { ok: true as const, data: res.data as any };
  } catch (e: any) {
    return { ok: false as const, message: e.message as string };
  }
}
const balance = () => one("SELECT COALESCE(SUM(amount), 0) b FROM card_transactions WHERE voided_at IS NULL").b / 100; // baht
const topup = (baht: number, as = "cash1") => ins("card_transactions", { student_id: "s1", type: "topup_cash", amount: Math.round(baht * 100), recorded_by: as });
const sale = (as: string, amount: number, extra: object = {}) => rpc("pos_sale", as, { p_card_uid: " CARD1 ", p_amount: amount, ...extra });

beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" };
  raw.exec(readFileSync(new URL("../../d1/triggers-after.sql", import.meta.url), "utf8")); // notify_card_topup
  run("INSERT INTO departments(id,code,name) VALUES ('d','SEC','x')");
  for (const id of ["cash1", "cash2", "boss", "nobody", "parent"]) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?,?,'L','d')", id, id);
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('cash1','cashier'),('cash2','cashier'),('boss','super_admin')");
  run("INSERT INTO students(id,student_code,first_name,last_name,department_id) VALUES ('s1','1001','Ann','Lee','d')");
  ins("student_cards", { id: "k1", student_id: "s1", card_uid: "CARD1", status: "active", kind: "rfid" });
  ins("card_settings", { id: 1, pin_threshold: 10000 }); // 100 baht
  ins("pos_terminals", { id: "T", name: "t" });
});
afterEach(() => vi.unstubAllGlobals());

describe("pos_sale", () => {
  it("only cashiers / school-wide staff; amount must be whole satang within 1..500", async () => {
    topup(1000);
    expect(await sale("nobody", 10)).toMatchObject({ ok: false, message: "ไม่มีสิทธิ์ใช้งานบัตรเติมเงิน" });
    for (const bad of [0.5, 501, 10.005, -5]) expect(await sale("cash1", bad)).toMatchObject({ ok: false, message: "จำนวนเงินต้องอยู่ระหว่าง 1 – 500 บาท" });
    expect(await sale("cash1", 10, { p_terminal_id: "nope" })).toMatchObject({ ok: false, message: "เครื่องขายนี้ถูกปิดใช้งานหรือไม่มีอยู่" });
    expect(await rpc("pos_sale", "cash1", { p_card_uid: "X", p_amount: 5 })).toMatchObject({ ok: false, message: "ไม่พบบัตรนี้ในระบบ" });
    expect(balance()).toBe(1000);
  });

  it("sells: balance drops by exactly the amount, 2 decimals survive, the cashier is recorded", async () => {
    topup(100);
    expect((await sale("cash1", 12.5, { p_terminal_id: "T" })).data).toMatchObject({ ok: true, amount: 12.5, balance: 87.5 });
    expect(one("SELECT amount, type, recorded_by r, terminal_id t FROM card_transactions WHERE type='sale'")).toEqual({ amount: -1250, type: "sale", r: "cash1", t: "T" });
    expect(balance()).toBe(87.5);
  });

  it("refuses when money is short or the daily limit is passed; messages carry the numbers", async () => {
    topup(20);
    expect(await sale("cash1", 30)).toMatchObject({ ok: false, message: "ยอดคงเหลือไม่พอ (เหลือ 20.00 บาท)" });
    run("INSERT INTO student_wallets(student_id, daily_limit) VALUES ('s1', 1500) ON CONFLICT (student_id) DO UPDATE SET daily_limit = 1500");
    topup(500);
    expect((await sale("cash1", 10)).ok).toBe(true);
    expect(await sale("cash1", 6)).toMatchObject({ ok: false, message: "เกินวงเงินใช้จ่ายต่อวัน (15.00 บาท)" });
    expect((await sale("cash1", 5)).ok).toBe(true);
  });

  it("frozen / replaced cards", async () => {
    topup(100);
    run("UPDATE student_cards SET status = 'frozen', frozen_by = 'parent'");
    expect(await sale("cash1", 5)).toMatchObject({ message: "บัตรนี้ถูกระงับการใช้งาน" });
    run("UPDATE student_cards SET frozen_by = 'school'");
    expect(await sale("cash1", 5)).toMatchObject({ message: "บัตรถูกระงับโดยโรงเรียน — ติดต่อฝ่ายการเงิน" });
    run("UPDATE student_cards SET status = 'replaced'");
    expect(await sale("cash1", 5)).toMatchObject({ message: "บัตรนี้ถูกแทนที่ด้วยบัตรใหม่แล้ว" });
  });

  it("same client_tx_id is recorded once; reused with other data is refused", async () => {
    topup(100);
    const tx = "11111111-1111-4111-8111-111111111111";
    const a = await sale("cash1", 10, { p_client_tx_id: tx });
    const b = await sale("cash1", 10, { p_client_tx_id: tx });
    expect(b.data).toMatchObject({ ok: true, replayed: true, tx_id: a.data.tx_id, balance: 90 });
    expect(rows("SELECT count(*) n FROM card_transactions WHERE type='sale'")[0]!.n).toBe(1);
    expect(await sale("cash1", 11, { p_client_tx_id: tx })).toMatchObject({ ok: false, message: 'รายการนี้ถูกบันทึกไปแล้วด้วยข้อมูลที่ต่างกัน — ตรวจที่ "รายการวันนี้" ก่อนทำซ้ำ' });
    expect(await sale("cash2", 10, { p_client_tx_id: tx })).toMatchObject({ ok: false });
  });

  it("PIN: needed from the threshold up and only when the student set one; 5 wrong tries lock", async () => {
    topup(1000);
    expect((await sale("cash1", 150)).ok).toBe(true); // no PIN set yet
    run("INSERT INTO student_pins(student_id, pin_hash) VALUES ('s1', ?)", bcrypt.hashSync("1234", 4));
    expect((await sale("cash1", 99)).ok).toBe(true); // below the threshold
    expect((await sale("cash1", 100)).data).toEqual({ ok: false, status: "pin_required" });
    expect((await sale("cash1", 100, { p_pin: "0000" })).data).toEqual({ ok: false, status: "bad", attempts_left: 4 });
    expect((await sale("cash1", 100, { p_pin: "1234" })).data).toMatchObject({ ok: true });
    expect(one("SELECT failed_attempts f FROM student_pins").f).toBe(0);
    for (let i = 0; i < 4; i++) await sale("cash1", 100, { p_pin: "0000" });
    const locked = (await sale("cash1", 100, { p_pin: "0000" })).data;
    expect(locked).toMatchObject({ ok: false, status: "locked" });
    expect((await sale("cash1", 100, { p_pin: "1234" })).data).toMatchObject({ ok: false, status: "locked" });
    expect(balance()).toBe(1000 - 150 - 99 - 100);
  });

  it("concurrent sales cannot overspend: 3 x 40 on a balance of 100 -> exactly 2 succeed", async () => {
    topup(100);
    const r = await Promise.all([sale("cash1", 40), sale("cash1", 40), sale("cash1", 40)]);
    expect(r.filter((x) => x.ok).length).toBe(2);
    expect(balance()).toBe(20);
  });
});

describe("pos_sale_items", () => {
  beforeEach(() => {
    ins("pos_products", { id: "p1", code: "P-000001", name: "Milk", price: 12 });
    ins("pos_products", { id: "p2", code: "P-000002", name: "Bun", price: 8 });
    ins("pos_products", { id: "p3", code: "P-000003", name: "Old", price: 5, active: 0 });
    topup(500);
  });
  const items = (p_items: unknown, extra: object = {}) => rpc("pos_sale_items", "cash1", { p_card_uid: "CARD1", p_items: p_items, ...extra });
  it("requires fresh unit prices even when the total is unchanged", async () => {
    const basket = [{ product_id: "p1", qty: 1, price: 12 }, { product_id: "p2", qty: 1, price: 8 }];
    run("UPDATE pos_products SET price = 10 WHERE id IN ('p1', 'p2')");
    expect(await items(basket)).toMatchObject({ ok: false, message: expect.stringContaining("ราคาสินค้าเปลี่ยน") });
    expect(balance()).toBe(500);
    expect(rows("SELECT * FROM card_sale_items")).toEqual([]);
    expect(await items(basket.map((i) => ({ ...i, price: 10 })))).toMatchObject({ data: { ok: true, amount: 20, balance: 480 } });
  });
  it("prices the basket on the server, merges repeated products, records the lines in the same transaction", async () => {
    const r = await items([{ product_id: "p1", qty: 2 }, { product_id: "p2", qty: 1 }, { product_id: "p1", qty: 1 }]);
    expect(r.data).toMatchObject({ ok: true, amount: 44, balance: 456 });
    expect(rows("SELECT product_id p, qty, price, name FROM card_sale_items ORDER BY product_id")).toEqual([{ p: "p1", qty: 3, price: 12, name: "Milk" }, { p: "p2", qty: 1, price: 8, name: "Bun" }]);
  });
  it("rejects empty baskets, bad quantities and unknown / inactive products without selling", async () => {
    expect(await items([])).toMatchObject({ message: "ตะกร้าว่างเปล่า" });
    expect(await items([{ product_id: "p1", qty: 0 }])).toMatchObject({ message: "จำนวนสินค้าไม่ถูกต้อง" });
    expect(await items([{ product_id: "p1", qty: "100" }])).toMatchObject({ message: "จำนวนสินค้าไม่ถูกต้อง" });
    expect(await items([{ product_id: "p3", qty: 1 }])).toMatchObject({ message: "มีสินค้าที่ไม่พบหรือปิดขายแล้ว" });
    expect(await items([{ product_id: "p1", qty: 60 }, { product_id: "p1", qty: 50 }])).toMatchObject({ message: "จำนวนสินค้าไม่ถูกต้อง" });
    expect(rows("SELECT count(*) n FROM card_transactions WHERE type='sale'")[0]!.n).toBe(0);
    expect(rows("SELECT count(*) n FROM card_sale_items")[0]!.n).toBe(0);
  });
  it("a replayed request keeps one set of lines; a refused sale (PIN) writes no lines", async () => {
    const tx = "22222222-2222-4222-8222-222222222222";
    await items([{ product_id: "p1", qty: 1 }], { p_client_tx_id: tx });
    await items([{ product_id: "p1", qty: 1 }], { p_client_tx_id: tx });
    expect(rows("SELECT count(*) n FROM card_sale_items")[0]!.n).toBe(1);
    run("INSERT INTO student_pins(student_id, pin_hash) VALUES ('s1', ?)", bcrypt.hashSync("1234", 4));
    expect((await items([{ product_id: "p1", qty: 9 }])).data).toEqual({ ok: false, status: "pin_required" });
    expect(rows("SELECT count(*) n FROM card_sale_items")[0]!.n).toBe(1);
  });
});

describe("pos_topup_cash", () => {
  it("20..5000, by card or student, replay safe; the guardian is told with the new balance", async () => {
    run("INSERT INTO guardianships(parent_id, student_id) VALUES ('parent', 's1')");
    expect(await rpc("pos_topup_cash", "cash1", { p_card_uid: "CARD1", p_amount: 19, p_terminal_id: "T" })).toMatchObject({ message: "จำนวนเงินต้องอยู่ระหว่าง 20 – 5000 บาท" });
    expect(await rpc("pos_topup_cash", "cash1", { p_amount: 50, p_terminal_id: "T" })).toMatchObject({ message: "ต้องระบุบัตร" });
    const tx = "33333333-3333-4333-8333-333333333333";
    const a = await rpc("pos_topup_cash", "cash1", { p_card_uid: "CARD1", p_amount: 1234.5, p_terminal_id: "T", p_client_tx_id: tx });
    expect(a.data).toMatchObject({ ok: true, amount: 1234.5, balance: 1234.5 });
    expect((await rpc("pos_topup_cash", "cash1", { p_student_id: "s1", p_amount: 1234.5, p_terminal_id: "T", p_client_tx_id: tx })).data).toMatchObject({ replayed: true, tx_id: a.data.tx_id });
    expect(await rpc("pos_topup_cash", "cash1", { p_student_id: "s1", p_amount: 20, p_terminal_id: "T", p_client_tx_id: tx })).toMatchObject({ ok: false });
    await rpc("pos_topup_cash", "cash1", { p_student_id: "s1", p_amount: 100, p_terminal_id: "T" });
    expect(rows("SELECT profile_id p, message m FROM line_notifications ORDER BY rowid")).toEqual([
      { p: "parent", m: "เติมเงินบัตรของ Ann จำนวน 1,234.50 บาท ยอดคงเหลือ 1,234.50 บาท" },
      { p: "parent", m: "เติมเงินบัตรของ Ann จำนวน 100.00 บาท ยอดคงเหลือ 1,334.50 บาท" },
    ]);
  });
});

describe("pos_void", () => {
  it("own entry today only (school-wide may void any), reason needed, once, not if the money is gone", async () => {
    topup(100, "cash1");
    const s = (await sale("cash1", 30)).data.tx_id as string;
    const t = one("SELECT id FROM card_transactions WHERE type='topup_cash'").id;
    expect(await rpc("pos_void", "cash1", { p_tx_id: s, p_reason: " " })).toMatchObject({ message: "ต้องระบุเหตุผลที่ยกเลิก" });
    expect(await rpc("pos_void", "cash2", { p_tx_id: s, p_reason: "x" })).toMatchObject({ message: "ยกเลิกได้เฉพาะรายการขาย/เติมเงินสดของตนเองในวันนี้" });
    expect(await rpc("pos_void", "cash1", { p_tx_id: "none", p_reason: "x" })).toMatchObject({ message: "ไม่พบรายการ" });
    expect((await rpc("pos_void", "cash1", { p_tx_id: s, p_reason: " wrong item " })).data).toEqual({ ok: true, balance: 100 });
    expect(one("SELECT void_reason r, voided_by b FROM card_transactions WHERE id=?", s)).toEqual({ r: "wrong item", b: "cash1" });
    expect(await rpc("pos_void", "cash1", { p_tx_id: s, p_reason: "again" })).toMatchObject({ message: "รายการนี้ถูกยกเลิกแล้ว" });
    await sale("cash1", 80); // spends most of the top-up
    expect(await rpc("pos_void", "cash1", { p_tx_id: t, p_reason: "oops" })).toMatchObject({ message: "ยกเลิกไม่ได้ เพราะยอดคงเหลือไม่พอ (เงินที่เติมถูกใช้ไปแล้ว)" });
    run("UPDATE card_transactions SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-2 days') WHERE id = ?", t);
    expect((await rpc("pos_void", "boss", { p_tx_id: t, p_reason: "audit" })).ok).toBe(false); // boss may void old entries, but the money is spent
    expect(await rpc("pos_void", "cash1", { p_tx_id: t, p_reason: "x" })).toMatchObject({ message: "ยกเลิกได้เฉพาะรายการขาย/เติมเงินสดของตนเองในวันนี้" });
  });
});

describe("lookups", () => {
  it("lookup / by code / recent / topups / my today", async () => {
    topup(200, "cash1");
    run("UPDATE card_transactions SET created_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 minute')"); // distinct instants: the list is newest first
    await sale("cash1", 25);
    const l = (await rpc("pos_lookup", "cash1", { p_card_uid: "CARD1" })).data;
    expect(l).toMatchObject({ student_id: "s1", student_code: "1001", name: "AnnLee".replace("AnnLee", "Ann Lee"), balance: 175, daily_limit: null, spent_today: 25, card_status: "active", department: "x" });
    expect((await rpc("pos_student_by_code", "cash1", { p_code: " 1001 " })).data).toBe("s1");
    expect(await rpc("pos_student_by_code", "cash1", { p_code: "nope" })).toMatchObject({ message: "ไม่พบรหัสนักเรียนนี้" });
    expect((await rpc("pos_student_recent", "cash1", { p_student_id: "s1" })).data.map((r: any) => [r.type, r.amount])).toEqual([["sale", -25], ["topup_cash", 200]]);
    expect((await rpc("pos_student_topups", "cash1", { p_student_id: "s1" })).data.map((r: any) => r.type)).toEqual(["topup_cash"]);
    const t = (await rpc("pos_my_today", "cash1")).data;
    expect(t).toMatchObject({ sales_count: 1, sales_total: 25, topup_total: 200 });
    expect(t.transactions.map((r: any) => r.student_name)).toEqual(["Ann Lee", "Ann Lee"]);
    expect((await rpc("pos_my_today", "cash2")).data).toMatchObject({ sales_count: 0, sales_total: 0, topup_total: 0, transactions: [] });
    expect(await rpc("pos_lookup", "nobody", { p_card_uid: "CARD1" })).toMatchObject({ ok: false });
  });
});

describe("pos_boot", () => {
  it("gives a cashier only their own terminal and the products on sale, active as booleans, sorted by category then name", async () => {
    ins("pos_terminals", { id: "T2", name: "t2", profile_id: "cash1" });
    ins("pos_products", { id: "p1", code: "P-000001", name: "B milk", price: 12, category: "drink" });
    ins("pos_products", { id: "p2", code: "P-000002", name: "A milk", price: 12, category: "drink" });
    ins("pos_products", { id: "p3", code: "P-000003", name: "Z pen", price: 5, category: null });
    ins("pos_products", { id: "p4", code: "P-000004", name: "off sale", price: 5, active: 0 });
    const r = await rpc("pos_boot", "cash1");
    expect(r.ok && r.data.terminals.map((t: any) => [t.id, t.active])).toEqual([["T2", true]]); // T (no cashier) is not theirs
    expect(r.ok && r.data.products.map((p: any) => [p.id, p.active])).toEqual([["p2", true], ["p1", true], ["p3", true]]); // no category last, off sale left out
  });

  it("an account that may not use the POS gets the same error as the other pos_* calls", async () => {
    const r = await rpc("pos_boot", "nobody");
    expect(!r.ok && r.message).toBe("ไม่มีสิทธิ์ใช้งานบัตรเติมเงิน");
  });
});
