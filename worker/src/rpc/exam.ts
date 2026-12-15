import type { Sql } from "../api/compile";
import { toApiRow } from "../api/convert";
import { NOW, Raw, fail } from "./common";
import type { Ctx, Rpc } from "./index";

/** The exam RPCs the student app and the teacher tools call (supabase/migrations/*exam*). One function per Postgres function, same names and arguments. */

const ME = "(SELECT id FROM students WHERE profile_id = ?)";
const uuid = (c: Ctx, k: string) => String(c.args[k] ?? "");

/** exam_security_events row, as _exam_log(): device = user agent (200 chars), ip = first forwarded address with the last part masked. */
function maskIp(h: Headers): string | null {
  const ip = (h.get("cf-connecting-ip") ?? h.get("x-forwarded-for") ?? "").split(",")[0]!.trim();
  const m = /\./.test(ip) ? ip.replace(/\.\d+$/, ".x") : ip.replace(/:[^:]*$/, ":x");
  return m || null;
}
export function logEvent(c: Pick<Ctx, "headers">, session: unknown, attempt: unknown, student: unknown, type: string | Sql): Sql {
  const t = typeof type === "string" ? { sql: "?", params: [type] } : type;
  return {
    sql: `INSERT INTO exam_security_events (session_id, attempt_id, student_id, event_type, device, ip) VALUES (?, ?, ?, ${t.sql}, ?, ?)`,
    params: [session, attempt, student, ...t.params, (c.headers.get("user-agent") ?? "").slice(0, 200) || null, maskIp(c.headers)],
  };
}


/** When an attempt's time is up: the earlier of the room's closing time and start + duration (`ea` = exam_attempts, `es` = its exam_sessions row). */
export const DEADLINE = `CASE WHEN es.duration_minutes IS NULL THEN es.closes_at
  ELSE MIN(es.closes_at, strftime('%Y-%m-%dT%H:%M:%fZ', ea.started_at, '+' || es.duration_minutes || ' minutes')) END`;
/** Answers still count this long after the deadline: the device's own deadline submit (retried under load) must land. The cron closes the rest a minute later. */
const GRACE = "'+1 minute'";

/** _check_exam_attempt_writable: the caller's own, in-progress attempt, held by this browser session (strict mode), and its time is not up. */
async function checkWritable(c: Ctx, attempt: string) {
  const h = c.helper("exam_attempt_held", attempt);
  const r = await c.one<{ own: number; held: number; late: number }>(
    `SELECT EXISTS (SELECT 1 FROM exam_attempts WHERE id = ? AND status = 'in_progress' AND student_id IN (SELECT id FROM students WHERE profile_id = ?)) AS own, ${h.sql} AS held,
            COALESCE((SELECT ${NOW} > strftime('%Y-%m-%dT%H:%M:%fZ', ${DEADLINE}, ${GRACE}) FROM exam_attempts ea JOIN exam_sessions es ON es.id = ea.session_id WHERE ea.id = ?), 0) AS late`,
    attempt, c.who.uid, ...h.params, attempt);
  if (!r?.own) fail("attempt not found, not yours, or already submitted");
  if (!r!.held) fail("การสอบนี้กำลังใช้งานในอุปกรณ์อื่น");
  if (r!.late) fail("หมดเวลาสอบแล้ว");
}

/** _write_exam_answers: upsert [{question_id, choice_id, short_answer}] for questions of this attempt; a choice that is not of that question is stored as no choice. */
function answerStatements(attempt: string, answers: unknown): Sql[] {
  if (!Array.isArray(answers)) return [];
  return [{
    sql: `INSERT INTO exam_attempt_answers (attempt_id, question_id, choice_id, short_answer, answered_at)
          SELECT ?, json_extract(j.value, '$.question_id'), c.id, substr(json_extract(j.value, '$.short_answer'), 1, 2000), ${NOW}
          FROM json_each(?) j
          LEFT JOIN exam_question_choices c ON c.id = json_extract(j.value, '$.choice_id') AND c.question_id = json_extract(j.value, '$.question_id')
          WHERE json_extract(j.value, '$.question_id') IN (SELECT value FROM json_each((SELECT question_order FROM exam_attempts WHERE id = ? AND status = 'in_progress')))
          ON CONFLICT (attempt_id, question_id) DO UPDATE SET choice_id = excluded.choice_id, short_answer = excluded.short_answer, answered_at = excluded.answered_at`,
    params: [attempt, JSON.stringify(answers), attempt],
  }];
}

