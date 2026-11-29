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
const bal = () => one("SELECT COALESCE(SUM(amount), 0) b FROM card_transactions WHERE voided_at IS NULL").b / 100;

beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" };
  raw.exec(readFileSync(new URL("../../d1/triggers-after.sql", import.meta.url), "utf8"));
  raw.exec(readFileSync(new URL("../../d1/triggers-set.sql", import.meta.url), "utf8")); // frozen_by
  run("INSERT INTO departments(id,code,name) VALUES ('d','SEC','x'),('d2','PRI','y')");
  for (const [id, d] of [["boss", null], ["mom", "d"], ["other", "d"], ["kid", "d"], ["cash", "d"], ["fin", "d"]] as const) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?,?,'L',?)", id, id, d);
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('boss','super_admin'),('cash','cashier')");
  run("INSERT INTO students(id,student_code,first_name,last_name,department_id,profile_id) VALUES ('s1','1001','Ann','Lee','d','kid'),('s2','1002','Bo','Ray','d',NULL)");
  run("INSERT INTO guardianships(parent_id, student_id) VALUES ('mom','s1')");
  ins("student_cards", { id: "k1", student_id: "s1", card_uid: "RF-0001", status: "active", kind: "rfid" });
  ins("card_settings", { id: 1, pin_threshold: 10000 });
});
afterEach(() => vi.unstubAllGlobals());

describe("parent portal", () => {
  it("views are for the student, a guardian or school staff only", async () => {
    ins("card_transactions", { student_id: "s1", type: "topup_cash", amount: 5000, recorded_by: "cash" });
    expect((await rpc("card_portal_summary", "mom", { p_student_id: "s1" })).data).toEqual({ balance: 50, daily_limit: null, spent_today: 0, card_status: "active", card_frozen_by: null });
    expect((await rpc("card_portal_summary", "kid", { p_student_id: "s1" })).ok).toBe(true);
    expect(await rpc("card_portal_summary", "other", { p_student_id: "s1" })).toMatchObject({ ok: false, message: "ไม่มีสิทธิ์" });
    expect((await rpc("card_pin_status", "mom", { p_student_id: "s1" })).data).toEqual({ has_pin: false, pin_threshold: 100 });
    expect((await rpc("my_card_students", "mom")).data.map((r: any) => r.id)).toEqual(["s1"]);
    expect((await rpc("my_card_students", "kid")).data.map((r: any) => r.id)).toEqual(["s1"]);
    expect((await rpc("my_card_students", "other")).data).toEqual([]);
  });

  it("limit: guardian sets, validates, null clears", async () => {
    for (const bad of [0, -5, 100001, 10.005]) expect(await rpc("card_parent_set_limit", "mom", { p_student_id: "s1", p_limit: bad })).toMatchObject({ ok: false, message: "วงเงินต่อวันไม่ถูกต้อง" });
    expect(await rpc("card_parent_set_limit", "other", { p_student_id: "s1", p_limit: 50 })).toMatchObject({ ok: false, message: "ไม่มีสิทธิ์" });
    await rpc("card_parent_set_limit", "mom", { p_student_id: "s1", p_limit: 50.5 });
    expect(one("SELECT daily_limit l FROM student_wallets").l).toBe(5050);
    await rpc("card_parent_set_limit", "mom", { p_student_id: "s1", p_limit: null });
    expect(one("SELECT daily_limit l FROM student_wallets").l).toBeNull();
  });

  it("freeze: parent freezes; a parent cannot release a school freeze, the school can", async () => {
    await rpc("card_parent_set_frozen", "mom", { p_student_id: "s1", p_frozen: true });
    expect(one("SELECT status, frozen_by f FROM student_cards")).toEqual({ status: "frozen", f: "parent" });
    await rpc("card_parent_set_frozen", "mom", { p_student_id: "s1", p_frozen: false });
    expect(one("SELECT status FROM student_cards").status).toBe("active");
    run("UPDATE _ctx SET uid = 'boss'"); // the school freezes: frozen_by becomes 'school'
    run("UPDATE student_cards SET status = 'frozen'");
    run("UPDATE _ctx SET uid = NULL");
    expect(one("SELECT frozen_by f FROM student_cards").f).toBe("school");
    expect(await rpc("card_parent_set_frozen", "mom", { p_student_id: "s1", p_frozen: false })).toMatchObject({ ok: false, message: "บัตรนี้ถูกระงับโดยโรงเรียน — ติดต่อฝ่ายการเงินเพื่อปลดระงับ" });
    expect((await rpc("card_parent_set_frozen", "boss", { p_student_id: "s1", p_frozen: false })).ok).toBe(true);
    expect(await rpc("card_parent_set_frozen", "other", { p_student_id: "s1", p_frozen: true })).toMatchObject({ ok: false, message: "ไม่มีสิทธิ์" });
    expect(await rpc("card_parent_set_frozen", "boss", { p_student_id: "s2", p_frozen: true })).toMatchObject({ ok: false, message: "นักเรียนยังไม่มีบัตร" });
  });

  it("PIN: 4 digits, guardian or the student, hashed, replaced; the office can reset", async () => {
    expect(await rpc("card_set_pin", "mom", { p_student_id: "s1", p_pin: "12a4" })).toMatchObject({ ok: false, message: "PIN ต้องเป็นตัวเลข 4 หลัก" });
    expect(await rpc("card_set_pin", "other", { p_student_id: "s1", p_pin: "1234" })).toMatchObject({ ok: false, message: "ไม่มีสิทธิ์" });
    await rpc("card_set_pin", "mom", { p_student_id: "s1", p_pin: "1234" });
    expect(bcrypt.compareSync("1234", one("SELECT pin_hash h FROM student_pins").h)).toBe(true);
    await rpc("card_set_pin", "kid", { p_student_id: "s1", p_pin: "9999" });
    expect(bcrypt.compareSync("9999", one("SELECT pin_hash h FROM student_pins").h)).toBe(true);
    expect((await rpc("card_pin_status", "mom", { p_student_id: "s1" })).data.has_pin).toBe(true);
    expect(await rpc("card_reset_pin", "mom", { p_student_id: "s1" })).toMatchObject({ ok: false });
    await rpc("card_reset_pin", "boss", { p_student_id: "s1" });
    expect(rows("SELECT * FROM student_pins")).toEqual([]);
  });

  it("PIN threshold: whole baht 1-500, school-wide only; cashiers can read it", async () => {
    expect(await rpc("card_settings_set", "boss", { p_pin_threshold: 100.5 })).toMatchObject({ ok: false, message: "ยอดต้องเป็นจำนวนเต็ม 1–500 บาท" });
    expect(await rpc("card_settings_set", "cash", { p_pin_threshold: 100 })).toMatchObject({ ok: false, message: "ไม่มีสิทธิ์" });
    await rpc("card_settings_set", "boss", { p_pin_threshold: 200 });
    expect((await rpc("card_settings_get", "cash")).data).toEqual({ pin_threshold: 200 });
    expect(await rpc("card_settings_get", "mom")).toMatchObject({ ok: false });
  });
});

