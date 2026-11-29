import type { Sql } from "../api/compile";
import { toApiRow } from "../api/convert";
import { NOW, fail, type Ctx, type Rpc } from "./index";

/** The exam RPCs the student app and the teacher tools call (supabase/migrations/*exam*). One function per Postgres function, same names and arguments. */

const ME = "(SELECT id FROM students WHERE profile_id = ?)";
const uuid = (c: Ctx, k: string) => String(c.args[k] ?? "");

/** exam_security_events row, as _exam_log(): device = user agent (200 chars), ip = first forwarded address with the last part masked. */
function maskIp(h: Headers): string | null {
  const ip = (h.get("cf-connecting-ip") ?? h.get("x-forwarded-for") ?? "").split(",")[0]!.trim();
  const m = /\./.test(ip) ? ip.replace(/\.\d+$/, ".x") : ip.replace(/:[^:]*$/, ":x");
  return m || null;
}
function logEvent(c: Ctx, session: unknown, attempt: unknown, student: unknown, type: string | Sql): Sql {
  const t = typeof type === "string" ? { sql: "?", params: [type] } : type;
  return {
    sql: `INSERT INTO exam_security_events (session_id, attempt_id, student_id, event_type, device, ip) VALUES (?, ?, ?, ${t.sql}, ?, ?)`,
    params: [session, attempt, student, ...t.params, (c.headers.get("user-agent") ?? "").slice(0, 200) || null, maskIp(c.headers)],
  };
}

const TTL_HELD = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-3 minutes')";

