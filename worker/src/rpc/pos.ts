import bcrypt from "bcryptjs";
import type { Sql } from "../api/compile";
import { NOW, fail } from "./common";
import type { Ctx, Rpc } from "./index";

/**
 * Cashier (POS) RPCs: card lookup, sale, cash top-up, void, today's list. MONEY, so:
 *  - amounts are baht in/out of the API and INTEGER satang in D1 (`sat()`), never floats in SQL;
 *  - the checks that protect the balance (enough money, daily limit, same client_tx_id) are inside the INSERT/UPDATE that moves the money
 *    (D1 has no `select … for update`), so two concurrent requests cannot both pass; the handler re-reads and re-evaluates when its insert did not happen;
 *  - error messages, their order and the JSON results are those of the plpgsql functions.
 */
const BKK_DAY_START = `strftime('%Y-%m-%dT%H:%M:%fZ', datetime(date('now', '+7 hours'), '-7 hours'))`;
const sat = (baht: number) => Math.round(baht * 100);
const baht = (satang: number) => satang / 100;
/** numeric printed like Postgres does for a 2-decimal column (a bare 0 from coalesce(sum(), 0) prints "0") */
const money = (satang: number, hasRows = true) => (hasRows ? (satang / 100).toFixed(2) : "0");
const str = (v: unknown) => (typeof v === "string" ? v : null);
const NO_RIGHT = "ไม่มีสิทธิ์ใช้งานบัตรเติมเงิน";
const REPLAY_MISMATCH = 'รายการนี้ถูกบันทึกไปแล้วด้วยข้อมูลที่ต่างกัน — ตรวจที่ "รายการวันนี้" ก่อนทำซ้ำ';

interface Card { id: string; student_id: string; status: string; frozen_by: string | null }

async function canPos(c: Ctx) {
  const h = c.helper("can_pos");
  if (!(await c.one<{ v: number }>(`SELECT ${h.sql} AS v`, ...h.params))?.v) fail(NO_RIGHT);
}
/** _check_amount: whole satang, within [min, max] baht */
function checkAmount(v: unknown, min: number, max: number): number {
  const bad = typeof v !== "number" || !Number.isFinite(v) || Math.abs(v * 100 - Math.round(v * 100)) > 1e-6 || v < min || v > max;
  if (bad) fail(`จำนวนเงินต้องอยู่ระหว่าง ${min} – ${max} บาท`);
  return sat(v as number);
}
async function checkTerminal(c: Ctx, id: string | null) {
  if (id && !(await c.one(`SELECT 1 AS v FROM pos_terminals WHERE id = ? AND active`, id))) fail("เครื่องขายนี้ถูกปิดใช้งานหรือไม่มีอยู่");
}
const balanceOf = async (c: Ctx, student: string) => await c.one<{ s: number; n: number }>(`SELECT COALESCE(SUM(amount), 0) AS s, COUNT(*) AS n FROM card_transactions WHERE student_id = ? AND voided_at IS NULL`, student);
const spentToday = async (c: Ctx, student: string) => (await c.one<{ s: number }>(`SELECT COALESCE(-SUM(amount), 0) AS s FROM card_transactions WHERE student_id = ? AND type = 'sale' AND voided_at IS NULL AND created_at >= ${BKK_DAY_START}`, student))!.s;
const ensureWallet = (student: string): Sql => ({ sql: `INSERT OR IGNORE INTO student_wallets (student_id) VALUES (?)`, params: [student] });
const dailyLimit = async (c: Ctx, student: string) => (await c.one<{ daily_limit: number | null }>(`SELECT daily_limit FROM student_wallets WHERE student_id = ?`, student))?.daily_limit ?? null;

/** _live_card: the student's current card (active first, then one frozen by the parent, newest). */
const liveCard = (c: Ctx, student: string) =>
  c.one<Card>(`SELECT id, student_id, status, frozen_by FROM student_cards WHERE student_id = ? AND status <> 'replaced' ORDER BY (status = 'active') DESC, COALESCE(frozen_by = 'parent', 0) DESC, created_at DESC LIMIT 1`, student);

