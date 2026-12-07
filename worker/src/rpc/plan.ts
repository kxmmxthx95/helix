import type { Sql } from "../api/compile";
import { NOW, fail } from "./common";
import type { Ctx, Rpc } from "./index";

/** Teaching-plan RPCs: linking classes that share one lesson plan, and handing a teacher's classes to someone else. */

const touch = `updated_at = ${NOW}`;
const uuid = (c: Ctx, k: string) => String(c.args[k] ?? "");
async function yes(c: Ctx, name: string, ...args: unknown[]) {
  const h = c.helper(name, ...args);
  return !!(await c.one<{ v: number }>(`SELECT ${h.sql} AS v`, ...h.params))?.v;
}
const isoDow = (date: string) => ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
const groupOfOne: Sql = {
  sql: `UPDATE teaching_assignments SET plan_group_id = NULL, ${touch} WHERE plan_group_id IN (SELECT plan_group_id FROM teaching_assignments WHERE plan_group_id IS NOT NULL GROUP BY 1 HAVING COUNT(*) = 1)`,
  params: [],
};

/**
 * copy_plan_to_group: the source's planned slots (with topics) are copied into the target's empty slots. Whatever the target cannot take (no period
 * in its timetable, taught or filled slot, a topic that is not in its subject's plan, a locked term) is counted as skipped, never an error:
 * every try is its own transaction, as each was its own sub-transaction in plpgsql.
 */
async function copyPlan(c: Ctx, source: string, targets: string[]): Promise<{ copied: number; skipped: number }> {
  if (!(await c.one(`SELECT 1 AS v FROM teaching_assignments WHERE id = ?`, source))) fail("assignment not found");
  let copied = 0, skipped = 0;
  for (const t of targets) {
    if (t === source || !(await c.one(`SELECT 1 AS v FROM teaching_assignments WHERE id = ?`, t))) fail(`invalid target assignment ${t}`);
    const slots = await c.all<{ id: string; slot_date: string; period_no: number; n: number }>(
      `SELECT sl.id, sl.slot_date, sl.period_no, (SELECT COUNT(*) FROM teaching_plan_slot_topics x WHERE x.slot_id = sl.id) AS n FROM teaching_plan_slots sl
       WHERE sl.teaching_assignment_id = ? AND EXISTS (SELECT 1 FROM teaching_plan_slot_topics x WHERE x.slot_id = sl.id) ORDER BY sl.slot_date, sl.period_no`, source);
    for (const s of slots) {
      const mine = await c.one<{ id: string; busy: number }>(
        `SELECT y.id, (y.completed_at IS NOT NULL OR EXISTS (SELECT 1 FROM teaching_plan_slot_topics z WHERE z.slot_id = y.id)) AS busy FROM teaching_plan_slots y WHERE y.teaching_assignment_id = ? AND y.slot_date = ? AND y.period_no = ?`, t, s.slot_date, s.period_no);
      const hasPeriod = await c.one(`SELECT 1 AS v FROM schedule_entries se WHERE se.teaching_assignment_id = ? AND se.period_no = ? AND se.day_of_week = ? AND EXISTS (SELECT 1 FROM timetable_entry_spans sp WHERE sp.entry_id = se.id AND sp.valid_from <= ? AND (sp.valid_until IS NULL OR ? < sp.valid_until))`, t, s.period_no, isoDow(s.slot_date), s.slot_date, s.slot_date);
      if (!hasPeriod || (mine && mine.busy)) { skipped += s.n; continue; }
      const topics = await c.all<{ topic_id: string; position: number }>(`SELECT topic_id, position FROM teaching_plan_slot_topics WHERE slot_id = ? ORDER BY position`, s.id);
      const slotId = mine?.id ?? crypto.randomUUID();
      const insSlot: Sql[] = mine ? [] : [{ sql: `INSERT INTO teaching_plan_slots (id, teaching_assignment_id, slot_date, period_no) VALUES (?, ?, ?, ?)`, params: [slotId, t, s.slot_date, s.period_no] }];
      let ok = 0;
      try {
        // the whole slot at once; if any topic is refused, redo it topic by topic
        await c.write([...insSlot, ...topics.map((x) => ({ sql: `INSERT INTO teaching_plan_slot_topics (slot_id, topic_id, position) VALUES (?, ?, ?)`, params: [slotId, x.topic_id, x.position] }))]);
        ok = topics.length;
      } catch {
        try {
          if (insSlot.length) await c.write(insSlot);
          for (const x of topics) {
            try { await c.write([{ sql: `INSERT INTO teaching_plan_slot_topics (slot_id, topic_id, position) VALUES (?, ?, ?)`, params: [slotId, x.topic_id, x.position] }]); ok++; } catch { /* topic not valid for the target */ }
          }
          if (ok === 0 && insSlot.length) await c.write([{ sql: `DELETE FROM teaching_plan_slots WHERE id = ?`, params: [slotId] }]);
        } catch { ok = 0; /* the slot itself was refused (locked term …) */ }
      }
      copied += ok; skipped += s.n - ok;
    }
  }
  return { copied, skipped };
}

