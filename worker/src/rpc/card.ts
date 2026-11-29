import bcrypt from "bcryptjs";
import type { Sql } from "../api/compile";
import { NOW, Raw, fail } from "./common";
import type { Ctx, Rpc } from "./index";

/**
 * Prepaid-card RPCs of the parent portal, the finance office and the reports (the cashier side is pos.ts). MONEY: baht in/out of the API,
 * integer satang in D1; checks that guard a balance sit inside the statement that moves the money.
 */
const BKK_DAY_START = `strftime('%Y-%m-%dT%H:%M:%fZ', datetime(date('now', '+7 hours'), '-7 hours'))`;
const sat = (baht: number) => Math.round(baht * 100);
const baht = (satang: number) => satang / 100;
const NO_RIGHT = "ไม่มีสิทธิ์";
const sid = (c: Ctx) => String(c.args.p_student_id ?? "");
const str = (v: unknown) => (typeof v === "string" ? v : null);
/** to_char(x, 'FM999,990.00') of satang */
function fmt(satang: number): string {
  const whole = Math.floor(satang / 100), cents = satang % 100;
  return `${whole.toLocaleString("en-US")}.${String(cents).padStart(2, "0")}`;
}

async function yes(c: Ctx, name: string, ...args: unknown[]) {
  const h = c.helper(name, ...args);
  return !!(await c.one<{ v: number }>(`SELECT ${h.sql} AS v`, ...h.params))?.v;
}
const orgWide = (c: Ctx) => yes(c, "is_org_wide");
const mustOrg = async (c: Ctx) => { if (!(await orgWide(c))) fail(NO_RIGHT); };
const wallet = (student: string): Sql => ({ sql: `INSERT OR IGNORE INTO student_wallets (student_id) VALUES (?)`, params: [student] });
const balance = async (c: Ctx, student: string) => baht((await c.one<{ s: number }>(`SELECT COALESCE(SUM(amount), 0) AS s FROM card_transactions WHERE student_id = ? AND voided_at IS NULL`, student))!.s);
const spentToday = async (c: Ctx, student: string) => baht((await c.one<{ s: number }>(`SELECT COALESCE(-SUM(amount), 0) AS s FROM card_transactions WHERE student_id = ? AND type = 'sale' AND voided_at IS NULL AND created_at >= ${BKK_DAY_START}`, student))!.s);
const liveCard = (c: Ctx, student: string) =>
  c.one<{ id: string; status: string; frozen_by: string | null }>(`SELECT id, status, frozen_by FROM student_cards WHERE student_id = ? AND status <> 'replaced' ORDER BY (status = 'active') DESC, COALESCE(frozen_by = 'parent', 0) DESC, created_at DESC LIMIT 1`, student);
const newToken = () => "qr_" + crypto.randomUUID().replace(/-/g, "").slice(0, 16);
const touch = `updated_at = ${NOW}`;

/** the Bangkok-day range [from, to] as UTC instants (t1 exclusive) */
function range(c: Ctx): { t0: string; t1: string } {
  const f = str(c.args.p_from), t = str(c.args.p_to);
  const ok = f && t && /^\d{4}-\d\d-\d\d$/.test(f) && /^\d{4}-\d\d-\d\d$/.test(t) && t >= f && (Date.parse(t) - Date.parse(f)) / 86_400_000 <= 366;
  if (!ok) fail("ช่วงวันที่ไม่ถูกต้อง");
  const t0 = new Date(`${f}T00:00:00+07:00`).toISOString();
  const t1 = new Date(new Date(`${t}T00:00:00+07:00`).getTime() + 86_400_000).toISOString();
  return { t0, t1 };
}