/** A card (by uid) or a student id -> the student and a card that is not replaced. */
async function cardOrStudent(c: Ctx): Promise<{ sid: string; card: Card | null }> {
  const uid = str(c.args.p_card_uid);
  if (uid !== null) {
    const card = await c.one<Card>(`SELECT id, student_id, status, frozen_by FROM student_cards WHERE card_uid = ?`, uid.trim());
    if (!card) fail("ไม่พบบัตรนี้ในระบบ");
    if (card!.status === "replaced") fail("บัตรนี้ถูกแทนที่ด้วยบัตรใหม่แล้ว");
    return { sid: card!.student_id, card };
  }
  const sid = str(c.args.p_student_id);
  if (!sid) return fail("ต้องระบุบัตร");
  return { sid: sid!, card: await liveCard(c, sid!) };
}

/** _student_pin_verify */
async function verifyPin(c: Ctx, student: string, pin: string): Promise<Record<string, unknown>> {
  const r = await c.one<{ pin_hash: string; failed_attempts: number; locked_until: string | null }>(`SELECT pin_hash, failed_attempts, locked_until FROM student_pins WHERE student_id = ?`, student);
  if (!r) return { status: "no_pin" };
  if (r.locked_until && r.locked_until > new Date().toISOString()) return { status: "locked", locked_until: r.locked_until };
  if (await bcrypt.compare(pin, r.pin_hash)) {
    await c.write([{ sql: `UPDATE student_pins SET failed_attempts = 0, locked_until = NULL, updated_at = ${NOW} WHERE student_id = ?`, params: [student] }]);
    return { status: "ok" };
  }
  const [rows] = await c.write([{
    sql: `UPDATE student_pins SET failed_attempts = CASE WHEN failed_attempts + 1 >= 5 THEN 0 ELSE failed_attempts + 1 END,
            locked_until = CASE WHEN failed_attempts + 1 >= 5 THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+15 minutes') ELSE locked_until END, updated_at = ${NOW}
          WHERE student_id = ? RETURNING failed_attempts, locked_until`, params: [student] }]);
  const after = rows?.[0] as { failed_attempts: number; locked_until: string | null } | undefined;
  if (after && after.failed_attempts === 0) return { status: "locked", locked_until: after.locked_until };
  return { status: "bad", attempts_left: 5 - (after?.failed_attempts ?? 1) };
}

