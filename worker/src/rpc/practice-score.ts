import type { Sql } from "../api/compile";
import { toApiRow } from "../api/convert";
import { NOW, fail } from "./common";
import type { Ctx, Rpc } from "./index";

/**
 * Practice score mode (โหมดเก็บคะแนน). A config = one practice set scored for one teaching assignment; its score_item is the gradebook column.
 * Teachers manage configs from the gradebook (practice_score_save / _copy / _delete / _list); students see their room's configs (practice_score_mine)
 * and start a scored attempt (practice_score_start: window, attempts per day, random draw). The gradebook score is the best attempt's share of its
 * max, times the item's max (best_syncs / practice_score_sync, called by submit_practice_attempt).
 */

const s = (c: Ctx, k: string) => String(c.args[k] ?? "");
const int = (c: Ctx, k: string, min: number, max: number, msg: string) => {
  const n = Number(c.args[k]);
  return Number.isInteger(n) && n >= min && n <= max ? n : fail(msg);
};
const ts = (c: Ctx, k: string): string | null => {
  const v = c.args[k];
  if (v == null || v === "") return null;
  const d = new Date(String(v));
  return Number.isNaN(d.getTime()) ? fail("เวลาไม่ถูกต้อง") : d.toISOString();
};
const yes = async (c: Ctx, name: string, ...args: unknown[]) => {
  const h = c.helper(name, ...args);
  return !!(await c.one<{ v: number }>(`SELECT ${h.sql} AS v`, ...h.params))?.v;
};
const uuid = () => crypto.randomUUID();

/** Bangkok calendar day of a UTC ISO text column. */
const BKK_DAY = (col: string) => `date(${col}, '+7 hours')`;

/** An optional integer arg: absent/empty = null. */
const optInt = (c: Ctx, k: string, min: number, max: number, msg: string) => (c.args[k] == null || c.args[k] === "" ? null : int(c, k, min, max, msg));

/**
 * Submits every timed scored attempt past its deadline (the answers saved so far count) and refreshes the gradebook. Lazy: there is no cron, so it runs
 * whenever someone looks (the student's list, a start, the teacher's list/sheet, an answer being saved). Narrow it with one of the options.
 */
export async function finalizeExpired(c: Ctx, o: { configId?: string; assignmentId?: string; studentId?: string; attemptId?: string }): Promise<void> {
  const due = await c.all<{ id: string; config_id: string; student_id: string }>(
    `SELECT a.id, a.config_id, a.student_id FROM practice_attempts a
      WHERE a.status = 'in_progress' AND a.config_id IS NOT NULL AND a.expires_at IS NOT NULL AND a.expires_at <= ${NOW}
        AND (?1 IS NULL OR a.config_id = ?1) AND (?2 IS NULL OR a.student_id = ?2) AND (?3 IS NULL OR a.id = ?3)
        AND (?4 IS NULL OR a.config_id IN (SELECT id FROM practice_score_configs WHERE teaching_assignment_id = ?4))`,
    o.configId ?? null, o.studentId ?? null, o.attemptId ?? null, o.assignmentId ?? null);
  for (const a of due) {
    await c.write([
      { sql: `UPDATE practice_attempts SET status = 'submitted', submitted_at = expires_at, updated_at = ${NOW} WHERE id = ? AND status = 'in_progress'`, params: [a.id] },
      ...(await syncStatements(c, a.config_id, a.student_id)),
    ]);
  }
}

/** The best submitted attempt per student, as a share of its max, written into the gradebook item (skipped when the term is locked). */
export async function syncStatements(c: Ctx, configId: string, studentId?: string): Promise<Sql[]> {
  const cfg = await c.one<{ ta: string }>(`SELECT teaching_assignment_id AS ta FROM practice_score_configs WHERE id = ?`, configId);
  if (!cfg) return [];
  const open = await c.one<{ ok: number }>(
    `SELECT COUNT(*) > 0 AND COUNT(*) FILTER (WHERE t.status IN ('locked', 'archived')) = 0 AS ok FROM teaching_assignments ta JOIN classrooms cl ON cl.id = ta.classroom_id
       JOIN grade_levels gl ON gl.id = cl.grade_level_id JOIN academic_terms t ON t.department_id = gl.department_id AND t.academic_year = ta.academic_year
        AND (ta.term IS NULL OR t.term_type = CASE ta.term WHEN 1 THEN 'term1' ELSE 'term2' END) WHERE ta.id = ?`, cfg.ta);
  if (!open?.ok) return [];
  return [{
    sql: `INSERT INTO student_item_scores (score_item_id, student_id, score)
          SELECT cfg.score_item_id, a.student_id, round(MAX(COALESCE(a.score, 0) * 1.0 / a.max_score) * si.max_score, 2)
            FROM practice_attempts a JOIN practice_score_configs cfg ON cfg.id = a.config_id JOIN score_items si ON si.id = cfg.score_item_id
           WHERE a.config_id = ?1 AND a.status = 'submitted' AND a.max_score > 0 AND (?2 IS NULL OR a.student_id = ?2)
           GROUP BY a.student_id
          ON CONFLICT (score_item_id, student_id) DO UPDATE SET score = excluded.score, updated_at = ${NOW}`,
    params: [configId, studentId ?? null],
  },
  // Linked subjects of the same room (same students) carry the same practice column paired by mirror_key: the best try also fills the paired items, each at its own max.
  // Other rooms are other students, so the enrolment check leaves them alone (their scores stay per room).
  { sql: MIRROR_SYNC_SQL, params: [configId, studentId ?? null] }];
}