describe("issuing and binding cards (school staff)", () => {
  it("qr: replaces the old qr, rfid untouched; token format; only issuers", async () => {
    expect(await rpc("card_issue_qr", "mom", { p_student_id: "s2" })).toMatchObject({ ok: false, message: "ไม่มีสิทธิ์" });
    await rpc("card_issue_qr", "boss", { p_student_id: "s2" });
    await rpc("card_issue_qr", "boss", { p_student_id: "s2" });
    expect(rows("SELECT status, kind, substr(card_uid, 1, 3) p, length(card_uid) l FROM student_cards WHERE student_id='s2' ORDER BY rowid")).toEqual([{ status: "replaced", kind: "qr", p: "qr_", l: 19 }, { status: "active", kind: "qr", p: "qr_", l: 19 }]);
    expect((await rpc("card_my_qr", "boss", { p_student_id: "s2" })).data).toMatchObject({ status: "active", frozen_by: null });
    expect((await rpc("card_issue_qr_bulk", "boss", { p_student_ids: ["s1", "s2"] })).data).toBe(1); // s2 already has one
    expect(rows("SELECT count(*) n FROM student_cards WHERE kind='qr' AND status <> 'replaced'")[0]!.n).toBe(2);
  });

  it("bind: validates the card number, refuses another student's card, replaces the same kind, rebinds a replaced card", async () => {
    const bind = (as: string, student: string, uid: string, kind = "rfid") => rpc("card_bind", as, { p_student_id: student, p_card_uid: uid, p_kind: kind });
    expect(await bind("boss", "s2", "x", "wifi")).toMatchObject({ message: "ชนิดบัตรไม่ถูกต้อง" });
    for (const bad of ["", "qr_abc", "x".repeat(65)]) expect(await bind("boss", "s2", bad)).toMatchObject({ message: "เลขบัตรไม่ถูกต้อง" });
    expect(await bind("boss", "s2", "RF-0001")).toMatchObject({ message: "บัตรนี้ผูกกับ Ann Lee อยู่แล้ว" });
    expect((await bind("boss", "s2", " RF-0002 ")).ok).toBe(true);
    expect((await bind("boss", "s2", "RF-0003")).ok).toBe(true);
    expect(rows("SELECT card_uid u, status FROM student_cards WHERE student_id='s2' ORDER BY rowid")).toEqual([{ u: "RF-0002", status: "replaced" }, { u: "RF-0003", status: "active" }]);
    expect((await bind("boss", "s2", "RF-0002")).ok).toBe(true); // the old one comes back, RF-0003 is replaced
    expect(rows("SELECT card_uid u, status FROM student_cards WHERE student_id='s2' ORDER BY card_uid")).toEqual([{ u: "RF-0002", status: "active" }, { u: "RF-0003", status: "replaced" }]);
  });

  it("revoke / lock / rfid freeze / history from the audit trail", async () => {
    expect(await rpc("card_set_locked", "mom", { p_card_id: "k1", p_locked: true })).toMatchObject({ ok: false, message: "ไม่มีสิทธิ์" });
    await rpc("card_set_locked", "boss", { p_card_id: "k1", p_locked: true });
    expect(one("SELECT status, frozen_by f FROM student_cards").f).toBe("school");
    expect(await rpc("card_set_rfid_frozen", "mom", { p_student_id: "s1", p_frozen: false })).toMatchObject({ ok: false, message: "บัตรนี้ถูกระงับโดยโรงเรียน — ติดต่อฝ่ายการเงินเพื่อปลดระงับ" });
    await rpc("card_set_locked", "boss", { p_card_id: "k1", p_locked: false });
    await rpc("card_set_rfid_frozen", "mom", { p_student_id: "s1", p_frozen: true });
    expect(one("SELECT status, frozen_by f FROM student_cards")).toEqual({ status: "frozen", f: "parent" });
    expect(await rpc("card_set_rfid_frozen", "other", { p_student_id: "s1", p_frozen: false })).toMatchObject({ ok: false, message: "ไม่มีสิทธิ์" });
    await rpc("card_set_rfid_frozen", "mom", { p_student_id: "s1", p_frozen: false });
    expect((await rpc("card_rfid_status", "mom", { p_student_id: "s1" })).data).toEqual({ status: "active", frozen_by: null, last4: "0001" });
    await rpc("card_revoke", "boss", { p_card_id: "k1" });
    expect(await rpc("card_set_locked", "boss", { p_card_id: "k1", p_locked: true })).toMatchObject({ ok: false, message: "บัตรนี้ถูกยกเลิกแล้ว" });
    const h = (await rpc("card_history", "boss", { p_student_id: "s1" })).data as { action: string; actor: string | null; kind: string; last4: string }[];
    expect(h.map((x) => x.action)).toEqual(["revoke", "unlock", "lock"]); // newest first; the parent's own freeze/release (no staff role) is not audited, as in Postgres
    expect(h[0]).toMatchObject({ kind: "rfid", last4: "0001" });
    expect(await rpc("card_history", "mom", { p_student_id: "s1" })).toMatchObject({ ok: false });
  });
});