export const card: Record<string, Rpc> = {
  /** The students the caller is, or is a guardian of. */
  async my_card_students(c) {
    return c.all(`SELECT s.id, s.student_code, s.prefix, s.first_name, s.last_name, s.avatar_path, s.updated_at, s.department_id, s.grade_level_id, s.profile_id FROM students s
                  WHERE s.profile_id = ?1 OR s.id IN (SELECT g.student_id FROM guardianships g WHERE g.parent_id = ?1) ORDER BY s.student_code`, c.who.uid);
  },

  async card_live_cards(c) {
    const h = c.helper("_can_issue_qr", new Raw("c.student_id"));
    return c.all(`SELECT c.id, c.student_id, c.kind, c.status, c.frozen_by, substr(c.card_uid, -4) AS last4, c.created_at FROM student_cards c WHERE c.status <> 'replaced' AND ${h.sql}`, ...h.params);
  },
  async card_live_status(c) {
    const h = c.helper("_can_issue_qr", new Raw("c.student_id"));
    return c.all(`SELECT c.student_id, c.status FROM student_cards c WHERE c.kind = 'qr' AND c.status <> 'replaced' AND ${h.sql}`, ...h.params);
  },

  async card_my_qr(c) {
    if (!(await yes(c, "_can_view_student", sid(c)))) fail(NO_RIGHT);
    const r = await c.one<{ card_uid: string; status: string; frozen_by: string | null }>(`SELECT card_uid, status, frozen_by FROM student_cards WHERE student_id = ? AND kind = 'qr' AND status <> 'replaced'`, sid(c));
    return r ? { token: r.card_uid, status: r.status, frozen_by: r.frozen_by } : null;
  },

  async card_rfid_status(c) {
    if (!(await yes(c, "_can_view_student", sid(c)))) fail(NO_RIGHT);
    const r = await c.one<{ card_uid: string; status: string; frozen_by: string | null }>(`SELECT card_uid, status, frozen_by FROM student_cards WHERE student_id = ? AND kind = 'rfid' AND status <> 'replaced'`, sid(c));
    return r ? { status: r.status, frozen_by: r.frozen_by, last4: r.card_uid.slice(-4) } : null;
  },

  async card_pin_status(c) {
    if (!(await yes(c, "_can_view_student", sid(c)))) fail(NO_RIGHT);
    const thr = (await c.one<{ t: number }>(`SELECT pin_threshold AS t FROM card_settings`))?.t;
    return { has_pin: !!(await c.one(`SELECT 1 AS v FROM student_pins WHERE student_id = ?`, sid(c))), pin_threshold: thr === undefined ? null : baht(thr) };
  },

  async card_portal_summary(c) {
    if (!(await yes(c, "_can_view_student", sid(c)))) fail(NO_RIGHT);
    const lim = (await c.one<{ l: number | null }>(`SELECT daily_limit AS l FROM student_wallets WHERE student_id = ?`, sid(c)))?.l ?? null;
    const live = await liveCard(c, sid(c));
    return { balance: await balance(c, sid(c)), daily_limit: lim === null ? null : baht(lim), spent_today: await spentToday(c, sid(c)), card_status: live?.status ?? null, card_frozen_by: live?.frozen_by ?? null };
  },

  /** Parent (or school) freezes / unfreezes the live card; a card the school froze only the school can release. */
  async card_parent_set_frozen(c) {
    const s = sid(c);
    const org = await orgWide(c);
    if (!((await yes(c, "_is_guardian", s)) || org)) fail(NO_RIGHT);
    if (!(await c.one(`SELECT 1 AS v FROM student_cards WHERE student_id = ? AND status <> 'replaced'`, s))) fail("นักเรียนยังไม่มีบัตร");
    if (c.args.p_frozen) {
      await c.write([wallet(s), { sql: `UPDATE student_cards SET status = 'frozen', ${touch} WHERE student_id = ? AND status = 'active'`, params: [s] }]);
    } else if (org) {
      await c.write([wallet(s), { sql: `UPDATE student_cards SET status = 'active', ${touch} WHERE student_id = ? AND status = 'frozen'`, params: [s] }]);
    } else {
      const parentFrozen = await c.one(`SELECT 1 AS v FROM student_cards WHERE student_id = ? AND status = 'frozen' AND frozen_by = 'parent'`, s);
      if (!parentFrozen && (await c.one(`SELECT 1 AS v FROM student_cards WHERE student_id = ? AND status = 'frozen'`, s))) fail("บัตรนี้ถูกระงับโดยโรงเรียน — ติดต่อฝ่ายการเงินเพื่อปลดระงับ");
      await c.write([wallet(s), { sql: `UPDATE student_cards SET status = 'active', ${touch} WHERE student_id = ? AND status = 'frozen' AND frozen_by = 'parent'`, params: [s] }]);
    }
    return null;
  },

  async card_parent_set_limit(c) {
    const s = sid(c);
    if (!((await yes(c, "_is_guardian", s)) || (await orgWide(c)))) fail(NO_RIGHT);
    const l = c.args.p_limit;
    if (l !== null && l !== undefined && (typeof l !== "number" || l <= 0 || l > 100000 || Math.abs(l * 100 - Math.round(l * 100)) > 1e-6)) fail("วงเงินต่อวันไม่ถูกต้อง");
    await c.write([{ sql: `INSERT INTO student_wallets (student_id, daily_limit) VALUES (?, ?) ON CONFLICT (student_id) DO UPDATE SET daily_limit = excluded.daily_limit, ${touch}`, params: [s, typeof l === "number" ? sat(l) : null] }]);
    return null;
  },

  /** The student (or a guardian) sets a 4-digit PIN; it is asked for at sales at or above the threshold. */
  async card_set_pin(c) {
    const s = sid(c);
    if (!((await yes(c, "_is_guardian", s)) || (await c.one(`SELECT 1 AS v FROM students WHERE id = ? AND profile_id = ?`, s, c.who.uid)))) fail(NO_RIGHT);
    const pin = c.args.p_pin;
    if (typeof pin !== "string" || !/^[0-9]{4}$/.test(pin)) fail("PIN ต้องเป็นตัวเลข 4 หลัก");
    const hash = await bcrypt.hash(pin as string, 6);
    await c.write([{ sql: `INSERT INTO student_pins (student_id, pin_hash) VALUES (?, ?) ON CONFLICT (student_id) DO UPDATE SET pin_hash = excluded.pin_hash, failed_attempts = 0, locked_until = NULL, updated_at = ${NOW}`, params: [s, hash] }]);
    return null;
  },
  async card_reset_pin(c) {
    await mustOrg(c);
    await c.write([{ sql: `DELETE FROM student_pins WHERE student_id = ?`, params: [sid(c)] }]);
    return null;
  },

  async card_settings_get(c) {
    const h = c.helper("can_pos");
    if (!(await c.one<{ v: number }>(`SELECT ${h.sql} AS v`, ...h.params))?.v) fail(NO_RIGHT);
    const r = await c.one<{ t: number }>(`SELECT pin_threshold AS t FROM card_settings`);
    return r ? { pin_threshold: baht(r.t) } : null;
  },
  async card_settings_set(c) {
    await mustOrg(c);
    const v = c.args.p_pin_threshold;
    if (typeof v !== "number" || v < 1 || v > 500 || v !== Math.round(v)) fail("ยอดต้องเป็นจำนวนเต็ม 1–500 บาท");
    await c.write([{ sql: `UPDATE card_settings SET pin_threshold = ?`, params: [sat(v as number)] }]);
    return null;
  },

  /** Card history from the audit trail: bind / revoke / lock / unlock with who and when. */
  async card_history(c) {
    const s = sid(c);
    if (!(await yes(c, "_can_issue_qr", s))) fail(NO_RIGHT);
    return c.all(
      `SELECT h.at, h.actor, h.action, h.kind, h.last4 FROM (
         SELECT a.rowid AS rid, a.created_at AS at, NULLIF(trim(COALESCE(p.first_name, '') || ' ' || COALESCE(p.last_name, '')), '') AS actor,
           CASE WHEN a.action = 'INSERT' THEN 'bind'
                WHEN json_extract(a.changes, '$.new.status') = 'replaced' AND json_extract(a.changes, '$.old.status') IS NOT 'replaced' THEN 'revoke'
                WHEN json_extract(a.changes, '$.new.status') = 'frozen' AND json_extract(a.changes, '$.old.status') IS NOT 'frozen' THEN 'lock'
                WHEN json_extract(a.changes, '$.new.status') = 'active' AND json_extract(a.changes, '$.old.status') = 'frozen' THEN 'unlock'
                WHEN json_extract(a.changes, '$.new.status') = 'active' AND json_extract(a.changes, '$.old.status') = 'replaced' THEN 'bind' END AS action,
           COALESCE(json_extract(a.changes, '$.new.kind'), CASE WHEN json_extract(a.changes, '$.new.card_uid') LIKE 'qr\\_%' ESCAPE '\\' THEN 'qr' ELSE 'rfid' END) AS kind,
           substr(json_extract(a.changes, '$.new.card_uid'), -4) AS last4
         FROM audit_logs a LEFT JOIN profiles p ON p.id = a.actor_id
         WHERE a.table_name = 'student_cards' AND a.action IN ('INSERT', 'UPDATE') AND json_extract(a.changes, '$.new.student_id') = ?) h
       WHERE h.action IS NOT NULL ORDER BY h.at DESC, h.rid DESC LIMIT 100`, s);
  },

  /** Bind a barcode / RFID card to a student (a card of that kind already on the student is replaced; a card of another student is refused). */
  async card_bind(c) {
    const s = sid(c);
    if (!(await yes(c, "_can_issue_qr", s))) fail(NO_RIGHT);
    const kind = str(c.args.p_kind), uid = String(c.args.p_card_uid ?? "").trim();
    if (!kind || !["barcode", "rfid"].includes(kind)) fail("ชนิดบัตรไม่ถูกต้อง");
    if (!uid || uid.length > 64 || uid.startsWith("qr_")) fail("เลขบัตรไม่ถูกต้อง");
    if (!(await c.one(`SELECT 1 AS v FROM students WHERE id = ?`, s))) fail("ไม่พบนักเรียน");
    const ex = await c.one<{ id: string; student_id: string; status: string }>(`SELECT id, student_id, status FROM student_cards WHERE card_uid = ?`, uid);
    if (ex && ex.student_id !== s && ex.status !== "replaced") {
      if (await yes(c, "_can_issue_qr", ex.student_id)) {
        const nm = await c.one<{ n: string }>(`SELECT first_name || ' ' || last_name AS n FROM students WHERE id = ?`, ex.student_id);
        fail(`บัตรนี้ผูกกับ ${nm?.n} อยู่แล้ว`);
      }
      fail("บัตรนี้ผูกกับนักเรียนคนอื่นอยู่แล้ว");
    }
    await c.write([
      wallet(s),
      { sql: `UPDATE student_cards SET status = 'replaced', ${touch} WHERE student_id = ? AND kind = ? AND status <> 'replaced' AND card_uid <> ?`, params: [s, kind, uid] },
      ex
        ? { sql: `UPDATE student_cards SET status = 'active', kind = ?, student_id = ?, frozen_by = NULL, ${touch} WHERE id = ?`, params: [kind, s, ex.id] }
        : { sql: `INSERT INTO student_cards (student_id, card_uid, kind, created_by) VALUES (?, ?, ?, ?)`, params: [s, uid, kind, c.who.uid] },
    ]);
    return null;
  },

  async card_issue_qr(c) {
    const s = sid(c);
    if (!(await yes(c, "_can_issue_qr", s))) fail(NO_RIGHT);
    if (!(await c.one(`SELECT 1 AS v FROM students WHERE id = ?`, s))) fail("ไม่พบนักเรียน");
    await c.write([
      wallet(s),
      { sql: `UPDATE student_cards SET status = 'replaced', ${touch} WHERE student_id = ? AND kind = 'qr' AND status <> 'replaced'`, params: [s] },
      { sql: `INSERT INTO student_cards (student_id, card_uid, kind, created_by) VALUES (?, ?, 'qr', ?)`, params: [s, newToken(), c.who.uid] },
    ]);
    return null;
  },

  /** QR cards for a list of students that have none; returns how many were counted (students the caller may not issue for are skipped). */
  async card_issue_qr_bulk(c) {
    const ids = Array.isArray(c.args.p_student_ids) ? (c.args.p_student_ids as string[]) : [];
    const stmts: Sql[] = [];
    let n = 0;
    for (const s of ids) {
      if (!(await yes(c, "_can_issue_qr", s))) continue;
      if (await c.one(`SELECT 1 AS v FROM student_cards WHERE student_id = ? AND kind = 'qr' AND status <> 'replaced'`, s)) continue;
      stmts.push(wallet(s), { sql: `INSERT OR IGNORE INTO student_cards (student_id, card_uid, kind, created_by) VALUES (?, ?, 'qr', ?)`, params: [s, newToken(), c.who.uid] });
      n++;
    }
    if (stmts.length) await c.write(stmts);
    return n;
  },

  async card_revoke(c) {
    const k = await c.one<{ id: string; student_id: string }>(`SELECT id, student_id FROM student_cards WHERE id = ?`, String(c.args.p_card_id ?? ""));
    if (!k || !(await yes(c, "_can_issue_qr", k.student_id))) fail(NO_RIGHT);
    await c.write([wallet(k!.student_id), { sql: `UPDATE student_cards SET status = 'replaced', ${touch} WHERE id = ?`, params: [k!.id] }]);
    return null;
  },

  async card_set_locked(c) {
    const k = await c.one<{ id: string; student_id: string; status: string }>(`SELECT id, student_id, status FROM student_cards WHERE id = ?`, String(c.args.p_card_id ?? ""));
    if (!k || !(await yes(c, "_can_issue_qr", k.student_id))) fail(NO_RIGHT);
    if (k!.status === "replaced") fail("บัตรนี้ถูกยกเลิกแล้ว");
    await c.write([wallet(k!.student_id), { sql: `UPDATE student_cards SET status = ?, ${touch} WHERE id = ?`, params: [c.args.p_locked ? "frozen" : "active", k!.id] }]);
    return null;
  },

  /** Freeze / unfreeze the RFID card: anyone who may view can freeze; only a guardian or the school can release, and a school freeze only the school can release. */
  async card_set_rfid_frozen(c) {
    const s = sid(c);
    if (!(await yes(c, "_can_view_student", s))) fail(NO_RIGHT);
    const k = await c.one<{ id: string; frozen_by: string | null }>(`SELECT id, frozen_by FROM student_cards WHERE student_id = ? AND kind = 'rfid' AND status <> 'replaced'`, s);
    if (!k) fail("ไม่พบบัตร RFID");
    if (c.args.p_frozen) {
      await c.write([wallet(s), { sql: `UPDATE student_cards SET status = 'frozen', ${touch} WHERE id = ? AND status = 'active'`, params: [k!.id] }]);
    } else {
      const issuer = await yes(c, "_can_issue_qr", s);
      if (!(issuer || (await yes(c, "_is_guardian", s)))) fail("เฉพาะผู้ปกครองหรือโรงเรียนที่ปลดระงับได้");
      if (k!.frozen_by === "school" && !issuer) fail("บัตรนี้ถูกระงับโดยโรงเรียน — ติดต่อฝ่ายการเงินเพื่อปลดระงับ");
      await c.write([wallet(s), { sql: `UPDATE student_cards SET status = 'active', ${touch} WHERE id = ? AND status = 'frozen'`, params: [k!.id] }]);
    }
    return null;
  },

  /** Finance accepts a transfer slip: the top-up is recorded and the request closed in one transaction. */
  async card_slip_approve(c) {
    await mustOrg(c);
    const id = String(c.args.p_request_id ?? "");
    const r = await c.one<{ student_id: string; status: string; amount: number }>(`SELECT student_id, status, amount FROM card_slip_requests WHERE id = ?`, id);
    if (!r) fail("ไม่พบคำขอ");
    if (r!.status !== "pending") fail("คำขอนี้ถูกดำเนินการไปแล้ว");
    const given = c.args.p_amount;
    const amt = typeof given === "number" ? given : baht(r!.amount);
    if (!(Math.abs(amt * 100 - Math.round(amt * 100)) < 1e-6 && amt >= 20 && amt <= 5000)) fail("จำนวนเงินต้องอยู่ระหว่าง 20 – 5000 บาท");
    const live = await liveCard(c, r!.student_id);
    const tx = crypto.randomUUID();
    const res = await c.write([
      wallet(r!.student_id),
      { sql: `INSERT INTO card_transactions (id, student_id, card_id, type, amount, note, recorded_by)
              SELECT ?1, student_id, ?2, 'topup_slip', ?3, 'สลิปโอน ' || strftime('%d/%m/%Y %H:%M', transferred_at, '+7 hours'), ?4 FROM card_slip_requests WHERE id = ?5 AND status = 'pending'`,
        params: [tx, live?.id ?? null, sat(amt), c.who.uid, id] },
      { sql: `UPDATE card_slip_requests SET status = 'approved', approved_amount = ?, tx_id = ?, reviewed_by = ?, reviewed_at = ${NOW}, ${touch} WHERE id = ? AND status = 'pending' AND EXISTS (SELECT 1 FROM card_transactions WHERE id = ?)`, params: [sat(amt), tx, c.who.uid, id, tx] },
      { sql: `SELECT COALESCE(SUM(amount), 0) AS bal, (SELECT COUNT(*) FROM card_transactions WHERE id = ?1) AS done FROM card_transactions WHERE student_id = ?2 AND voided_at IS NULL`, params: [tx, r!.student_id] },
    ]);
    const last = res[3]![0] as { bal: number; done: number };
    if (!last.done) fail("คำขอนี้ถูกดำเนินการไปแล้ว");
    return { ok: true, tx_id: tx, balance: baht(last.bal) };
  },

  async card_slip_reject(c) {
    await mustOrg(c);
    const reason = String(c.args.p_reason ?? "").trim();
    if (!reason) fail("ต้องระบุเหตุผลที่ไม่อนุมัติ");
    const id = String(c.args.p_request_id ?? "");
    const r = await c.one<{ student_id: string; status: string; amount: number; requested_by: string }>(`SELECT student_id, status, amount, requested_by FROM card_slip_requests WHERE id = ?`, id);
    if (!r) fail("ไม่พบคำขอ");
    if (r!.status !== "pending") fail("คำขอนี้ถูกดำเนินการไปแล้ว");
    const nm = (await c.one<{ n: string }>(`SELECT first_name AS n FROM students WHERE id = ?`, r!.student_id))?.n;
    await c.write([
      { sql: `UPDATE card_slip_requests SET status = 'rejected', reject_reason = ?, reviewed_by = ?, reviewed_at = ${NOW}, ${touch} WHERE id = ? AND status = 'pending'`, params: [reason, c.who.uid, id] },
      { sql: `INSERT INTO line_notifications (profile_id, message) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM card_slip_requests WHERE id = ? AND status = 'rejected')`, params: [r!.requested_by, `สลิปเติมเงินบัตรของ ${nm} จำนวน ${fmt(r!.amount)} บาท ไม่ผ่านการตรวจสอบ: ${reason}`, id] },
    ]);
    return null;
  },

  /** Finance cancels a top-up (cash or slip). Unlike a cashier's void, no balance check: the money may already be spent. */
  async card_void_topup(c) {
    await mustOrg(c);
    const reason = String(c.args.p_reason ?? "").trim();
    if (!reason) fail("ต้องระบุเหตุผลที่ยกเลิก");
    const id = String(c.args.p_tx_id ?? "");
    const tx = await c.one<{ student_id: string; type: string; voided_at: string | null }>(`SELECT student_id, type, voided_at FROM card_transactions WHERE id = ?`, id);
    if (!tx) fail("ไม่พบรายการ");
    if (!["topup_cash", "topup_slip"].includes(tx!.type)) fail("ยกเลิกได้เฉพาะรายการเติมเงิน");
    if (tx!.voided_at) fail("รายการนี้ถูกยกเลิกแล้ว");
    const res = await c.write([
      wallet(tx!.student_id),
      { sql: `UPDATE card_transactions SET voided_at = ${NOW}, void_reason = ?, voided_by = ?, ${touch} WHERE id = ? AND voided_at IS NULL`, params: [reason, c.who.uid, id] },
      { sql: `UPDATE card_slip_requests SET status = 'voided', ${touch} WHERE tx_id = ? AND status = 'approved'`, params: [id] },
      { sql: `SELECT COALESCE(SUM(amount), 0) AS bal FROM card_transactions WHERE student_id = ? AND voided_at IS NULL`, params: [tx!.student_id] },
    ]);
    return { ok: true, balance: baht((res[3]![0] as { bal: number }).bal) };
  },

  /** Sales / top-ups / voids of a date range (Bangkok days) for the finance office. */
  async card_report(c) {
    await mustOrg(c);
    const { t0, t1 } = range(c);
    const live = `FROM card_transactions t LEFT JOIN pos_terminals pt ON pt.id = t.terminal_id LEFT JOIN profiles p ON p.id = t.recorded_by WHERE t.created_at >= ?1 AND t.created_at < ?2 AND t.voided_at IS NULL`;
    const tot = (await c.one<Record<string, number>>(
      `SELECT COUNT(CASE WHEN t.type = 'sale' THEN 1 END) AS sales_count, COALESCE(-SUM(CASE WHEN t.type = 'sale' THEN t.amount END), 0) AS sales_total, COALESCE(SUM(CASE WHEN t.type = 'topup_cash' THEN t.amount END), 0) AS cash_topup_total,
              COALESCE(SUM(CASE WHEN t.type = 'topup_slip' THEN t.amount END), 0) AS slip_topup_total, COALESCE(-SUM(CASE WHEN t.type = 'refund_withdraw' THEN t.amount END), 0) AS refund_total ${live}`, t0, t1))!;
    const terminals = await c.all<Record<string, any>>(
      `SELECT t.terminal_id, MAX(pt.name) AS name, COUNT(CASE WHEN t.type = 'sale' THEN 1 END) AS sales_count, COALESCE(-SUM(CASE WHEN t.type = 'sale' THEN t.amount END), 0) AS sales_total,
              COALESCE(SUM(CASE WHEN t.type = 'topup_cash' THEN t.amount END), 0) AS cash_topup_total, COALESCE(SUM(CASE WHEN t.type = 'topup_slip' THEN t.amount END), 0) AS slip_topup_total
       ${live} GROUP BY t.terminal_id ORDER BY name IS NULL, name`, t0, t1);
    const cashiers = await c.all<Record<string, any>>(
      `SELECT t.recorded_by AS profile_id, MAX(trim(COALESCE(p.first_name, '') || ' ' || COALESCE(p.last_name, ''))) AS name, COUNT(CASE WHEN t.type = 'sale' THEN 1 END) AS sales_count,
              COALESCE(-SUM(CASE WHEN t.type = 'sale' THEN t.amount END), 0) AS sales_total, COALESCE(SUM(CASE WHEN t.type = 'topup_cash' THEN t.amount END), 0) AS cash_topup_total
       ${live} GROUP BY t.recorded_by ORDER BY name`, t0, t1);
    const voids = await c.all<Record<string, any>>(
      `SELECT v.id, v.type, v.amount, v.created_at, v.voided_at, v.void_reason, trim(COALESCE(p.first_name, '') || ' ' || COALESCE(p.last_name, '')) AS cashier,
              NULLIF(trim(COALESCE(vp.first_name, '') || ' ' || COALESCE(vp.last_name, '')), '') AS voided_by_name, COALESCE(s.prefix, '') || s.first_name || ' ' || s.last_name AS student_name
       FROM card_transactions v JOIN students s ON s.id = v.student_id LEFT JOIN profiles p ON p.id = v.recorded_by LEFT JOIN profiles vp ON vp.id = v.voided_by
       WHERE v.created_at >= ? AND v.created_at < ? AND v.voided_at IS NOT NULL ORDER BY v.voided_at DESC`, t0, t1);
    const m = (r: Record<string, any>) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, k.endsWith("_total") || k === "amount" ? baht(v) : v]));
    return { totals: m(tot), by_terminal: terminals.map(m), by_cashier: cashiers.map(m), voids: voids.map(m) };
  },

  async card_sales_list(c) {
    await mustOrg(c);
    const { t0, t1 } = range(c);
    const q = String(c.args.p_q ?? "").trim() || null;
    const rows = await c.all<Record<string, any>>(
      `SELECT t.id, -t.amount AS amount, t.created_at, s.student_code, COALESCE(s.prefix, '') || s.first_name || ' ' || s.last_name AS student_name,
              trim(COALESCE(p.first_name, '') || ' ' || COALESCE(p.last_name, '')) AS cashier, pt.name AS terminal, t.voided_at,
              (SELECT COALESCE(json_group_array(json(o)), '[]') FROM (SELECT json_object('name', i.name, 'qty', i.qty, 'price', i.price) AS o FROM card_sale_items i WHERE i.tx_id = t.id ORDER BY i.created_at, i.name)) AS items
       FROM card_transactions t JOIN students s ON s.id = t.student_id LEFT JOIN profiles p ON p.id = t.recorded_by LEFT JOIN pos_terminals pt ON pt.id = t.terminal_id
       WHERE t.type = 'sale' AND t.created_at >= ?1 AND t.created_at < ?2 AND (?3 IS NULL OR s.student_code = ?3 OR (s.first_name || ' ' || s.last_name) LIKE '%' || ?3 || '%')
       ORDER BY t.created_at DESC LIMIT 300`, t0, t1, q);
    return rows.map((r) => ({ ...r, amount: baht(r.amount), items: JSON.parse(r.items) }));
  },

  async card_topup_list(c) {
    await mustOrg(c);
    const { t0, t1 } = range(c);
    const q = String(c.args.p_q ?? "").trim() || null;
    const rows = await c.all<Record<string, any>>(
      `SELECT t.id, t.type, t.amount, t.created_at, t.student_id, s.student_code, COALESCE(s.prefix, '') || s.first_name || ' ' || s.last_name AS student_name,
              trim(COALESCE(p.first_name, '') || ' ' || COALESCE(p.last_name, '')) AS cashier, t.voided_at, t.void_reason,
              NULLIF(trim(COALESCE(vp.first_name, '') || ' ' || COALESCE(vp.last_name, '')), '') AS voided_by_name
       FROM card_transactions t JOIN students s ON s.id = t.student_id LEFT JOIN profiles p ON p.id = t.recorded_by LEFT JOIN profiles vp ON vp.id = t.voided_by
       WHERE t.type IN ('topup_cash', 'topup_slip') AND t.created_at >= ?1 AND t.created_at < ?2 AND (?3 IS NULL OR s.student_code = ?3 OR (s.first_name || ' ' || s.last_name) LIKE '%' || ?3 || '%')
       ORDER BY t.created_at DESC LIMIT 300`, t0, t1, q);
    return rows.map((r) => ({ ...r, amount: baht(r.amount) }));
  },
};