/** grade_exam_attempt: correctness, points per answer, attempt total (2 decimals). */
export function gradeStatements(attempt: string): Sql[] {
  return [
    { sql: `UPDATE exam_attempt_answers SET is_correct = CASE WHEN q.question_type = 'short_answer' THEN lower(trim(exam_attempt_answers.short_answer)) = lower(trim(q.correct_answer))
              ELSE EXISTS (SELECT 1 FROM exam_question_choices c WHERE c.id = exam_attempt_answers.choice_id AND c.is_correct) END
            FROM exam_questions q WHERE exam_attempt_answers.question_id = q.id AND exam_attempt_answers.attempt_id = ?`, params: [attempt] },
    { sql: `UPDATE exam_attempt_answers SET points_awarded = CASE WHEN exam_attempt_answers.is_correct THEN esq.points ELSE 0 END
            FROM exam_session_questions esq WHERE esq.session_id = (SELECT session_id FROM exam_attempts WHERE id = ?1) AND esq.question_id = exam_attempt_answers.question_id AND exam_attempt_answers.attempt_id = ?1`, params: [attempt] },
    { sql: `UPDATE exam_attempts SET score = round((SELECT COALESCE(SUM(points_awarded), 0) FROM exam_attempt_answers WHERE attempt_id = ?1), 2), updated_at = ${NOW} WHERE id = ?1`, params: [attempt] },
  ];
}