describe("finance office", () => {
  beforeEach(() => {
    ins("card_slip_requests", { id: "r1", student_id: "s1", amount: 15050, requested_by: "mom", status: "pending", transferred_at: "2026-11-20T03:30:00.000Z", slip_path: "p" });
  });
  it("approve: records a slip top-up for the amount asked (or a corrected one), once; guardians are told", async () => {
    expect(await rpc("card_slip_approve", "cash", { p_request_id: "r1" })).toMatchObject({ ok: false, message: "ไม่มีสิทธิ์" });
    expect(await rpc("card_slip_approve", "boss", { p_request_id: "r1", p_amount: 10 })).toMatchObject({ message: "จำนวนเงินต้องอยู่ระหว่าง 20 – 5000 บาท" });
    const a = await rpc("card_slip_approve", "boss", { p_request_id: "r1" });
    expect(a.data).toMatchObject({ ok: true, balance: 150.5 });
    expect(one("SELECT type, amount, note, card_id FROM card_transactions")).toEqual({ type: "topup_slip", amount: 15050, note: "สลิปโอน 20/11/2026 10:30", card_id: "k1" });
    expect(one("SELECT status, approved_amount a, tx_id t FROM card_slip_requests")).toEqual({ status: "approved", a: 15050, t: a.data.tx_id });
    expect(rows("SELECT profile_id p, message m FROM line_notifications")).toEqual([{ p: "mom", m: "เติมเงินบัตรของ Ann จำนวน 150.50 บาท ยอดคงเหลือ 150.50 บาท" }]);
    expect(await rpc("card_slip_approve", "boss", { p_request_id: "r1" })).toMatchObject({ message: "คำขอนี้ถูกดำเนินการไปแล้ว" });
    expect(await rpc("card_slip_approve", "boss", { p_request_id: "nope" })).toMatchObject({ message: "ไม่พบคำขอ" });
  });
  it("reject needs a reason and tells the requester", async () => {
    expect(await rpc("card_slip_reject", "boss", { p_request_id: "r1", p_reason: " " })).toMatchObject({ message: "ต้องระบุเหตุผลที่ไม่อนุมัติ" });
    await rpc("card_slip_reject", "boss", { p_request_id: "r1", p_reason: " blurry " });
    expect(one("SELECT status, reject_reason r FROM card_slip_requests")).toEqual({ status: "rejected", r: "blurry" });
    expect(rows("SELECT profile_id p, message m FROM line_notifications")).toEqual([{ p: "mom", m: "สลิปเติมเงินบัตรของ Ann จำนวน 150.50 บาท ไม่ผ่านการตรวจสอบ: blurry" }]);
    expect(await rpc("card_slip_reject", "boss", { p_request_id: "r1", p_reason: "x" })).toMatchObject({ message: "คำขอนี้ถูกดำเนินการไปแล้ว" });
  });
  it("void a top-up: marks the slip request voided, balance follows; sales cannot be voided here", async () => {
    const a = await rpc("card_slip_approve", "boss", { p_request_id: "r1" });
    ins("card_transactions", { id: "sale1", student_id: "s1", type: "sale", amount: -1000, recorded_by: "cash" });
    expect(await rpc("card_void_topup", "boss", { p_tx_id: "sale1", p_reason: "x" })).toMatchObject({ message: "ยกเลิกได้เฉพาะรายการเติมเงิน" });
    expect((await rpc("card_void_topup", "boss", { p_tx_id: a.data.tx_id, p_reason: " bank reversed " })).data).toEqual({ ok: true, balance: -10 }); // unlike a cashier's void, spent money does not block it
    expect(one("SELECT status FROM card_slip_requests").status).toBe("voided");
    expect(await rpc("card_void_topup", "boss", { p_tx_id: a.data.tx_id, p_reason: "again" })).toMatchObject({ message: "รายการนี้ถูกยกเลิกแล้ว" });
    expect(bal()).toBe(-10);
  });
  it("reports: date range rules", async () => {
    expect(await rpc("card_report", "boss", { p_from: "2026-12-02", p_to: "2026-12-01" })).toMatchObject({ message: "ช่วงวันที่ไม่ถูกต้อง" });
    expect(await rpc("card_report", "boss", { p_from: "2025-01-01", p_to: "2026-12-31" })).toMatchObject({ message: "ช่วงวันที่ไม่ถูกต้อง" });
    expect(await rpc("card_report", "cash", { p_from: "2026-12-01", p_to: "2026-12-02" })).toMatchObject({ message: "ไม่มีสิทธิ์" });
    expect((await rpc("card_report", "boss", { p_from: "2026-12-01", p_to: "2026-12-02" })).data.totals).toEqual({ sales_count: 0, sales_total: 0, cash_topup_total: 0, slip_topup_total: 0, refund_total: 0 });
  });
});