export const MIRROR_SYNC_SQL = `INSERT INTO student_item_scores (score_item_id, student_id, score)
  SELECT tgt.score_item_id, a.student_id, round(MAX(COALESCE(a.score, 0) * 1.0 / a.max_score) * si_t.max_score, 2)
    FROM practice_attempts a
    JOIN practice_score_configs src ON src.id = a.config_id
    JOIN score_items si_s ON si_s.id = src.score_item_id
    JOIN score_items si_t ON si_t.mirror_key = si_s.mirror_key
    JOIN practice_score_configs tgt ON tgt.score_item_id = si_t.id
    JOIN teaching_assignments ta_t ON ta_t.id = tgt.teaching_assignment_id
   WHERE si_s.mirror_key IS NOT NULL AND a.status = 'submitted' AND a.max_score > 0
     AND si_s.mirror_key = (SELECT si.mirror_key FROM practice_score_configs c JOIN score_items si ON si.id = c.score_item_id WHERE c.id = ?1)
     AND (?2 IS NULL OR a.student_id = ?2)
     AND EXISTS (SELECT 1 FROM student_classroom_enrollments e WHERE e.student_id = a.student_id AND e.classroom_id = ta_t.classroom_id AND e.academic_year = ta_t.academic_year)
   GROUP BY tgt.score_item_id, a.student_id
  ON CONFLICT (score_item_id, student_id) DO UPDATE SET score = excluded.score, updated_at = ${NOW}`;