/** sync_exam_attempt_to_gradebook: the score goes into a (created on first use) gradebook item of every topic set of the session that the student's class belongs to; locked terms are skipped silently. */
export async function gradebookStatements(c: Pick<Ctx, "one" | "read">, attempt: string, who?: { session_id: string; student_id: string }): Promise<Sql[]> {
  // Everything it needs in ONE D1 call: under a burst (a whole room submitting at the deadline) each extra call queues behind everyone else's.
  const session: Sql = who ? { sql: "?", params: [who.session_id] } : { sql: "(SELECT session_id FROM exam_attempts WHERE id = ?)", params: [attempt] };
  const student: Sql = who ? { sql: "?", params: [who.student_id] } : { sql: "(SELECT student_id FROM exam_attempts WHERE id = ?)", params: [attempt] };
  const [head, sets] = (await c.read([
    {
      sql: `SELECT es.id AS session_id, ${student.sql} AS student_id, es.sync_to_gradebook AS sync, es.title, es.topic_set_id,
                   (SELECT COALESCE(SUM(points), 0) FROM exam_session_questions WHERE session_id = es.id) AS max
            FROM exam_sessions es WHERE es.id = ${session.sql}`,
      params: [...student.params, ...session.params],
    },
    {
      // open = teaching_assignment_term_open: the term is configured and not locked/archived
      sql: `SELECT ess.topic_set_id, ess.gradebook_item_id, ts.teaching_assignment_id AS ta_id,
                   (SELECT COUNT(*) > 0 AND COUNT(*) FILTER (WHERE t.status IN ('locked', 'archived')) = 0 FROM teaching_assignments ta2 JOIN classrooms cl ON cl.id = ta2.classroom_id
                      JOIN grade_levels gl ON gl.id = cl.grade_level_id JOIN academic_terms t ON t.department_id = gl.department_id AND t.academic_year = ta2.academic_year
                       AND (ta2.term IS NULL OR t.term_type = CASE ta2.term WHEN 1 THEN 'term1' ELSE 'term2' END) WHERE ta2.id = ta.id) AS open
            FROM exam_session_sets ess
              JOIN exam_topic_sets ts ON ts.id = ess.topic_set_id JOIN teaching_assignments ta ON ta.id = ts.teaching_assignment_id
              JOIN student_classroom_enrollments sce ON sce.classroom_id = ta.classroom_id AND sce.academic_year = ta.academic_year
            WHERE ess.session_id = ${session.sql} AND sce.student_id = ${student.sql}`,
      params: [...session.params, ...student.params],
    },
  ])) as [Record<string, unknown>[], { topic_set_id: string; gradebook_item_id: string | null; ta_id: string; open: number }[]];
  const a = head[0] as { session_id: string; student_id: string; sync: number; title: string; topic_set_id: string; max: number } | undefined;
  if (!a?.sync) return [];
  const out: Sql[] = [];
  const itemOf: Sql = { sql: `(SELECT gradebook_item_id FROM exam_session_sets WHERE session_id = ? AND topic_set_id = ?)`, params: [] };
  for (const r of sets) {
    if (!r.open) continue;
    const pair = [a.session_id, r.topic_set_id];
    if (!r.gradebook_item_id) {
      // classes linked by plan_group_id share one column: reuse the one already paired (mirror_key) with another set's column of this session, in this class
      const sib = await c.one<{ id: string | null; k: string | null }>(
        `SELECT (SELECT mi.id FROM score_items mi WHERE mi.teaching_assignment_id = ?1 AND mi.mirror_key = oi.mirror_key LIMIT 1) AS id, oi.mirror_key AS k
           FROM exam_session_sets o JOIN score_items oi ON oi.id = o.gradebook_item_id WHERE o.session_id = ?2 AND o.topic_set_id <> ?3 AND oi.mirror_key IS NOT NULL LIMIT 1`, r.ta_id, a.session_id, r.topic_set_id);
      const item = sib?.id ?? crypto.randomUUID();
      // Planned before the batch runs: students submitting at the same moment all see "no column yet". The batch is one transaction,
      // so only the first one to run creates the column; the others find it set and their score goes into that one.
      if (!sib?.id) out.push({
        sql: `INSERT INTO score_items (id, teaching_assignment_id, kind, label, max_score, mirror_key) SELECT ?, ?, 'exam', ?, ?, ?
              WHERE ${itemOf.sql} IS NULL`,
        params: [item, r.ta_id, a.title, Math.max(a.max, 0.01), sib?.k ?? null, ...pair],
      });
      out.push({ sql: `UPDATE exam_session_sets SET gradebook_item_id = ? WHERE session_id = ? AND topic_set_id = ? AND gradebook_item_id IS NULL`, params: [item, ...pair] });
      if (r.topic_set_id === a.topic_set_id) out.push({ sql: `UPDATE exam_sessions SET gradebook_item_id = ${itemOf.sql}, updated_at = ${NOW} WHERE id = ?`, params: [...pair, a.session_id] });
    }
    out.push({
      sql: `INSERT INTO student_item_scores (score_item_id, student_id, score) VALUES (${itemOf.sql}, ?, (SELECT score FROM exam_attempts WHERE id = ?))
            ON CONFLICT (score_item_id, student_id) DO UPDATE SET score = excluded.score, updated_at = ${NOW}`,
      params: [...pair, a.student_id, attempt],
    });
  }
  return out;
}

const MANUAL_ON: Sql = { sql: `UPDATE _ctx SET settings = json_set(COALESCE(settings, '{}'), '$."helix.manual_attempt"', '1')`, params: [] };
const MANUAL_OFF: Sql = { sql: `UPDATE _ctx SET settings = json_set(COALESCE(settings, '{}'), '$."helix.manual_attempt"', '')`, params: [] };