/** pos_sale. `extra` statements (sale line items) run in the same transaction, only if the sale itself was recorded. */
async function sale(c: Ctx, args: { card_uid: unknown; amount: unknown; terminal: string | null; clientTx: string | null; pin: string | null }, extra?: (tx: string) => Sql[]): Promise<Record<string, unknown>> {
  await canPos(c);
  const amt = checkAmount(args.amount, 1, 500);
  await checkTerminal(c, args.terminal);
  const card = await c.one<Card>(`SELECT id, student_id, status, frozen_by FROM student_cards WHERE card_uid = ?`, String(args.card_uid ?? "").trim());
  if (!card) fail("ไม่พบบัตรนี้ในระบบ");
  if (card!.status === "frozen") fail(card!.frozen_by === "school" ? "บัตรถูกระงับโดยโรงเรียน — ติดต่อฝ่ายการเงิน" : "บัตรนี้ถูกระงับการใช้งาน");
  if (card!.status !== "active") fail("บัตรนี้ถูกแทนที่ด้วยบัตรใหม่แล้ว");
  const student = card!.student_id;
  await c.write([ensureWallet(student)]);

  for (let attempt = 0; attempt < 3; attempt++) {
    if (args.clientTx) {
      const prior = await c.one<{ id: string; recorded_by: string; student_id: string; type: string; amount: number }>(`SELECT id, recorded_by, student_id, type, amount FROM card_transactions WHERE client_tx_id = ?`, args.clientTx);
      if (prior) {
        if (prior.recorded_by !== c.who.uid || prior.student_id !== student || prior.type !== "sale" || -prior.amount !== amt) fail(REPLAY_MISMATCH);
        return { ok: true, tx_id: prior.id, amount: args.amount, balance: baht((await balanceOf(c, student))!.s), replayed: true };
      }
    }
    const lim = await dailyLimit(c, student);
    const bal = await balanceOf(c, student);
    if (bal!.s < amt) fail(`ยอดคงเหลือไม่พอ (เหลือ ${money(bal!.s, bal!.n > 0)} บาท)`);
    if (lim !== null && (await spentToday(c, student)) + amt > lim) fail(`เกินวงเงินใช้จ่ายต่อวัน (${money(lim)} บาท)`);

    // PIN gate: only for a student who has set a PIN, and only at or above the threshold
    const thr = (await c.one<{ t: number }>(`SELECT pin_threshold AS t FROM card_settings`))?.t ?? null;
    if (thr !== null && amt >= thr && (await c.one(`SELECT 1 AS v FROM student_pins WHERE student_id = ?`, student))) {
      if (!args.pin) return { ok: false, status: "pin_required" };
      const v = await verifyPin(c, student, args.pin);
      if (v.status !== "ok") return { ok: false, ...v };
    }

    const tx = crypto.randomUUID();
    const stmts: Sql[] = [
      {
        sql: `INSERT INTO card_transactions (id, student_id, card_id, type, amount, terminal_id, recorded_by, client_tx_id)
              SELECT ?1, ?2, ?3, 'sale', -?4, ?5, ?6, ?7
              WHERE (SELECT COALESCE(SUM(amount), 0) FROM card_transactions WHERE student_id = ?2 AND voided_at IS NULL) >= ?4
                AND ((SELECT daily_limit FROM student_wallets WHERE student_id = ?2) IS NULL
                     OR (SELECT COALESCE(-SUM(amount), 0) FROM card_transactions WHERE student_id = ?2 AND type = 'sale' AND voided_at IS NULL AND created_at >= ${BKK_DAY_START}) + ?4
                        <= (SELECT daily_limit FROM student_wallets WHERE student_id = ?2))
                AND (?7 IS NULL OR NOT EXISTS (SELECT 1 FROM card_transactions WHERE client_tx_id = ?7))`,
        params: [tx, student, card!.id, amt, args.terminal, c.who.uid, args.clientTx],
      },
      ...(extra ? extra(tx) : []),
      { sql: `SELECT COALESCE(SUM(amount), 0) AS bal, (SELECT COUNT(*) FROM card_transactions WHERE id = ?1) AS done FROM card_transactions WHERE student_id = ?2 AND voided_at IS NULL`, params: [tx, student] },
    ];
    const res = await c.write(stmts);
    const last = res[res.length - 1]![0] as { bal: number; done: number };
    if (last.done) return { ok: true, tx_id: tx, amount: args.amount, balance: baht(last.bal) };
    // not recorded: balance, limit or a same-moment request with this client_tx_id changed since we looked; the loop re-evaluates and raises the right error
  }
  return fail("ลองใหม่อีกครั้ง");
}

