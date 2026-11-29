import type { Sql } from "../api/compile";
import { NOW, fail } from "./common";
import type { Ctx, Rpc } from "./index";

/** Approval of exam topic sets (a teacher's set of topics must be approved by a department head before a session can use it). */

/** _exam_approval_bypass(true/false): lets the row-level guards accept a change of approval_status made by these RPCs. */
const bypass = (on: boolean): Sql => ({ sql: `UPDATE _ctx SET settings = json_set(COALESCE(settings, '{}'), '$."helix.exam_approval"', ?)`, params: [on ? "1" : ""] });
const id = (c: Ctx) => String(c.args.p_id ?? "");
const isApprover = async (c: Ctx, set: string) => {
  const h = c.helper("is_topic_set_approver", set);
  return !!(await c.one<{ v: number }>(`SELECT ${h.sql} AS v`, ...h.params))?.v;
};
const isOwn = (c: Ctx, set: string) => c.one(`SELECT 1 AS v FROM exam_topic_sets WHERE id = ? AND teacher_id = ?`, set, c.who.uid);

export const approval: Record<string, Rpc> = {
  /** Teacher sends a draft / rejected set to the approvers. */
  async submit_exam_topic_set(c) {
    const set = id(c);
    if (!(await c.one(`SELECT 1 AS v FROM exam_topic_sets WHERE id = ? AND teacher_id = ? AND approval_status IN ('draft', 'rejected')`, set, c.who.uid))) fail("ส่งขออนุมัติไม่ได้: ไม่ใช่ชุดหัวข้อของคุณ หรือส่งไปแล้ว");
    if (!(await c.one(`SELECT 1 AS v FROM exam_topic_set_topics WHERE set_id = ? LIMIT 1`, set))) fail("เลือกหัวข้อการสอบอย่างน้อย 1 หัวข้อก่อนส่งขออนุมัติ");
    await c.write([bypass(true), { sql: `UPDATE exam_topic_sets SET approval_status = 'pending', approval_note = NULL, approved_by = NULL, approved_at = NULL, updated_at = ${NOW} WHERE id = ?`, params: [set] }, bypass(false)]);
    return null;
  },

  /** A "no exam this round" declaration for one of the teacher's classes: pending, or approved straight away for department heads. Returns the new set's id. */
  async submit_no_exam_set(c) {
    const ta = await c.one<{ id: string; subject_id: string }>(`SELECT id, subject_id FROM teaching_assignments WHERE id = ? AND teacher_id = ?`, String(c.args.p_assignment ?? ""), c.who.uid);
    if (!ta) fail("ห้องนี้ไม่ใช่วิชาที่คุณสอน");
    const self = !!(await c.one(`SELECT 1 AS v FROM profile_roles WHERE profile_id = ? AND role IN ('dept_head', 'dept_director')`, c.who.uid));
    const set = crypto.randomUUID();
    const type = typeof c.args.p_exam_type === "string" ? c.args.p_exam_type.trim() || null : null;
    await c.write([
      bypass(true),
      { sql: `INSERT INTO exam_topic_sets (id, teacher_id, subject_id, teaching_assignment_id, no_exam, exam_type, round, approval_status) VALUES (?, ?, ?, ?, 1, ?, ?, 'draft')`, params: [set, c.who.uid, ta!.subject_id, ta!.id, type, c.args.p_round ?? null] },
      // a status change (not an insert) is what notifies the approvers
      { sql: `UPDATE exam_topic_sets SET approval_status = ?, approved_by = ?, approved_at = ${self ? NOW : "NULL"}, updated_at = ${NOW} WHERE id = ?`, params: [self ? "approved" : "pending", self ? c.who.uid : null, set] },
      bypass(false),
    ]);
    return set;
  },

  /** An approver (not the owner) approves or rejects a pending set; a rejection needs a reason. */
  async decide_exam_topic_set(c) {
    const set = id(c);
    if (!(await isApprover(c, set))) fail("ไม่มีสิทธิ์อนุมัติ");
    if (await isOwn(c, set)) fail("อนุมัติชุดหัวข้อของตัวเองไม่ได้");
    if (!(await c.one(`SELECT 1 AS v FROM exam_topic_sets WHERE id = ? AND approval_status = 'pending'`, set))) fail("ชุดหัวข้อนี้ไม่ได้อยู่ในสถานะรออนุมัติ");
    const note = typeof c.args.p_note === "string" ? c.args.p_note.trim() : "";
    const ok = c.args.p_approve === true;
    if (!ok && !note) fail("ใส่เหตุผลที่ไม่อนุมัติ");
    await c.write([
      bypass(true),
      { sql: `UPDATE exam_topic_sets SET approval_status = ?, approval_note = ?, approved_by = ?, approved_at = ${NOW}, updated_at = ${NOW} WHERE id = ? AND approval_status = 'pending'`, params: [ok ? "approved" : "rejected", note || null, c.who.uid, set] },
      bypass(false),
    ]);
    return null;
  },

  /** An approver takes an approval back, while no session uses the set. */
  async revoke_exam_topic_set_approval(c) {
    const set = id(c);
    if (!(await isApprover(c, set))) fail("ไม่มีสิทธิ์ยกเลิกการอนุมัติ");
    if (await isOwn(c, set)) fail("ยกเลิกการอนุมัติชุดหัวข้อของตัวเองไม่ได้");
    if (!(await c.one(`SELECT 1 AS v FROM exam_topic_sets WHERE id = ? AND approval_status = 'approved'`, set))) fail("ชุดหัวข้อนี้ไม่ได้อยู่ในสถานะอนุมัติแล้ว");
    if (await c.one(`SELECT 1 AS v WHERE EXISTS (SELECT 1 FROM exam_session_sets WHERE topic_set_id = ?1) OR EXISTS (SELECT 1 FROM exam_sessions WHERE topic_set_id = ?1)`, set)) fail("ยกเลิกการอนุมัติไม่ได้: เปิดห้องสอบจากชุดหัวข้อนี้แล้ว");
    await c.write([bypass(true), { sql: `UPDATE exam_topic_sets SET approval_status = 'pending', approval_note = NULL, approved_by = NULL, approved_at = NULL, updated_at = ${NOW} WHERE id = ? AND approval_status = 'approved'`, params: [set] }, bypass(false)]);
    return null;
  },

  /** True when this student has ANOTHER device mid-exam in the last 3 minutes (the app then keeps the other session logged in) or is not a student. */
  async keep_other_sessions(c) {
    const r = await c.one<{ v: number }>(
      `SELECT (NOT EXISTS (SELECT 1 FROM students WHERE profile_id = ?1) OR EXISTS (
         SELECT 1 FROM exam_attempts ea JOIN exam_sessions es ON es.id = ea.session_id
         WHERE ea.student_id = (SELECT id FROM students WHERE profile_id = ?1) AND ea.status = 'in_progress' AND es.strict_mode
           AND ea.holder_session IS NOT ?2 AND ea.holder_seen_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-3 minutes'))) AS v`, c.who.uid, c.who.sid);
    return !!r?.v;
  },
};