/** The caller may write the session, which has opened, and the student is in one of its target classes. */
async function manualEntryChecks(c: Ctx, session: string, student: string, denied: string) {
  const h = c.helper("can_write_exam_session", session);
  if (!(await c.one<{ v: number }>(`SELECT ${h.sql} AS v`, ...h.params))?.v) fail(denied);
  const s = await c.one<{ opens_at: string | null; sync: number; max: number }>(
    `SELECT opens_at, sync_to_gradebook AS sync, (SELECT COALESCE(SUM(points), 0) FROM exam_session_questions WHERE session_id = es.id) AS max FROM exam_sessions es WHERE id = ?`, session);
  if (!s?.opens_at || s.opens_at > new Date().toISOString()) fail("ห้องสอบยังไม่ถึงเวลาเปิดสอบ");
  return s!;
}
const inRoom = (c: Ctx, session: string, student: string) =>
  c.one(`SELECT 1 AS v FROM exam_session_targets t JOIN teaching_assignments ta ON ta.id = t.teaching_assignment_id
         JOIN student_classroom_enrollments sce ON sce.classroom_id = ta.classroom_id AND sce.academic_year = ta.academic_year WHERE t.session_id = ? AND sce.student_id = ?`, session, student);

/** Close (and grade) the student's rounds still in progress, as a manual entry does. */
async function closeOpenRounds(c: Ctx, session: string, student: string): Promise<Sql[]> {
  const open = await c.all<{ id: string }>(`SELECT id FROM exam_attempts WHERE session_id = ? AND student_id = ? AND status = 'in_progress' AND NOT is_manual`, session, student);
  return open.flatMap((r) => [
    { sql: `UPDATE exam_attempts SET status = 'submitted', submitted_at = ${NOW}, updated_at = ${NOW} WHERE id = ?`, params: [r.id] } as Sql,
    ...gradeStatements(r.id),
  ]);
}

/** 'off' when the session does not feed the gradebook, else whether the student's gradebook score now equals the entered one. */
async function syncResult(c: Ctx, session: string, student: string, score: number, sync: number) {
  if (!sync) return "off";
  const hit = await c.one(`SELECT 1 AS v FROM exam_session_sets ess JOIN student_item_scores s ON s.score_item_id = ess.gradebook_item_id AND s.student_id = ? WHERE ess.session_id = ? AND s.score = ?`, student, session, score);
  return hit ? "synced" : "not_synced";
}

const TTL_HELD = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-3 minutes')";