export const plan: Record<string, Rpc> = {
  /** The caller's class and the classes listed in p_mates now share one lesson plan (the first copies its plan into the new ones). */
  async set_plan_link(c) {
    const srcId = uuid(c, "p_assignment");
    const src = await c.one<{ id: string; teacher_id: string | null; subject_id: string; classroom_id: string; academic_year: number; term: number | null; plan_group_id: string | null }>(`SELECT id, teacher_id, subject_id, classroom_id, academic_year, term, plan_group_id FROM teaching_assignments WHERE id = ?`, srcId);
    if (!src || src.teacher_id !== c.who.uid) fail("not your assignment");
    const gid = src!.plan_group_id ?? crypto.randomUUID();
    const g = (await c.one<{ gid: string; dept: string }>(`SELECT gl.id AS gid, gl.department_id AS dept FROM classrooms c JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE c.id = ?`, src!.classroom_id))!;
    const mates = Array.isArray(c.args.p_mates) ? (c.args.p_mates as string[]) : [];
    const added: string[] = [];
    for (const m of mates) {
      const a = await c.one<{ teacher_id: string | null; academic_year: number; term: number | null; classroom_id: string; subject_id: string; plan_group_id: string | null }>(`SELECT teacher_id, academic_year, term, classroom_id, subject_id, plan_group_id FROM teaching_assignments WHERE id = ?`, m);
      const sameGrade = a && (await c.one(`SELECT 1 AS v FROM classrooms WHERE id = ? AND grade_level_id = ?`, a.classroom_id, g.gid));
      const samePlanSubject = a && (await c.one(
        `SELECT 1 AS v FROM plan_subjects ps, subjects s1, subjects s2 WHERE ps.department_id = ? AND s1.id = ? AND s2.id = ?
           AND substr(trim(s1.name_th), 1, length(trim(ps.name))) = trim(ps.name) AND substr(trim(s2.name_th), 1, length(trim(ps.name))) = trim(ps.name)`, g.dept, src!.subject_id, a.subject_id));
      if (!a || m === srcId || a.teacher_id !== c.who.uid || a.academic_year !== src!.academic_year || a.term !== src!.term || !sameGrade || !samePlanSubject) fail(`cannot link assignment ${m}`);
      if (a!.plan_group_id !== src!.plan_group_id || src!.plan_group_id === null) added.push(m);
    }
    const r = added.length ? await copyPlan(c, srcId, added) : { copied: 0, skipped: 0 };
    const keep = JSON.stringify([...mates, srcId]);
    // Score items (see triggers-score-link.sql): an empty new class gets the source's items and ratio; one that already has items keeps them and only pairs same kind+label.
    // The ratio is copied before the group update below so the settings-mirror trigger does not fire on it.
    const scoreSync: Sql[] = [{ sql: `UPDATE score_items SET mirror_key = id WHERE teaching_assignment_id = ? AND mirror_key IS NULL`, params: [srcId] }];
    for (const m of added) {
      const empty = `NOT EXISTS (SELECT 1 FROM score_items WHERE teaching_assignment_id = ?)`;
      scoreSync.push(
        { sql: `UPDATE teaching_assignments SET score_collect_pct = (SELECT score_collect_pct FROM teaching_assignments WHERE id = ?), score_exam_pct = (SELECT score_exam_pct FROM teaching_assignments WHERE id = ?), split_exam_items = (SELECT split_exam_items FROM teaching_assignments WHERE id = ?), ${touch} WHERE id = ? AND ${empty}`, params: [srcId, srcId, srcId, m, m] },
        { sql: `INSERT INTO score_items (teaching_assignment_id, kind, label, max_score, description, due_date, publish_at, requires_submission, mirror_key) SELECT ?, kind, label, max_score, description, due_date, publish_at, requires_submission, mirror_key FROM score_items WHERE teaching_assignment_id = ? AND ${empty}`, params: [m, srcId, m] },
        { sql: `UPDATE score_items SET mirror_key = (SELECT s.mirror_key FROM score_items s WHERE s.teaching_assignment_id = ? AND s.kind = score_items.kind AND s.label = score_items.label LIMIT 1) WHERE teaching_assignment_id = ? AND mirror_key IS NULL`, params: [srcId, m] },
      );
    }
    await c.write([
      ...scoreSync,
      { sql: `UPDATE teaching_assignments SET plan_group_id = ?, ${touch} WHERE id IN (SELECT value FROM json_each(?))`, params: [gid, keep] },
      { sql: `UPDATE teaching_assignments SET plan_group_id = NULL, ${touch} WHERE plan_group_id = ? AND id NOT IN (SELECT value FROM json_each(?))`, params: [gid, keep] },
      groupOfOne,
    ]);
    return [{ copied: r.copied, skipped: r.skipped }];
  },

  /** A teacher leaves: their classes (with the topic sets and exam sessions that belong to them) move to the receivers named per class. */
  async handover_teaching_assignments(c) {
    if (!(await yes(c, "can_manage"))) fail("ไม่มีสิทธิ์ส่งต่อภาระงาน");
    const today = new Date().toISOString().slice(0, 10);
    const effective = typeof c.args.p_effective === "string" ? c.args.p_effective : today;
    if (!effective || effective > today) fail("วันที่มีผลต้องไม่เกินวันนี้");
    const items = c.args.p_items;
    if (!Array.isArray(items) || items.length === 0) fail("ไม่มีรายการให้ส่งต่อ");
    const moved: { aid: string; old_t: string; new_t: string }[] = [];
    for (const it of items as { assignment_id?: string; to_teacher?: string }[]) {
      const aid = String(it?.assignment_id ?? ""), tid: string | null = it?.to_teacher ?? null;
      const ta = await c.one<{ teacher_id: string | null }>(`SELECT teacher_id FROM teaching_assignments WHERE id = ?`, aid);
      if (!ta) fail("ไม่พบภาระงาน");
      if (ta!.teacher_id === null) fail("ภาระงานนี้ไม่มีครูผู้สอน");
      if (!(await yes(c, "can_write_teaching_assignment", aid))) fail("ไม่มีสิทธิ์ส่งต่อภาระงานนี้");
      if (!tid || tid === ta!.teacher_id) fail("เลือกครูผู้รับที่ไม่ใช่ครูเดิม");
      if (!(await c.one(`SELECT 1 AS v FROM profiles WHERE id = ? AND is_active`, tid))) fail("ครูผู้รับไม่ได้อยู่ในสถานะใช้งาน");
      if (await c.one(`SELECT 1 AS v FROM teaching_assignment_teachers WHERE assignment_id = ? AND from_date > ?`, aid, effective)) fail("วันที่มีผลต้องไม่ก่อนการส่งต่อครั้งก่อนของภาระงานนี้");
      moved.push({ aid, old_t: ta!.teacher_id as string, new_t: tid as string });
    }
    const m = JSON.stringify(moved);
    const flag = (on: boolean): Sql => ({ sql: `UPDATE _ctx SET settings = json_set(COALESCE(settings, '{}'), '$."helix.handover_date"', ?, '$."helix.handover"', ?)`, params: [on ? effective : "", on ? "1" : ""] });
    const MOVED = `SELECT json_extract(value, '$.aid') AS aid, json_extract(value, '$.old_t') AS old_t, json_extract(value, '$.new_t') AS new_t FROM json_each(?)`;
    let res: Record<string, unknown>[][];
    try {
      res = await c.write([
        flag(true),
        ...moved.flatMap((x): Sql[] => [
          { sql: `UPDATE teaching_assignments SET teacher_id = ?, ${touch} WHERE id = ?`, params: [x.new_t, x.aid] },
          { sql: `UPDATE exam_topic_sets SET teacher_id = ?, ${touch} WHERE teaching_assignment_id = ? RETURNING id`, params: [x.new_t, x.aid] },
        ]),
        // plan groups: rows of a group that no longer share one teacher are unlinked on the rows that moved; then groups of one dissolve
        { sql: `UPDATE teaching_assignments SET plan_group_id = NULL, ${touch} WHERE id IN (SELECT aid FROM (${MOVED}))
                AND plan_group_id IN (SELECT plan_group_id FROM teaching_assignments WHERE plan_group_id IN (SELECT plan_group_id FROM teaching_assignments WHERE id IN (SELECT aid FROM (${MOVED}))) GROUP BY plan_group_id HAVING COUNT(DISTINCT teacher_id) > 1) RETURNING id`, params: [m, m] },
        groupOfOne,
        // exam sessions follow when every room/set of the session goes to the same receiver
        { sql: `UPDATE exam_sessions SET teacher_id = v.new_t, ${touch} FROM (
                  WITH m AS (${MOVED}),
                  inv AS (SELECT es.id AS sid, es.teacher_id AS owner, r.aid FROM exam_sessions es JOIN (
                            SELECT session_id, teaching_assignment_id AS aid FROM exam_session_targets
                            UNION SELECT ess.session_id, ts.teaching_assignment_id FROM exam_session_sets ess JOIN exam_topic_sets ts ON ts.id = ess.topic_set_id WHERE ts.teaching_assignment_id IS NOT NULL) r ON r.session_id = es.id
                          WHERE es.teacher_id IN (SELECT old_t FROM m))
                  SELECT inv.sid, MIN(m.new_t) AS new_t FROM inv LEFT JOIN m ON m.aid = inv.aid AND m.old_t = inv.owner GROUP BY inv.sid HAVING MIN(m.aid IS NOT NULL) = 1 AND COUNT(DISTINCT m.new_t) = 1) v
                WHERE exam_sessions.id = v.sid RETURNING exam_sessions.id`, params: [m] },
        { sql: `WITH m AS (${MOVED}), inv AS (SELECT es.id AS sid, es.teacher_id AS owner, r.aid FROM exam_sessions es JOIN (
                  SELECT session_id, teaching_assignment_id AS aid FROM exam_session_targets
                  UNION SELECT ess.session_id, ts.teaching_assignment_id FROM exam_session_sets ess JOIN exam_topic_sets ts ON ts.id = ess.topic_set_id WHERE ts.teaching_assignment_id IS NOT NULL) r ON r.session_id = es.id
                  WHERE es.teacher_id IN (SELECT new_t FROM m) OR es.teacher_id IN (SELECT old_t FROM m))
                SELECT COUNT(*) AS n FROM (SELECT inv.sid FROM inv LEFT JOIN m ON m.aid = inv.aid AND m.old_t = inv.owner WHERE inv.owner IN (SELECT old_t FROM m) GROUP BY inv.sid HAVING NOT (MIN(m.aid IS NOT NULL) = 1 AND COUNT(DISTINCT m.new_t) = 1))`, params: [m] },
        flag(false),
      ]);
    } catch (e: any) {
      if (e?.code === "23505") fail("ครูผู้รับสอนวิชา/ห้องนี้อยู่แล้ว เลือกครูผู้รับคนอื่น");
      throw e;
    }
    // result order: flag, (teacher update, topic sets) per item, unlink, group-of-one, sessions moved, sessions left, flag
    const at = (i: number) => res[i] ?? [];
    const n = moved.length;
    let sets = 0;
    for (let i = 0; i < n; i++) sets += at(2 + 2 * i).length;
    return { moved: n, topic_sets: sets, sessions_moved: at(1 + 2 * n + 2).length, sessions_left: Number((at(1 + 2 * n + 3)[0] as { n?: number } | undefined)?.n ?? 0), plans_unlinked: at(1 + 2 * n).length };
  },
};