export const exam: Record<string, Rpc> = {
  /** The paper of the caller's in-progress attempt, without the answer key. */
  async exam_attempt_paper(c) {
    const a = await c.one<{ session_id: string; question_order: string | null }>(
      `SELECT session_id, question_order FROM exam_attempts WHERE id = ? AND status = 'in_progress' AND student_id IN (SELECT id FROM students WHERE profile_id = ?)`,
      uuid(c, "p_attempt_id"), c.who.uid);
    if (!a) fail("ไม่พบการสอบที่กำลังทำ");
    const order = a!.question_order ?? "[]";
    const qs = await c.all(
      `SELECT q.* FROM exam_session_questions esq JOIN exam_questions q ON q.id = esq.question_id
       WHERE esq.session_id = ? AND q.id IN (SELECT value FROM json_each(?)) ORDER BY esq.position`, a!.session_id, order);
    const ch = await c.all(
      `SELECT c.* FROM exam_question_choices c WHERE c.question_id IN (SELECT value FROM json_each(?))
         AND EXISTS (SELECT 1 FROM exam_session_questions esq WHERE esq.session_id = ? AND esq.question_id = c.question_id)
       ORDER BY c.question_id, c.position`, order, a!.session_id);
    const pick = (table: string, row: Record<string, unknown>, cols: string[]) => {
      const r = toApiRow(table, row);
      return Object.fromEntries(cols.map((k) => [k, r[k]]));
    };
    return {
      questions: qs.map((r) => pick("exam_questions", r, ["id", "subject_id", "question_type", "prompt", "points", "prompt_json"])),
      choices: ch.map((r) => pick("exam_question_choices", r, ["id", "question_id", "label", "position", "label_json"])),
    };
  },

  /** Strict mode: the 6-digit code at the door. 5 wrong tries lock the student out until a teacher unlocks. */
  async verify_exam_code(c) {
    const session = uuid(c, "p_session_id");
    const student = await c.one<{ id: string }>(`SELECT id FROM students WHERE profile_id = ?`, c.who.uid);
    const readable = c.helper("can_read_exam_session", session);
    const ok = await c.one<{ v: number }>(`SELECT ${readable.sql} AS v`, ...readable.params);
    if (!student || !ok?.v) fail("ไม่มีสิทธิ์");
    const sess = await c.one<{ strict_mode: number }>(`SELECT strict_mode FROM exam_sessions WHERE id = ?`, session);
    if (sess && !sess.strict_mode) return "ok";

    const sid = student!.id;
    const st = await c.one<{ fails: number; locked: number; passed: number }>(`SELECT fails, locked, passed FROM exam_code_state WHERE session_id = ? AND student_id = ?`, session, sid);
    if (st?.passed) return "ok";
    if (st?.locked) return "locked";
    const code = await c.one<{ code: string }>(`SELECT code FROM exam_session_codes WHERE session_id = ?`, session);
    const given = String(c.args.p_code ?? "").trim();
    if (code && given === code.code) {
      await c.write([
        { sql: `INSERT OR IGNORE INTO exam_code_state (session_id, student_id) VALUES (?, ?)`, params: [session, sid] },
        { sql: `UPDATE exam_code_state SET passed = 1 WHERE session_id = ? AND student_id = ?`, params: [session, sid] },
      ]);
      return "ok";
    }
    // atomic: fails + 1, locked at 5, and the log entry says which of the two happened
    const [, , , rows] = await c.write([
      { sql: `INSERT OR IGNORE INTO exam_code_state (session_id, student_id) VALUES (?, ?)`, params: [session, sid] },
      { sql: `UPDATE exam_code_state SET fails = fails + 1, locked = (fails + 1 >= 5) WHERE session_id = ? AND student_id = ?`, params: [session, sid] },
      logEvent(c, session, null, sid, { sql: `(SELECT CASE WHEN fails >= 5 THEN 'code_locked' ELSE 'code_failed' END FROM exam_code_state WHERE session_id = ? AND student_id = ?)`, params: [session, sid] }),
      { sql: `SELECT fails FROM exam_code_state WHERE session_id = ? AND student_id = ?`, params: [session, sid] },
    ]);
    return Number(rows?.[0]?.fails) >= 5 ? "locked" : "wrong";
  },

  async unlock_exam_code(c) {
    const session = uuid(c, "p_session_id");
    const h = c.helper("can_write_exam_session", session);
    if (!(await c.one<{ v: number }>(`SELECT ${h.sql} AS v`, ...h.params))?.v) fail("ไม่มีสิทธิ์");
    await c.write([
      { sql: `UPDATE exam_code_state SET fails = 0, locked = 0 WHERE session_id = ? AND student_id = ?`, params: [session, c.args.p_student_id] },
      logEvent(c, session, null, c.args.p_student_id, "code_unlocked"),
    ]);
    return null;
  },

  /** Single-device rule: one browser session holds the attempt; a second one waits for the teacher to approve the switch. */
  async claim_exam_attempt(c) {
    const me = c.who.sid;
    for (let tries = 0; tries < 3; tries++) {
      const a = await c.one<{ id: string; session_id: string; student_id: string; status: string; holder_session: string | null; holder_seen_at: string | null; takeover_session: string | null; recent: number; strict: number }>(
        `SELECT ea.id, ea.session_id, ea.student_id, ea.status, ea.holder_session, ea.holder_seen_at, ea.takeover_session,
                COALESCE(ea.holder_seen_at > ${TTL_HELD}, 0) AS recent,
                (SELECT strict_mode FROM exam_sessions WHERE id = ea.session_id) AS strict
         FROM exam_attempts ea WHERE ea.id = ? AND ea.student_id = ${ME}`, uuid(c, "p_attempt_id"), c.who.uid);
      if (!a) fail("ไม่พบการสอบ");
      if (a!.status !== "in_progress") return "ended";
      if (!a!.strict) return "ok";

      if (a!.holder_session === null || a!.holder_session === me) {
        // only if nobody took it in the meantime
        await c.write([{ sql: `UPDATE exam_attempts SET holder_session = ?, holder_seen_at = ${NOW} WHERE id = ? AND (holder_session IS NULL OR holder_session IS ?)`, params: [me, a!.id, me] }]);
        const now = await c.one<{ holder_session: string | null }>(`SELECT holder_session FROM exam_attempts WHERE id = ?`, a!.id);
        if (now?.holder_session === me) return "ok";
        continue;
      }
      if (a!.recent) {
        // throttled: heartbeats from the blocked device must not flood the trail
        await c.write([{
          sql: `INSERT INTO exam_security_events (session_id, attempt_id, student_id, event_type, device, ip)
                SELECT ?, ?, ?, 'login_blocked', ?, ? WHERE NOT EXISTS (SELECT 1 FROM exam_security_events WHERE attempt_id = ? AND event_type = 'login_blocked' AND at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-1 minute'))`,
          params: [a!.session_id, a!.id, a!.student_id, (c.headers.get("user-agent") ?? "").slice(0, 200) || null, maskIp(c.headers), a!.id],
        }]);
        return "blocked";
      }
      if (a!.takeover_session !== me) {
        await c.write([
          { sql: `UPDATE exam_attempts SET takeover_session = ?, takeover_requested_at = ${NOW} WHERE id = ?`, params: [me, a!.id] },
          logEvent(c, a!.session_id, a!.id, a!.student_id, "takeover_requested"),
        ]);
      }
      return "pending_teacher";
    }
    return fail("ลองใหม่อีกครั้ง");
  },

  async approve_exam_takeover(c) {
    const a = await c.one<{ id: string; session_id: string; student_id: string; takeover_session: string | null }>(`SELECT id, session_id, student_id, takeover_session FROM exam_attempts WHERE id = ?`, uuid(c, "p_attempt_id"));
    const h = a ? c.helper("can_write_exam_session", a.session_id) : null;
    if (!a || !h || !(await c.one<{ v: number }>(`SELECT ${h.sql} AS v`, ...h.params))?.v) fail("ไม่มีสิทธิ์");
    if (a!.takeover_session === null) fail("ไม่มีคำขอเปลี่ยนเครื่อง");
    await c.write([
      { sql: `UPDATE exam_attempts SET holder_session = takeover_session, holder_seen_at = ${NOW}, takeover_session = NULL, takeover_requested_at = NULL WHERE id = ? AND takeover_session = ?`, params: [a!.id, a!.takeover_session] },
      logEvent(c, a!.session_id, a!.id, a!.student_id, "takeover_approved"),
    ]);
    return null;
  },
};