export const exam: Record<string, Rpc> = {
  /** The paper of the caller's in-progress attempt, without the answer key. */
  async exam_attempt_paper(c) {
    // ONE D1 call (the whole room opens the paper at once): the ownership check, questions, choices and the answers already saved.
    const id = uuid(c, "p_attempt_id");
    const mine = `(SELECT id FROM exam_attempts WHERE id = ?1 AND status = 'in_progress' AND student_id IN (SELECT id FROM students WHERE profile_id = ?2))`;
    const order = `json_each((SELECT question_order FROM exam_attempts WHERE id = ${mine}))`;
    const session = `(SELECT session_id FROM exam_attempts WHERE id = ${mine})`;
    const [own, qs, ch, ans] = await c.read([
      { sql: `SELECT 1 AS v FROM exam_attempts WHERE id = ${mine}`, params: [id, c.who.uid] },
      { sql: `SELECT q.* FROM exam_session_questions esq JOIN exam_questions q ON q.id = esq.question_id
              WHERE esq.session_id = ${session} AND q.id IN (SELECT value FROM ${order}) ORDER BY esq.position`, params: [id, c.who.uid] },
      { sql: `SELECT c.* FROM exam_question_choices c WHERE c.question_id IN (SELECT value FROM ${order})
                AND EXISTS (SELECT 1 FROM exam_session_questions esq WHERE esq.session_id = ${session} AND esq.question_id = c.question_id)
              ORDER BY c.question_id, c.position`, params: [id, c.who.uid] },
      { sql: `SELECT question_id, choice_id, short_answer FROM exam_attempt_answers WHERE attempt_id = ${mine}`, params: [id, c.who.uid] },
    ]);
    if (!own![0]) fail("ไม่พบการสอบที่กำลังทำ");
    const pick = (table: string, row: Record<string, unknown>, cols: string[]) => {
      const r = toApiRow(table, row);
      return Object.fromEntries(cols.map((k) => [k, r[k]]));
    };
    return {
      questions: qs!.map((r) => pick("exam_questions", r, ["id", "subject_id", "question_type", "prompt", "points", "prompt_json"])),
      choices: ch!.map((r) => pick("exam_question_choices", r, ["id", "question_id", "label", "position", "label_json"])),
      answers: ans,
    };
  },


  /**
   * Start a new attempt, or return the one already in progress (refresh / dropped connection), in ONE D1 call.
   * Same rule as the exam_attempts insert policy: the caller's own student row, a session they may read, the code
   * passed (strict mode), an attempt left, inside the window. The order of the questions is drawn here (shuffled when the room says so).
   * The batch is one transaction, so a double start cannot make two rounds.
   */
  async start_exam_attempt(c) {
    const session = uuid(c, "p_session_id");
    const readable = c.helper("can_read_exam_session", new Raw("es.id"));
    const cleared = c.helper("exam_code_cleared", new Raw("es.id"));
    const slot = c.helper("exam_attempt_slot_free", new Raw("es.id"), new Raw("s.id"));
    const [, rows] = await c.write([
      {
        sql: `INSERT INTO exam_attempts (id, session_id, student_id, holder_session, holder_seen_at, attempt_no, question_order)
              SELECT ?1, es.id, s.id, NULLIF(?4, ''), ${NOW},
                     (SELECT COUNT(*) FROM exam_attempts WHERE session_id = es.id AND student_id = s.id AND NOT is_manual) + 1,
                     (SELECT json_group_array(question_id) FROM (SELECT question_id FROM exam_session_questions WHERE session_id = ?2
                        ORDER BY CASE WHEN (SELECT shuffle_questions FROM exam_sessions WHERE id = ?2) THEN random() ELSE position END))
              FROM exam_sessions es JOIN students s ON s.profile_id = ?3
              WHERE es.id = ?2
                AND NOT EXISTS (SELECT 1 FROM exam_attempts WHERE session_id = es.id AND student_id = s.id AND status = 'in_progress')
                AND EXISTS (SELECT 1 FROM exam_session_questions WHERE session_id = es.id)
                AND ${readable.sql} AND ${cleared.sql} AND ${slot.sql}
                AND ${NOW} >= es.opens_at AND ${NOW} <= es.closes_at`,
        params: [crypto.randomUUID(), session, c.who.uid, c.who.sid ?? '', ...readable.params, ...cleared.params, ...slot.params],
      },
      { sql: `SELECT * FROM exam_attempts WHERE session_id = ? AND student_id = ${ME} AND status = 'in_progress' LIMIT 1`, params: [session, c.who.uid] },
    ]);
    if (rows?.[0]) return toApiRow("exam_attempts", rows[0]);
    // Refused: say why (an extra call only on this path), so the page needs no reads of its own before starting.
    const why = await c.one<Record<string, number>>(
      `SELECT ${readable.sql} AS readable, EXISTS (SELECT 1 FROM exam_session_questions WHERE session_id = es.id) AS questions,
              ${NOW} >= es.opens_at AND ${NOW} <= es.closes_at AS open, ${cleared.sql} AS cleared, ${slot.sql} AS slot
       FROM exam_sessions es JOIN students s ON s.profile_id = ? WHERE es.id = ?`,
      ...readable.params, ...cleared.params, ...slot.params, c.who.uid, session);
    const refused = !why?.readable ? "denied" : !why.questions ? "no_questions" : !why.open ? "closed" : !why.cleared ? "need_code" : !why.slot ? "no_attempts" : "denied";
    return { refused };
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
        const [, now] = await c.write([
          { sql: `UPDATE exam_attempts SET holder_session = ?, holder_seen_at = ${NOW}, updated_at = ${NOW} WHERE id = ? AND (holder_session IS NULL OR holder_session IS ?)`, params: [me, a!.id, me] },
          { sql: `SELECT holder_session FROM exam_attempts WHERE id = ?`, params: [a!.id] },
        ]);
        if (now?.[0]?.holder_session === me) return "ok";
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
          { sql: `UPDATE exam_attempts SET takeover_session = ?, takeover_requested_at = ${NOW}, updated_at = ${NOW} WHERE id = ?`, params: [me, a!.id] },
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
      { sql: `UPDATE exam_attempts SET holder_session = takeover_session, holder_seen_at = ${NOW}, updated_at = ${NOW}, takeover_session = NULL, takeover_requested_at = NULL WHERE id = ? AND takeover_session = ?`, params: [a!.id, a!.takeover_session] },
      logEvent(c, a!.session_id, a!.id, a!.student_id, "takeover_approved"),
    ]);
    return null;
  },

  async save_exam_answers(c) {
    const attempt = uuid(c, "p_attempt_id");
    await checkWritable(c, attempt);
    await c.write(answerStatements(attempt, c.args.p_answers));
    return null;
  },

  /** Submit: store the last answers, close the attempt, grade it, put the score in the gradebook. One transaction. */
  async submit_exam_attempt(c) {
    const attempt = uuid(c, "p_attempt_id");
    await checkWritable(c, attempt);
    // the gradebook rows depend only on the attempt, not on its score (the score is read inside the batch), so they can be planned first
    const book = await gradebookStatements(c, attempt);
    await c.write([
      ...answerStatements(attempt, c.args.p_answers),
      { sql: `UPDATE exam_attempts SET status = 'submitted', submitted_at = ${NOW}, updated_at = ${NOW} WHERE id = ? AND status = 'in_progress'`, params: [attempt] },
      ...gradeStatements(attempt),
      ...book,
    ]);
    return null;
  },

  /** A teacher types the score of a student who did not sit the exam on the system. Replaces an earlier manual entry. */
  async set_exam_attempt_manual_score(c) {
    const session = uuid(c, "p_session_id"), student = uuid(c, "p_student_id");
    const s = await manualEntryChecks(c, session, student, "ไม่มีสิทธิ์กรอกคะแนนห้องสอบนี้");
    const note = typeof c.args.p_note === "string" ? c.args.p_note.trim() : "";
    if (!note) fail("กรุณาระบุเหตุผล");
    const score = c.args.p_score as number;
    if (typeof score !== "number" || score < 0 || score > s.max || Number(score.toFixed(2)) !== score) fail(`คะแนนต้องอยู่ระหว่าง 0 ถึง ${s.max.toFixed(2)} (ทศนิยมไม่เกิน 2 ตำแหน่ง)`);
    if (!(await inRoom(c, session, student))) fail("นักเรียนไม่ได้อยู่ในห้องสอบนี้");
    const existing = await c.one<{ id: string }>(`SELECT id FROM exam_attempts WHERE session_id = ? AND student_id = ? AND is_manual`, session, student);
    const id = existing?.id ?? crypto.randomUUID();
    const book = await gradebookStatements(c, id, { session_id: session, student_id: student });
    await c.write([
      ...(await closeOpenRounds(c, session, student)),
      MANUAL_ON,
      existing
        ? { sql: `UPDATE exam_attempts SET score = ?, manual_note = ?, manual_by = ?, submitted_at = ${NOW}, is_scan = 0, scan_extra = NULL, updated_at = ${NOW} WHERE id = ?`, params: [score, note, c.who.uid, id] }
        : { sql: `INSERT INTO exam_attempts (id, session_id, student_id, attempt_no, status, started_at, submitted_at, score, is_manual, manual_note, manual_by) VALUES (?, ?, ?, 0, 'submitted', ${NOW}, ${NOW}, ?, 1, ?, ?)`, params: [id, session, student, score, note, c.who.uid] },
      ...(existing ? [{ sql: `DELETE FROM exam_attempt_answers WHERE attempt_id = ?`, params: [id] } as Sql] : []),
      MANUAL_OFF,
      ...book,
    ]);
    return syncResult(c, session, student, score, s.sync);
  },

  /** Bubble-sheet scan: the choices read from the paper (+ extra points for the written questions) become the student's result. */
  async save_exam_scan(c) {
    const session = uuid(c, "p_session_id"), student = uuid(c, "p_student_id");
    const s = await manualEntryChecks(c, session, student, "ไม่มีสิทธิ์บันทึกผลห้องสอบนี้");
    const ans = c.args.p_answers;
    if (!Array.isArray(ans) || ans.length > 200) fail("ข้อมูลคำตอบไม่ถูกต้อง");
    if (!(await inRoom(c, session, student))) fail("นักเรียนไม่ได้อยู่ในห้องสอบนี้");
    const list = ans as { question_id?: string | null; choice_id?: string | null }[];
    // every answer: a bubbled (non short-answer) question of this room, a choice of that question if any, each question once
    const bad = list.some((x) => !x?.question_id) || new Set(list.map((x) => x.question_id)).size !== list.length;
    if (!bad) {
      const ok = await c.all<{ question_id: string }>(
        `SELECT esq.question_id FROM exam_session_questions esq JOIN exam_questions q ON q.id = esq.question_id WHERE esq.session_id = ? AND q.question_type <> 'short_answer' AND esq.question_id IN (SELECT value FROM json_each(?))`,
        session, JSON.stringify(list.map((x) => x.question_id)));
      const okSet = new Set(ok.map((r) => r.question_id));
      const withChoice = list.filter((x) => x.choice_id);
      const goodChoices = withChoice.length
        ? await c.all<{ id: string; question_id: string }>(`SELECT id, question_id FROM exam_question_choices WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(withChoice.map((x) => x.choice_id)))
        : [];
      const choiceOk = new Set(goodChoices.map((r) => `${r.id}|${r.question_id}`));
      if (list.some((x) => !okSet.has(x.question_id!)) || withChoice.some((x) => !choiceOk.has(`${x.choice_id}|${x.question_id}`))) fail("คำตอบไม่ตรงกับข้อสอบของห้องนี้");
    } else fail("คำตอบไม่ตรงกับข้อสอบของห้องนี้");
    const extraMax = (await c.one<{ m: number }>(`SELECT COALESCE(SUM(esq.points), 0) AS m FROM exam_session_questions esq JOIN exam_questions q ON q.id = esq.question_id WHERE esq.session_id = ? AND q.question_type = 'short_answer'`, session))!.m;
    const extra = typeof c.args.p_extra === "number" ? c.args.p_extra : 0;
    if (extra < 0 || extra > extraMax || Number(extra.toFixed(2)) !== extra) fail(`คะแนนข้อเติมคำตอบต้องอยู่ระหว่าง 0 ถึง ${extraMax.toFixed(2)}`);

    const existing = await c.one<{ id: string }>(`SELECT id FROM exam_attempts WHERE session_id = ? AND student_id = ? AND is_manual`, session, student);
    const id = existing?.id ?? crypto.randomUUID();
    const book = await gradebookStatements(c, id, { session_id: session, student_id: student });
    await c.write([
      ...(await closeOpenRounds(c, session, student)),
      MANUAL_ON,
      existing
        ? { sql: `UPDATE exam_attempts SET is_scan = 1, scan_extra = ?, manual_note = 'สแกนกระดาษคำตอบ', manual_by = ?, submitted_at = ${NOW}, updated_at = ${NOW} WHERE id = ?`, params: [extra, c.who.uid, id] }
        : { sql: `INSERT INTO exam_attempts (id, session_id, student_id, attempt_no, status, started_at, submitted_at, score, is_manual, manual_note, manual_by, is_scan, scan_extra) VALUES (?, ?, ?, 0, 'submitted', ${NOW}, ${NOW}, 0, 1, 'สแกนกระดาษคำตอบ', ?, 1, ?)`, params: [id, session, student, c.who.uid, extra] },
      MANUAL_OFF,
      { sql: `DELETE FROM exam_attempt_answers WHERE attempt_id = ?`, params: [id] },
      { sql: `INSERT INTO exam_attempt_answers (attempt_id, question_id, choice_id) SELECT ?, json_extract(j.value, '$.question_id'), json_extract(j.value, '$.choice_id') FROM json_each(?) j WHERE json_extract(j.value, '$.choice_id') IS NOT NULL`, params: [id, JSON.stringify(list)] },
      { sql: `UPDATE exam_attempt_answers SET is_correct = EXISTS (SELECT 1 FROM exam_question_choices c WHERE c.id = exam_attempt_answers.choice_id AND c.is_correct) WHERE attempt_id = ?`, params: [id] },
      { sql: `UPDATE exam_attempt_answers SET points_awarded = CASE WHEN exam_attempt_answers.is_correct THEN esq.points ELSE 0 END FROM exam_session_questions esq WHERE esq.session_id = ? AND esq.question_id = exam_attempt_answers.question_id AND exam_attempt_answers.attempt_id = ?`, params: [session, id] },
      { sql: `UPDATE exam_attempts SET score = round((SELECT COALESCE(SUM(points_awarded), 0) FROM exam_attempt_answers WHERE attempt_id = ?1) + ?2, 2), updated_at = ${NOW} WHERE id = ?1`, params: [id, extra] },
      ...book,
    ]);
    const total = (await c.one<{ score: number }>(`SELECT score FROM exam_attempts WHERE id = ?`, id))!.score;
    return syncResult(c, session, student, total, s.sync);
  },

  /** Extra attempt for students who used all of theirs (and have none running). Returns how many were granted. */
  async grant_exam_retake(c) {
    const session = uuid(c, "p_session_id");
    const h = c.helper("can_write_exam_session", session);
    if (!(await c.one<{ v: number }>(`SELECT ${h.sql} AS v`, ...h.params))?.v) fail("ไม่มีสิทธิ์");
    const ids = Array.isArray(c.args.p_student_ids) ? (c.args.p_student_ids as string[]) : [];
    let n = 0;
    for (const sid of [...new Set(ids)]) {
      const f = c.helper("exam_attempt_slot_free", session, sid);
      const ok = await c.one<{ v: number }>(
        `SELECT (NOT EXISTS (SELECT 1 FROM exam_attempts a WHERE a.session_id = ?1 AND a.student_id = ?2 AND a.status = 'in_progress')
                 AND EXISTS (SELECT 1 FROM exam_attempts a WHERE a.session_id = ?1 AND a.student_id = ?2)
                 AND NOT COALESCE(${f.sql}, 0)) AS v FROM exam_sessions WHERE id = ?1`, session, sid, ...f.params);
      if (!ok?.v) continue;
      await c.write([{ sql: `INSERT INTO exam_attempt_grants (session_id, student_id, extra) VALUES (?, ?, 1) ON CONFLICT (session_id, student_id) DO UPDATE SET extra = extra + 1, updated_at = ${NOW}`, params: [session, sid] }]);
      n++;
    }
    return n;
  },

  /** The answer key of a submitted attempt, once the teacher released the review (the student, or a guardian of the student). */
  async exam_review_key(c) {
    const a = await c.one<{ id: string; question_order: string }>(
      `SELECT ea.id, ea.question_order FROM exam_attempts ea WHERE ea.id = ? AND ea.status = 'submitted'
         AND EXISTS (SELECT 1 FROM exam_sessions es WHERE es.id = ea.session_id AND es.review_released)
         AND (ea.student_id IN (SELECT id FROM students WHERE profile_id = ?) OR ea.student_id IN (SELECT student_id FROM guardianships WHERE parent_id = ?))`,
      uuid(c, "p_attempt"), c.who.uid, c.who.uid);
    if (!a) fail("ไม่มีสิทธิ์ดูเฉลย");
    const qs = await c.all<{ id: string; correct_answer: string | null }>(`SELECT q.id, q.correct_answer FROM exam_questions q WHERE q.id IN (SELECT value FROM json_each(?))`, a!.question_order);
    const choices = await c.all<{ id: string; question_id: string }>(`SELECT c.id, c.question_id FROM exam_question_choices c WHERE c.is_correct AND c.question_id IN (SELECT value FROM json_each(?))`, a!.question_order);
    return qs.map((q) => ({ question_id: q.id, correct_answer: q.correct_answer, correct_choice_ids: choices.filter((x) => x.question_id === q.id).map((x) => x.id) }));
  },
};