export const pos: Record<string, Rpc> = {
  /** What the sale screen needs to open, in ONE D1 call (D1 serves one call at a time, ~110 ms each): the permission check, the caller's own terminal and the products on sale. */
  async pos_boot(c) {
    const h = c.helper("can_pos");
    const [ok, terminals, products] = await c.read([
      { sql: `SELECT ${h.sql} AS v`, params: h.params },
      { sql: `SELECT id, name, active, profile_id, created_at, updated_at FROM pos_terminals WHERE profile_id = ?`, params: [c.who.uid] },
      { sql: `SELECT id, code, name, price, category, active, image_path, created_at, updated_at FROM pos_products WHERE active = 1 ORDER BY category IS NULL, category, name`, params: [] },
    ]);
    if (!ok![0]?.v) fail(NO_RIGHT);
    const flag = (r: Record<string, unknown>) => ({ ...r, active: r.active === 1 });
    return { terminals: terminals!.map(flag), products: products!.map(flag) };
  },

  async pos_sale(c) {
    return sale(c, { card_uid: c.args.p_card_uid, amount: c.args.p_amount, terminal: str(c.args.p_terminal_id), clientTx: str(c.args.p_client_tx_id), pin: str(c.args.p_pin) });
  },

  /** A basket of products priced by the server; the sale and its lines are one transaction. */
  async pos_sale_items(c) {
    await canPos(c);
    const items = c.args.p_items;
    if (!Array.isArray(items) || items.length === 0) fail("ตะกร้าว่างเปล่า");
    const list = items as { product_id?: unknown; qty?: unknown; price?: unknown }[];
    if (list.some((i) => !i || typeof i !== "object" || i.product_id == null || !/^[0-9]{1,2}$/.test(String(i.qty)) || Number(i.qty) < 1)) fail("จำนวนสินค้าไม่ถูกต้อง");
    const qty = new Map<string, number>();
    for (const i of list) qty.set(String(i.product_id), (qty.get(String(i.product_id)) ?? 0) + Number(i.qty));
    const products = await c.all<{ id: string; code: string; name: string; price: number }>(`SELECT id, code, name, price FROM pos_products WHERE active AND id IN (SELECT value FROM json_each(?))`, JSON.stringify([...qty.keys()]));
    if (products.length !== qty.size) fail("มีสินค้าที่ไม่พบหรือปิดขายแล้ว");
    if ([...qty.values()].some((n) => n > 99)) fail("จำนวนสินค้าไม่ถูกต้อง");
    // Older clients omit price. Always compute the debit from the catalogue.
    const prices = new Map(products.map((p) => [p.id, p.price]));
    if (list.some((i) => i.price !== undefined && i.price !== prices.get(String(i.product_id)))) {
      fail("ราคาสินค้าเปลี่ยนแล้ว กรุณาล้างตะกร้าและเลือกสินค้าใหม่");
    }
    const total = products.reduce((t, p) => t + p.price * qty.get(p.id)!, 0); // whole baht
    return sale(c, { card_uid: c.args.p_card_uid, amount: total, terminal: str(c.args.p_terminal_id), clientTx: str(c.args.p_client_tx_id), pin: str(c.args.p_pin) },
      (tx) => products.map((p) => ({ sql: `INSERT INTO card_sale_items (tx_id, product_id, code, name, price, qty) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM card_transactions WHERE id = ?)`, params: [tx, p.id, p.code, p.name, p.price, qty.get(p.id), tx] })));
  },

  async pos_topup_cash(c) {
    await canPos(c);
    const amt = checkAmount(c.args.p_amount, 20, 5000);
    await checkTerminal(c, str(c.args.p_terminal_id));
    const { sid, card } = await cardOrStudent(c);
    await c.write([ensureWallet(sid)]);
    const clientTx = str(c.args.p_client_tx_id);
    for (let attempt = 0; attempt < 3; attempt++) {
      if (clientTx) {
        const prior = await c.one<{ id: string; recorded_by: string; student_id: string; type: string; amount: number }>(`SELECT id, recorded_by, student_id, type, amount FROM card_transactions WHERE client_tx_id = ?`, clientTx);
        if (prior) {
          if (prior.recorded_by !== c.who.uid || prior.student_id !== sid || prior.type !== "topup_cash" || prior.amount !== amt) fail(REPLAY_MISMATCH);
          return { ok: true, tx_id: prior.id, amount: c.args.p_amount, balance: baht((await balanceOf(c, sid))!.s), replayed: true };
        }
      }
      const tx = crypto.randomUUID();
      const res = await c.write([
        { sql: `INSERT INTO card_transactions (id, student_id, card_id, type, amount, terminal_id, recorded_by, client_tx_id) SELECT ?1, ?2, ?3, 'topup_cash', ?4, ?5, ?6, ?7 WHERE (?7 IS NULL OR NOT EXISTS (SELECT 1 FROM card_transactions WHERE client_tx_id = ?7))`, params: [tx, sid, card?.id ?? null, amt, str(c.args.p_terminal_id), c.who.uid, clientTx] },
        { sql: `SELECT COALESCE(SUM(amount), 0) AS bal, (SELECT COUNT(*) FROM card_transactions WHERE id = ?1) AS done FROM card_transactions WHERE student_id = ?2 AND voided_at IS NULL`, params: [tx, sid] },
      ]);
      const last = res[1]![0] as { bal: number; done: number };
      if (last.done) return { ok: true, tx_id: tx, amount: c.args.p_amount, balance: baht(last.bal) };
    }
    return fail("ลองใหม่อีกครั้ง");
  },

  /** Cancel a sale / cash top-up (own, today) or, for school-wide staff, any entry; money that was already spent cannot be taken back. */
  async pos_void(c) {
    await canPos(c);
    const reason = String(c.args.p_reason ?? "").trim();
    if (!reason) fail("ต้องระบุเหตุผลที่ยกเลิก");
    const id = String(c.args.p_tx_id ?? "");
    for (let attempt = 0; attempt < 3; attempt++) {
      const tx = await c.one<{ id: string; student_id: string; type: string; amount: number; recorded_by: string; created_at: string; voided_at: string | null; day_start: string }>(
        `SELECT id, student_id, type, amount, recorded_by, created_at, voided_at, ${BKK_DAY_START} AS day_start FROM card_transactions WHERE id = ?`, id);
      if (!tx) fail("ไม่พบรายการ");
      const org = c.helper("is_org_wide");
      const isOrg = !!(await c.one<{ v: number }>(`SELECT ${org.sql} AS v`, ...org.params))?.v;
      if (!isOrg && (tx!.recorded_by !== c.who.uid || !["sale", "topup_cash"].includes(tx!.type) || tx!.created_at < tx!.day_start)) fail("ยกเลิกได้เฉพาะรายการขาย/เติมเงินสดของตนเองในวันนี้");
      if (tx!.voided_at) fail("รายการนี้ถูกยกเลิกแล้ว");
      if (tx!.amount > 0 && (await balanceOf(c, tx!.student_id))!.s < tx!.amount) fail("ยกเลิกไม่ได้ เพราะยอดคงเหลือไม่พอ (เงินที่เติมถูกใช้ไปแล้ว)");
      const res = await c.write([
        ensureWallet(tx!.student_id),
        // the balance check is part of the update: money topped up and spent in the meantime cannot be voided
        { sql: `UPDATE card_transactions SET voided_at = ${NOW}, void_reason = ?, voided_by = ?, updated_at = ${NOW}
                WHERE id = ? AND voided_at IS NULL AND (amount <= 0 OR (SELECT COALESCE(SUM(x.amount), 0) FROM card_transactions x WHERE x.student_id = card_transactions.student_id AND x.voided_at IS NULL) >= amount)`, params: [reason, c.who.uid, id] },
        { sql: `UPDATE card_slip_requests SET status = 'voided', updated_at = ${NOW} WHERE tx_id = ? AND status = 'approved' AND EXISTS (SELECT 1 FROM card_transactions WHERE id = ? AND voided_at IS NOT NULL)`, params: [id, id] },
        { sql: `SELECT COALESCE(SUM(amount), 0) AS bal, (SELECT voided_at IS NOT NULL FROM card_transactions WHERE id = ?) AS done FROM card_transactions WHERE student_id = ? AND voided_at IS NULL`, params: [id, tx!.student_id] },
      ]);
      const last = res[3]![0] as { bal: number; done: number };
      if (last.done) return { ok: true, balance: baht(last.bal) };
    }
    return fail("ลองใหม่อีกครั้ง");
  },

  async pos_student_by_code(c) {
    await canPos(c);
    const r = await c.one<{ id: string }>(`SELECT id FROM students WHERE student_code = ?`, String(c.args.p_code ?? "").trim());
    if (!r) fail("ไม่พบรหัสนักเรียนนี้");
    return r!.id;
  },

  async pos_lookup(c) {
    await canPos(c);
    const { sid, card } = await cardOrStudent(c);
    const s = await c.one<{ student_code: string; prefix: string | null; first_name: string; last_name: string; avatar_path: string | null; updated_at: string; grade_level_id: string | null; department_id: string | null }>(`SELECT student_code, prefix, first_name, last_name, avatar_path, updated_at, grade_level_id, department_id FROM students WHERE id = ?`, sid);
    if (!s) fail("ไม่พบนักเรียน");
    const room = (await c.one<{ r: string }>(`SELECT gl.name || '/' || cr.name AS r FROM student_classroom_enrollments e JOIN classrooms cr ON cr.id = e.classroom_id JOIN grade_levels gl ON gl.id = cr.grade_level_id WHERE e.student_id = ? ORDER BY e.created_at DESC LIMIT 1`, sid))?.r
      ?? (s!.grade_level_id ? (await c.one<{ name: string }>(`SELECT name FROM grade_levels WHERE id = ?`, s!.grade_level_id))?.name : null) ?? null;
    const dept = s!.department_id ? ((await c.one<{ name: string }>(`SELECT name FROM departments WHERE id = ?`, s!.department_id))?.name ?? null) : null;
    const lim = await dailyLimit(c, sid);
    return {
      student_id: sid, student_code: s!.student_code, name: (s!.prefix ?? "") + s!.first_name + " " + s!.last_name, avatar_path: s!.avatar_path, avatar_updated_at: s!.updated_at,
      classroom: room, department: dept, balance: baht((await balanceOf(c, sid))!.s), daily_limit: lim === null ? null : baht(lim), spent_today: baht(await spentToday(c, sid)), card_status: card?.status ?? null,
    };
  },

  async pos_student_topups(c) {
    await canPos(c);
    const rows = await c.all<{ id: string; type: string; amount: number; created_at: string; voided_at: string | null }>(
      `SELECT id, type, amount, created_at, voided_at FROM card_transactions WHERE student_id = ? AND type IN ('topup_cash', 'topup_slip') ORDER BY created_at DESC LIMIT 100`, String(c.args.p_student_id ?? ""));
    return rows.map((r) => ({ ...r, amount: baht(r.amount) }));
  },

  async pos_student_recent(c) {
    await canPos(c);
    const rows = await c.all<{ id: string; type: string; amount: number; created_at: string; voided_at: string | null }>(
      `SELECT id, type, amount, created_at, voided_at FROM card_transactions WHERE student_id = ? ORDER BY created_at DESC LIMIT 10`, String(c.args.p_student_id ?? ""));
    return rows.map((r) => ({ ...r, amount: baht(r.amount) }));
  },

  /** The cashier's own day: counts, totals and the last 50 entries. */
  async pos_my_today(c) {
    await canPos(c);
    const t = (await c.one<{ n: number; sales: number; topups: number }>(
      `SELECT (SELECT COUNT(*) FROM card_transactions WHERE recorded_by = ?1 AND type = 'sale' AND voided_at IS NULL AND created_at >= ${BKK_DAY_START}) AS n,
              (SELECT COALESCE(-SUM(amount), 0) FROM card_transactions WHERE recorded_by = ?1 AND type = 'sale' AND voided_at IS NULL AND created_at >= ${BKK_DAY_START}) AS sales,
              (SELECT COALESCE(SUM(amount), 0) FROM card_transactions WHERE recorded_by = ?1 AND type = 'topup_cash' AND voided_at IS NULL AND created_at >= ${BKK_DAY_START}) AS topups`, c.who.uid))!;
    const rows = await c.all<{ id: string; type: string; amount: number; created_at: string; voided_at: string | null; student_name: string }>(
      `SELECT t.id, t.type, t.amount, t.created_at, t.voided_at, COALESCE(s.prefix, '') || s.first_name || ' ' || s.last_name AS student_name
       FROM (SELECT * FROM card_transactions WHERE recorded_by = ? AND created_at >= ${BKK_DAY_START} ORDER BY created_at DESC LIMIT 50) t JOIN students s ON s.id = t.student_id ORDER BY t.created_at DESC`, c.who.uid);
    return { sales_count: t.n, sales_total: baht(t.sales), topup_total: baht(t.topups), transactions: rows.map((r) => ({ ...r, amount: baht(r.amount) })) };
  },
};