/** Creates (no `id`) or updates a config + its gradebook item. Returns the config id. */
async function saveConfig(c: Ctx, o: { id: string | null; assignment: string; set: string; count: number; opens: string | null; closes: string | null; perDay: number; passPct: number; maxScore: number; duration: number | null }, propagate = true): Promise<string> {
  if (!(await yes(c, "can_write_teaching_assignment", o.assignment))) fail("ไม่มีสิทธิ์ตั้งค่าแบบฝึกหัดของวิชานี้");
  if (!(await yes(c, "teaching_assignment_term_open", o.assignment))) fail("ภาคเรียนนี้ล็อกแล้ว แก้คะแนนไม่ได้");
  if (o.opens && o.closes && o.closes <= o.opens) fail("เวลาปิดต้องหลังเวลาเปิด");
  const set = await c.one<{ label: string | null; pool: number }>(
    `SELECT COALESCE((SELECT name FROM plan_topics WHERE id = ps.topic_id), ps.title) AS label, (SELECT COUNT(*) FROM practice_set_questions WHERE set_id = ps.id) AS pool FROM practice_sets ps WHERE ps.id = ?`, o.set);
  if (!set) fail("ไม่พบชุดแบบฝึกหัด");
  if (o.count > set!.pool) fail(`ชุดนี้มีโจทย์ ${set!.pool} ข้อ ตั้งสุ่มเกินไม่ได้`);
  const label = `แบบฝึกหัด: ${set!.label ?? "ไม่มีชื่อ"}`;
  const existing = await c.one<{ id: string; score_item_id: string }>(
    o.id ? `SELECT id, score_item_id FROM practice_score_configs WHERE id = ?` : `SELECT id, score_item_id FROM practice_score_configs WHERE teaching_assignment_id = ? AND set_id = ?`,
    ...(o.id ? [o.id] : [o.assignment, o.set]));
  if (o.id && !existing) fail("ไม่พบการตั้งค่า");
  const body = [o.count, o.opens, o.closes, o.perDay, o.passPct, o.duration];
  // the gradebook column is the pairing key across linked classes (score_items.mirror_key, see triggers-score-link.sql)
  let key: string;
  if (existing) {
    await c.write([{ sql: `UPDATE score_items SET mirror_key = id WHERE id = ? AND mirror_key IS NULL`, params: [existing.score_item_id] }]);
    key = (await c.one<{ k: string }>(`SELECT mirror_key AS k FROM score_items WHERE id = ?`, existing.score_item_id))!.k;
    const stmts: Sql[] = [
      { sql: `UPDATE practice_score_configs SET question_count = ?, opens_at = ?, closes_at = ?, attempts_per_day = ?, pass_pct = ?, duration_minutes = ?, updated_at = ${NOW} WHERE id = ?`, params: [...body, existing.id] },
      { sql: `UPDATE score_items SET label = ?, max_score = ?, updated_at = ${NOW} WHERE id = ?`, params: [label, o.maxScore, existing.score_item_id] },
      ...(await syncStatements(c, existing.id)), // a new max rescales everyone's best
    ];
    await c.write(stmts);
    if (propagate) await mirrorConfig(c, o, existing.id, key, label);
    return existing.id;
  }
  const id = uuid(), item = uuid();
  await c.write([
    { sql: `INSERT INTO score_items (id, teaching_assignment_id, kind, label, max_score, mirror_key) VALUES (?, ?, 'collect', ?, ?, ?)`, params: [item, o.assignment, label, o.maxScore, item] },
    { sql: `INSERT INTO practice_score_configs (id, teaching_assignment_id, set_id, score_item_id, question_count, opens_at, closes_at, attempts_per_day, pass_pct, duration_minutes, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [id, o.assignment, o.set, item, ...body, c.who.uid] },
  ]);
  if (propagate) await mirrorConfig(c, o, id, item, label);
  return id;
}

/** Linked classes (plan_group_id) get the same config. A class where someone has already tried it is left alone (its rules must not change under the students); its column pairs by `key`. */
async function mirrorConfig(c: Ctx, o: Parameters<typeof saveConfig>[1], srcConfig: string, key: string, label: string): Promise<void> {
  const mates = await c.all<{ id: string }>(`SELECT m.id FROM teaching_assignments a JOIN teaching_assignments m ON m.plan_group_id = a.plan_group_id AND m.id <> a.id WHERE a.id = ? AND a.plan_group_id IS NOT NULL`, o.assignment);
  for (const m of mates) {
    if (!(await yes(c, "teaching_assignment_term_open", m.id))) continue;
    const cfg = await c.one<{ id: string; score_item_id: string }>(`SELECT id, score_item_id FROM practice_score_configs WHERE teaching_assignment_id = ? AND set_id = ?`, m.id, o.set);
    if (cfg) {
      if (await c.one(`SELECT 1 AS v FROM practice_attempts WHERE config_id = ?`, cfg.id)) continue;
      await c.write([
        { sql: `UPDATE practice_score_configs SET question_count = ?, opens_at = ?, closes_at = ?, attempts_per_day = ?, pass_pct = ?, duration_minutes = ?, updated_at = ${NOW} WHERE id = ?`, params: [o.count, o.opens, o.closes, o.perDay, o.passPct, o.duration, cfg.id] },
        { sql: `UPDATE score_items SET label = ?, max_score = ?, mirror_key = COALESCE(mirror_key, ?), updated_at = ${NOW} WHERE id = ?`, params: [label, o.maxScore, key, cfg.score_item_id] },
        ...(await syncStatements(c, cfg.id)),
      ]);
      continue;
    }
    // the class's own column for this key may already exist (backfill, or the item mirror); otherwise make one
    let item = (await c.one<{ id: string }>(`SELECT id FROM score_items WHERE teaching_assignment_id = ? AND mirror_key = ?`, m.id, key))?.id;
    const stmts: Sql[] = [];
    if (!item) {
      item = uuid();
      stmts.push({ sql: `INSERT INTO score_items (id, teaching_assignment_id, kind, label, max_score, mirror_key) VALUES (?, ?, 'collect', ?, ?, ?)`, params: [item, m.id, label, o.maxScore, key] });
    } else stmts.push({ sql: `UPDATE score_items SET label = ?, max_score = ?, updated_at = ${NOW} WHERE id = ?`, params: [label, o.maxScore, item] });
    stmts.push({ sql: `INSERT INTO practice_score_configs (id, teaching_assignment_id, set_id, score_item_id, question_count, opens_at, closes_at, attempts_per_day, pass_pct, duration_minutes, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [uuid(), m.id, o.set, item, o.count, o.opens, o.closes, o.perDay, o.passPct, o.duration, c.who.uid] });
    await c.write(stmts);
  }
}

const readArgs = (c: Ctx) => ({
  count: int(c, "p_question_count", 1, 500, "จำนวนข้อที่สุ่มต้องเป็นจำนวนเต็มตั้งแต่ 1"),
  opens: ts(c, "p_opens_at"),
  closes: ts(c, "p_closes_at"),
  perDay: int(c, "p_attempts_per_day", 1, 50, "จำนวนครั้งต่อวันต้องเป็น 1–50"),
  passPct: int(c, "p_pass_pct", 0, 100, "เกณฑ์ผ่านต้องอยู่ระหว่าง 0–100"),
  duration: optInt(c, "p_duration_minutes", 1, 600, "เวลาทำต้องเป็นจำนวนนาทีตั้งแต่ 1 ถึง 600"),
  maxScore: (() => { const n = Number(c.args.p_max_score); return n > 0 && n <= 1000 ? n : fail("คะแนนเต็มต้องมากกว่า 0"); })(),
});

/** The student row of the caller (a student profile), or null. */
const myStudent = (c: Ctx) => c.one<{ id: string }>(`SELECT id FROM students WHERE profile_id = ?`, c.who.uid);

/** Configs that apply to a student: those of the assignments of their latest classroom enrolment. */
const MINE = `FROM practice_score_configs cfg
  JOIN teaching_assignments ta ON ta.id = cfg.teaching_assignment_id
  JOIN (SELECT classroom_id, academic_year FROM student_classroom_enrollments WHERE student_id = ?1 ORDER BY created_at DESC LIMIT 1) cur
    ON cur.classroom_id = ta.classroom_id AND cur.academic_year = ta.academic_year`;

export const practiceScore: Record<string, Rpc> = {
  async practice_score_save(c) {
    const id = await saveConfig(c, { id: s(c, "p_id") || null, assignment: s(c, "p_assignment_id"), set: s(c, "p_set_id"), ...readArgs(c) });
    return id;
  },

  /** Copies one config's settings to other assignments of the same subject (creating or updating theirs); returns how many were written. */
  async practice_score_copy(c) {
    const src = await c.one<{ set_id: string; question_count: number; opens_at: string | null; closes_at: string | null; attempts_per_day: number; pass_pct: number; duration_minutes: number | null; max_score: number; subject_id: string }>(
      `SELECT cfg.set_id, cfg.question_count, cfg.opens_at, cfg.closes_at, cfg.attempts_per_day, cfg.pass_pct, cfg.duration_minutes, si.max_score, ta.subject_id
         FROM practice_score_configs cfg JOIN score_items si ON si.id = cfg.score_item_id JOIN teaching_assignments ta ON ta.id = cfg.teaching_assignment_id WHERE cfg.id = ?`, s(c, "p_id"));
    if (!src) return fail("ไม่พบการตั้งค่า");
    const targets = Array.isArray(c.args.p_assignment_ids) ? (c.args.p_assignment_ids as unknown[]).map(String) : [];
    let n = 0;
    for (const t of targets) {
      const ta = await c.one<{ subject_id: string }>(`SELECT subject_id FROM teaching_assignments WHERE id = ?`, t);
      if (!ta || ta.subject_id !== src!.subject_id) fail("คัดลอกได้เฉพาะห้องที่สอนวิชาเดียวกัน");
      await saveConfig(c, { id: null, assignment: t, set: src!.set_id, count: src!.question_count, opens: src!.opens_at, closes: src!.closes_at, perDay: src!.attempts_per_day, passPct: src!.pass_pct, maxScore: src!.max_score, duration: src!.duration_minutes });
      n++;
    }
    return n;
  },

  /** Removes the config only; the gradebook column and its scores stay (delete the column from the gradebook to drop them). */
  async practice_score_delete(c) {
    const cfg = await c.one<{ ta: string }>(`SELECT teaching_assignment_id AS ta FROM practice_score_configs WHERE id = ?`, s(c, "p_id"));
    if (!cfg) return null;
    if (!(await yes(c, "can_write_teaching_assignment", cfg.ta))) fail("ไม่มีสิทธิ์ตั้งค่าแบบฝึกหัดของวิชานี้");
    // linked classes lose the same config, unless someone there has already tried it
    await c.write([
      { sql: `DELETE FROM practice_score_configs WHERE id <> ?1 AND set_id = (SELECT set_id FROM practice_score_configs WHERE id = ?1)
                AND teaching_assignment_id IN (SELECT m.id FROM teaching_assignments a JOIN teaching_assignments m ON m.plan_group_id = a.plan_group_id AND m.id <> a.id WHERE a.id = ?2)
                AND NOT EXISTS (SELECT 1 FROM practice_attempts pa WHERE pa.config_id = practice_score_configs.id)`, params: [s(c, "p_id"), cfg.ta] },
      { sql: `DELETE FROM practice_score_configs WHERE id = ?`, params: [s(c, "p_id")] },
    ]);
    return null;
  },

  /** A room's configs for the gradebook tab, with how many students have scored / passed. */
  async practice_score_list(c) {
    const ta = s(c, "p_assignment_id");
    const read = c.helper("can_read_teaching_assignment", ta);
    if (!(await c.one<{ v: number }>(`SELECT ${read.sql} AS v`, ...read.params))?.v) fail("ไม่มีสิทธิ์ดูแบบฝึกหัดของวิชานี้");
    await finalizeExpired(c, { assignmentId: ta });
    return c.all(
      `SELECT cfg.id, cfg.set_id, ps.topic_id, cfg.score_item_id, cfg.question_count, cfg.opens_at, cfg.closes_at, cfg.attempts_per_day, cfg.pass_pct, cfg.duration_minutes, si.max_score,
              COALESCE((SELECT name FROM plan_topics WHERE id = ps.topic_id), ps.title) AS title,
              (SELECT pl.name FROM plan_topics pt JOIN plan_lessons pl ON pl.id = pt.lesson_id WHERE pt.id = ps.topic_id) AS lesson,
              (SELECT COUNT(*) FROM practice_set_questions WHERE set_id = cfg.set_id) AS pool,
              (SELECT COUNT(*) FROM (SELECT a.student_id FROM practice_attempts a WHERE a.config_id = cfg.id AND a.status = 'submitted' GROUP BY a.student_id)) AS done,
              (SELECT COUNT(*) FROM (SELECT a.student_id FROM practice_attempts a WHERE a.config_id = cfg.id AND a.status = 'submitted' AND a.max_score > 0
                 GROUP BY a.student_id HAVING MAX(COALESCE(a.score, 0) * 100.0 / a.max_score) >= cfg.pass_pct)) AS passed
         FROM practice_score_configs cfg JOIN score_items si ON si.id = cfg.score_item_id JOIN practice_sets ps ON ps.id = cfg.set_id
        WHERE cfg.teaching_assignment_id = ? ORDER BY cfg.created_at`, ta);
  },

  /** The caller's saved presets (their own only), newest first. A NULL value is not part of the preset. */
  async practice_score_preset_list(c) {
    return c.all(
      `SELECT id, name, question_count, max_score, attempts_per_day, pass_pct, duration_minutes, opens_at, closes_at FROM practice_score_presets WHERE owner_id = ? ORDER BY updated_at DESC`,
      c.who.uid);
  },

  /** Saves a preset under a name (same name = overwrite). Only the values passed non-null are stored; at least one is required. */
  async practice_score_preset_save(c) {
    const name = s(c, "p_name").trim();
    if (!name || name.length > 40) fail("ชื่อ preset ต้องยาว 1-40 ตัวอักษร");
    const opt = (k: string, min: number, max: number, msg: string) => (c.args[k] == null || c.args[k] === "" ? null : int(c, k, min, max, msg));
    const maxRaw = c.args.p_max_score;
    const maxScore = maxRaw == null || maxRaw === "" ? null : Number(maxRaw);
    if (maxScore !== null && !(maxScore > 0 && maxScore <= 1000)) fail("คะแนนเต็มต้องมากกว่า 0");
    const v = {
      count: opt("p_question_count", 1, 1000, "จำนวนข้อไม่ถูกต้อง"),
      perDay: opt("p_attempts_per_day", 1, 100, "จำนวนครั้งต่อวันไม่ถูกต้อง"),
      pass: opt("p_pass_pct", 0, 100, "เกณฑ์ผ่านต้องอยู่ระหว่าง 0-100"),
      duration: opt("p_duration_minutes", 1, 600, "เวลาทำต้องเป็นจำนวนนาทีตั้งแต่ 1 ถึง 600"),
      opens: ts(c, "p_opens_at"),
      closes: ts(c, "p_closes_at"),
    };
    if (v.opens && v.closes && v.closes <= v.opens) fail("เวลาปิดต้องหลังเวลาเปิด");
    if (v.count === null && maxScore === null && v.perDay === null && v.pass === null && v.duration === null && !v.opens && !v.closes) fail("เลือกอย่างน้อย 1 ค่าที่จะเก็บ");
    const id = crypto.randomUUID();
    await c.write([{
      sql: `INSERT INTO practice_score_presets (id, owner_id, name, question_count, max_score, attempts_per_day, pass_pct, opens_at, closes_at, duration_minutes)
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
            ON CONFLICT (owner_id, name) DO UPDATE SET question_count = excluded.question_count, max_score = excluded.max_score, attempts_per_day = excluded.attempts_per_day,
              pass_pct = excluded.pass_pct, opens_at = excluded.opens_at, closes_at = excluded.closes_at, duration_minutes = excluded.duration_minutes, updated_at = ${NOW}`,
      params: [id, c.who.uid, name, v.count, maxScore, v.perDay, v.pass, v.opens, v.closes, v.duration],
    }]);
    return (await c.one<{ id: string }>(`SELECT id FROM practice_score_presets WHERE owner_id = ? AND name = ?`, c.who.uid, name))!.id;
  },

  async practice_score_preset_delete(c) {
    await c.write([{ sql: `DELETE FROM practice_score_presets WHERE id = ? AND owner_id = ?`, params: [s(c, "p_id"), c.who.uid] }]);
    return null;
  },

  /** Per-student progress on one config, for the gradebook sheet: submitted tries, best share (0–100) and whether a try is still open. Only students with a try appear; the client joins the room roster. */
  async practice_score_students(c) {
    const cfg = await c.one<{ ta: string }>(`SELECT teaching_assignment_id AS ta FROM practice_score_configs WHERE id = ?`, s(c, "p_config_id"));
    if (!cfg) return [];
    const read = c.helper("can_staff_read_teaching_assignment", cfg.ta);
    if (!(await c.one<{ v: number }>(`SELECT ${read.sql} AS v`, ...read.params))?.v) fail("ไม่มีสิทธิ์ดูแบบฝึกหัดของวิชานี้");
    await finalizeExpired(c, { configId: s(c, "p_config_id") });
    return c.all(
      `SELECT a.student_id, SUM(a.status = 'submitted') AS attempts,
              MAX(CASE WHEN a.status = 'submitted' AND a.max_score > 0 THEN COALESCE(a.score, 0) * 100.0 / a.max_score END) AS best_pct,
              MAX(a.status = 'in_progress') AS in_progress
         FROM practice_attempts a WHERE a.config_id = ? GROUP BY a.student_id`, s(c, "p_config_id"));
  },

  /**
   * The caller's own scored sets for the teacher-home report: every set open now or closed within the last 7 days, over the caller's teaching
   * assignments of one year (and term, when given), with how many students of the room have submitted / passed / have a try open.
   */
  async practice_score_overview(c) {
    const year = int(c, "p_academic_year", 2400, 2700, "ปีการศึกษาไม่ถูกต้อง");
    const term = optInt(c, "p_term", 1, 3, "ภาคเรียนไม่ถูกต้อง");
    const mine = await c.all<{ id: string }>(`SELECT id FROM teaching_assignments WHERE teacher_id = ?`, c.who.uid);
    for (const a of mine) await finalizeExpired(c, { assignmentId: a.id });
    return c.all(
      `SELECT cfg.id, cfg.teaching_assignment_id, ta.classroom_id, ta.academic_year, ta.subject_id, cfg.opens_at, cfg.closes_at, cfg.pass_pct, si.max_score,
              COALESCE((SELECT name FROM plan_topics WHERE id = ps.topic_id), ps.title) AS title,
              (SELECT COUNT(DISTINCT e.student_id) FROM student_classroom_enrollments e WHERE e.classroom_id = ta.classroom_id AND e.academic_year = ta.academic_year) AS total,
              (SELECT COUNT(*) FROM (SELECT a.student_id FROM practice_attempts a WHERE a.config_id = cfg.id AND a.status = 'submitted' GROUP BY a.student_id)) AS done,
              (SELECT COUNT(*) FROM (SELECT a.student_id FROM practice_attempts a WHERE a.config_id = cfg.id AND a.status = 'submitted' AND a.max_score > 0
                 GROUP BY a.student_id HAVING MAX(COALESCE(a.score, 0) * 100.0 / a.max_score) >= cfg.pass_pct)) AS passed,
              (SELECT COUNT(DISTINCT a.student_id) FROM practice_attempts a WHERE a.config_id = cfg.id AND a.status = 'in_progress'
                  AND NOT EXISTS (SELECT 1 FROM practice_attempts b WHERE b.config_id = cfg.id AND b.student_id = a.student_id AND b.status = 'submitted')) AS doing
         FROM practice_score_configs cfg
         JOIN teaching_assignments ta ON ta.id = cfg.teaching_assignment_id
         JOIN score_items si ON si.id = cfg.score_item_id
         JOIN practice_sets ps ON ps.id = cfg.set_id
        WHERE ta.teacher_id = ?1 AND ta.academic_year = ?2 AND (?3 IS NULL OR ta.term IS NULL OR ta.term = ?3)
          AND (cfg.opens_at IS NULL OR cfg.opens_at <= ${NOW})
          AND (cfg.closes_at IS NULL OR cfg.closes_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now','-7 days'))`,
      c.who.uid, year, term);
  },

  /** What the caller (a student) can score on: their room's configs with today's usage, the open attempt, and their best. Empty for anyone else (parents). */
  async practice_score_mine(c) {
    const st = await myStudent(c);
    if (!st) return [];
    await finalizeExpired(c, { studentId: st.id });
    return c.all(
      `SELECT cfg.id, cfg.set_id, cfg.question_count, cfg.opens_at, cfg.closes_at, cfg.attempts_per_day, cfg.pass_pct, cfg.duration_minutes,
              (SELECT COUNT(*) FROM practice_attempts a WHERE a.set_id = cfg.set_id AND a.config_id IS NOT NULL AND a.student_id = ?1 AND ${BKK_DAY("a.started_at")} = ${BKK_DAY("strftime('%Y-%m-%dT%H:%M:%fZ','now')")}) AS used_today,
              (SELECT id FROM practice_attempts a WHERE a.set_id = cfg.set_id AND a.config_id IS NOT NULL AND a.student_id = ?1 AND a.status = 'in_progress' LIMIT 1) AS open_attempt_id,
              (SELECT MAX(COALESCE(a.score, 0) * 100.0 / a.max_score) FROM practice_attempts a WHERE a.set_id = cfg.set_id AND a.config_id IS NOT NULL AND a.student_id = ?1 AND a.status = 'submitted' AND a.max_score > 0) AS best_pct
         ${MINE}`, st.id);
  },

  /** Lessons the teachers of a room have hidden from the student แบบฝึกหัด page (gradebook tab switches). */
  async practice_lesson_hidden_list(c) {
    const ta = s(c, "p_assignment_id");
    if (!(await yes(c, "can_read_teaching_assignment", ta))) fail("ไม่มีสิทธิ์ดูแบบฝึกหัดของวิชานี้");
    return c.all(`SELECT h.lesson_id FROM practice_lesson_hidden h JOIN teaching_assignments a ON a.classroom_id = h.classroom_id WHERE a.id = ?`, ta);
  },

  /** Shows or hides one lesson card for the assignment's room. The student list only hides the card; the sets themselves stay reachable. */
  async practice_lesson_set_hidden(c) {
    const ta = s(c, "p_assignment_id");
    if (!(await yes(c, "can_write_teaching_assignment", ta))) fail("ไม่มีสิทธิ์ตั้งค่าแบบฝึกหัดของวิชานี้");
    const room = await c.one<{ classroom_id: string }>(`SELECT classroom_id FROM teaching_assignments WHERE id = ?`, ta);
    if (!room) fail("ไม่พบวิชา");
    const lesson = s(c, "p_lesson_id");
    await c.write([c.args["p_hidden"]
      ? { sql: `INSERT OR IGNORE INTO practice_lesson_hidden (classroom_id, lesson_id, hidden_by) VALUES (?, ?, ?)`, params: [room!.classroom_id, lesson, c.who.uid] }
      : { sql: `DELETE FROM practice_lesson_hidden WHERE classroom_id = ? AND lesson_id = ?`, params: [room!.classroom_id, lesson] }]);
    return null;
  },

  /** Lesson ids hidden in the student's current room. */
  async practice_lesson_hidden_mine(c) {
    const st = await myStudent(c);
    if (!st) return [];
    return c.all(
      `SELECT h.lesson_id FROM practice_lesson_hidden h
        WHERE h.classroom_id = (SELECT classroom_id FROM student_classroom_enrollments WHERE student_id = ? ORDER BY created_at DESC LIMIT 1)`, st.id);
  },

  /**
   * Sets (or, with null, clears) the practice budget: how many of the collect share's points แบบฝึกหัด fills. The shown topics are averaged into it on read.
   * Refused when budget + the other collect items (ใบงาน…) would pass the collect share. Linked classes get the same budget (one whose own items would not fit keeps its value).
   */
  async practice_budget_set(c) {
    const ta = s(c, "p_assignment_id");
    if (!(await yes(c, "can_write_teaching_assignment", ta))) fail("ไม่มีสิทธิ์ตั้งค่าแบบฝึกหัดของวิชานี้");
    const raw = c.args["p_budget"];
    const budget = raw == null || raw === "" ? null : Number(raw);
    if (budget !== null && !(Number.isFinite(budget) && budget > 0 && Math.round(budget * 100) / 100 === budget)) fail("คะแนนเต็มรวมต้องเป็นตัวเลขมากกว่า 0 (ทศนิยมไม่เกิน 2 ตำแหน่ง)");
    const fits = async (id: string): Promise<{ ok: boolean; room: number | null }> => {
      const r = await c.one<{ pct: number | null; other: number }>(
        `SELECT COALESCE(a.score_collect_pct, (SELECT ds.score_collect_pct FROM department_settings ds WHERE ds.department_id = gl.department_id)) AS pct,
                COALESCE((SELECT SUM(si.max_score) FROM score_items si WHERE si.teaching_assignment_id = a.id AND si.kind = 'collect'
                           AND NOT EXISTS (SELECT 1 FROM practice_score_configs cfg WHERE cfg.score_item_id = si.id)), 0) AS other
           FROM teaching_assignments a JOIN classrooms cl ON cl.id = a.classroom_id JOIN grade_levels gl ON gl.id = cl.grade_level_id WHERE a.id = ?`, id);
      if (!r || r.pct == null) return { ok: true, room: null }; // no collect share set: no ceiling
      const room = Math.round((r.pct - r.other) * 100) / 100;
      return { ok: budget === null || budget <= room, room };
    };
    const own = await fits(ta);
    if (!own.ok) fail(`เกินสัดส่วนเก็บ เหลือให้ตั้งได้ ${Math.max(0, own.room ?? 0)} แต้ม`);
    const mates = await c.all<{ id: string }>(`SELECT m.id FROM teaching_assignments a JOIN teaching_assignments m ON m.plan_group_id = a.plan_group_id AND m.id <> a.id WHERE a.id = ? AND a.plan_group_id IS NOT NULL`, ta);
    const ids = [ta];
    for (const m of mates) if ((await fits(m.id)).ok) ids.push(m.id);
    await c.write(ids.map((id) => ({ sql: `UPDATE teaching_assignments SET practice_budget = ?, updated_at = ${NOW} WHERE id = ?`, params: [budget, id] })));
    return null;
  },

  /** Topics hidden from the students of a room (gradebook tab switches). */
  async practice_topic_hidden_list(c) {
    const ta = s(c, "p_assignment_id");
    if (!(await yes(c, "can_read_teaching_assignment", ta))) fail("ไม่มีสิทธิ์ดูแบบฝึกหัดของวิชานี้");
    return c.all(`SELECT h.topic_id FROM practice_topic_hidden h JOIN teaching_assignments a ON a.classroom_id = h.classroom_id WHERE a.id = ?`, ta);
  },

  /** Shows or hides one topic for the assignment's room. Hides the card only; the set stays reachable. */
  async practice_topic_set_hidden(c) {
    const ta = s(c, "p_assignment_id");
    if (!(await yes(c, "can_write_teaching_assignment", ta))) fail("ไม่มีสิทธิ์ตั้งค่าแบบฝึกหัดของวิชานี้");
    const room = await c.one<{ classroom_id: string }>(`SELECT classroom_id FROM teaching_assignments WHERE id = ?`, ta);
    if (!room) fail("ไม่พบวิชา");
    const topic = s(c, "p_topic_id");
    await c.write([c.args["p_hidden"]
      ? { sql: `INSERT OR IGNORE INTO practice_topic_hidden (classroom_id, topic_id, hidden_by) VALUES (?, ?, ?)`, params: [room!.classroom_id, topic, c.who.uid] }
      : { sql: `DELETE FROM practice_topic_hidden WHERE classroom_id = ? AND topic_id = ?`, params: [room!.classroom_id, topic] }]);
    return null;
  },

  /** Topic ids hidden in the student's current room. */
  async practice_topic_hidden_mine(c) {
    const st = await myStudent(c);
    if (!st) return [];
    return c.all(
      `SELECT h.topic_id FROM practice_topic_hidden h
        WHERE h.classroom_id = (SELECT classroom_id FROM student_classroom_enrollments WHERE student_id = ? ORDER BY created_at DESC LIMIT 1)`, st.id);
  },

  /** Starts a scored attempt (or resumes the open one): checks the window and the daily limit, draws the questions. */
  async practice_score_start(c) {
    const st = await myStudent(c);
    if (!st) fail("เมนูนี้สำหรับนักเรียนเท่านั้น");
    const cfg = await c.one<{ id: string; set_id: string; question_count: number; opens_at: string | null; closes_at: string | null; attempts_per_day: number; duration_minutes: number | null }>(
      `SELECT cfg.id, cfg.set_id, cfg.question_count, cfg.opens_at, cfg.closes_at, cfg.attempts_per_day, cfg.duration_minutes ${MINE} WHERE cfg.id = ?2`, st!.id, s(c, "p_config_id"));
    if (!cfg) return fail("ไม่พบแบบฝึกหัดเก็บคะแนนของห้องคุณ");
    await finalizeExpired(c, { configId: cfg!.id, studentId: st!.id }); // a timed-out try is closed (and counts as used) before we look for one to resume
    const now = new Date().toISOString();
    if (cfg!.opens_at && cfg!.opens_at > now) fail("ยังไม่ถึงเวลาเปิดเก็บคะแนน");
    if (cfg!.closes_at && cfg!.closes_at <= now) fail("ปิดเก็บคะแนนแล้ว");
    const open = await c.one(`SELECT * FROM practice_attempts WHERE set_id = ? AND config_id IS NOT NULL AND student_id = ? AND status = 'in_progress'`, cfg!.set_id, st!.id);
    if (open) return toApiRow("practice_attempts", open);
    const pool = await c.all<{ question_id: string; points: number }>(
      `SELECT psq.question_id, q.points FROM practice_set_questions psq JOIN exam_questions q ON q.id = psq.question_id WHERE psq.set_id = ?`, cfg!.set_id);
    if (pool.length === 0) fail("ชุดนี้ยังไม่มีโจทย์");
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [pool[i], pool[j]] = [pool[j]!, pool[i]!]; }
    const drawn = pool.slice(0, cfg!.question_count);
    const id = uuid();
    // start + limit, but never past the window close; frozen on the attempt so a later edit of the limit does not move a running clock
    const byLimit = cfg!.duration_minutes ? new Date(Date.now() + cfg!.duration_minutes * 60_000).toISOString() : null;
    const expires = byLimit && cfg!.closes_at && cfg!.closes_at < byLimit ? cfg!.closes_at : byLimit;
    // the guards ride in the INSERT so two taps cannot both start (D1 has no interactive transactions)
    const [, row] = await c.write([
      { sql: `INSERT INTO practice_attempts (id, set_id, student_id, config_id, question_order, max_score, expires_at)
              SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?8
               WHERE NOT EXISTS (SELECT 1 FROM practice_attempts WHERE set_id = ?2 AND config_id IS NOT NULL AND student_id = ?3 AND status = 'in_progress')
                 AND (SELECT COUNT(*) FROM practice_attempts WHERE set_id = ?2 AND config_id IS NOT NULL AND student_id = ?3 AND ${BKK_DAY("started_at")} = ${BKK_DAY("strftime('%Y-%m-%dT%H:%M:%fZ','now')")}) < ?7`,
        params: [id, cfg!.set_id, st!.id, cfg!.id, JSON.stringify(drawn.map((q) => q.question_id)), drawn.reduce((a, q) => a + q.points, 0), cfg!.attempts_per_day, expires] },
      { sql: `SELECT * FROM practice_attempts WHERE id = ?`, params: [id] },
    ]);
    if (!row?.[0]) fail("ครบจำนวนครั้งต่อวันแล้ว");
    return toApiRow("practice_attempts", row![0]!);
  },
};
