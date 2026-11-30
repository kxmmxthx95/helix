import type { Sql } from "../api/compile";
import { toApiRow } from "../api/convert";
import { NOW, fail } from "./common";
import type { Ctx, Rpc } from "./index";

/** Small RPCs: staff attendance, notifications opt-in, push subscriptions, document review, practice exams, duty/cover lists. */

const s = (c: Ctx, k: string) => String(c.args[k] ?? "");
const yes = async (c: Ctx, name: string, ...args: unknown[]) => {
  const h = c.helper(name, ...args);
  return !!(await c.one<{ v: number }>(`SELECT ${h.sql} AS v`, ...h.params))?.v;
};
/** can_manage() and the profile is in the caller's department (or the caller is school-wide) */
async function mayEditStaffAttendance(c: Ctx, profile: string) {
  if (!(await yes(c, "can_manage"))) return false;
  const dept = c.helper("auth_department"), org = c.helper("is_org_wide");
  return !!(await c.one(`SELECT 1 AS v FROM profiles p WHERE p.id = ? AND (${org.sql} OR p.department_id = ${dept.sql})`, profile, ...org.params, ...dept.params));
}
const settingOn = (key: string, on: boolean): Sql => ({ sql: `UPDATE _ctx SET settings = json_set(COALESCE(settings, '{}'), '$."${key}"', ?)`, params: [on ? "1" : ""] });
const lower = (v: unknown) => String(v ?? "").trim().toLowerCase();

export const misc: Record<string, Rpc> = {
  async set_staff_attendance_override(c) {
    const profile = s(c, "p_profile_id");
    if (!(await mayEditStaffAttendance(c, profile))) fail("ไม่มีสิทธิ์แก้สถานะการมาทำงาน");
    await c.write([{
      sql: `INSERT INTO staff_attendance_overrides (profile_id, date, status, reason, set_by) VALUES (?, ?, ?, ?, ?)
            ON CONFLICT (profile_id, date) DO UPDATE SET status = excluded.status, reason = excluded.reason, set_by = excluded.set_by, set_at = ${NOW}`,
      params: [profile, c.args.p_date, c.args.p_status, String(c.args.p_reason ?? "").trim(), c.who.uid],
    }]);
    return null;
  },

  async clear_staff_attendance_override(c) {
    const profile = s(c, "p_profile_id");
    if (!(await mayEditStaffAttendance(c, profile))) fail("ไม่มีสิทธิ์แก้สถานะการมาทำงาน");
    await c.write([{ sql: `DELETE FROM staff_attendance_overrides WHERE profile_id = ? AND date = ?`, params: [profile, c.args.p_date] }]);
    return null;
  },

  async set_line_notifications_enabled(c) {
    if (!(await yes(c, "can_manage_users"))) fail("not authorized");
    await c.write([{ sql: `UPDATE profiles SET line_notifications_enabled = ?, updated_at = ${NOW} WHERE id = ?`, params: [c.args.p_enabled ? 1 : 0, s(c, "p_profile_id")] }]);
    return null;
  },

  async save_push_subscription(c) {
    await c.write([
      { sql: `DELETE FROM push_subscriptions WHERE endpoint = ?`, params: [s(c, "p_endpoint")] },
      { sql: `INSERT INTO push_subscriptions (profile_id, endpoint, p256dh, auth) VALUES (?, ?, ?, ?)`, params: [c.who.uid, s(c, "p_endpoint"), s(c, "p_p256dh"), s(c, "p_auth")] },
    ]);
    return null;
  },

  /** A reviewer approves a teacher's document or sends it back with a note. */
  async review_doc_file(c) {
    const status = s(c, "p_status"), note = String(c.args.p_note ?? "").trim();
    if (!["approved", "returned"].includes(status)) fail("invalid review status");
    if (status === "returned" && !note) fail("a note is required when returning a file");
    const f = await c.one<{ uploaded_by: string | null }>(`SELECT uploaded_by FROM doc_files WHERE id = ?`, s(c, "p_file_id"));
    if (!f?.uploaded_by || !(await yes(c, "can_review_teacher", f.uploaded_by))) fail("not allowed");
    await c.write([
      settingOn("helix.reviewing", true),
      { sql: `UPDATE doc_files SET review_status = ?, review_note = ?, reviewed_by = ?, reviewed_at = ${NOW} WHERE id = ?`, params: [status, note || null, c.who.uid, s(c, "p_file_id")] },
      settingOn("helix.reviewing", false),
    ]);
    return null;
  },

  async review_doc_task_file(c) {
    const status = s(c, "p_status"), note = String(c.args.p_note ?? "").trim();
    if (!["approved", "returned"].includes(status)) fail("invalid review status");
    if (status === "returned" && !note) fail("a note is required when returning a file");
    const f = await c.one<{ teacher_id: string | null }>(`SELECT teacher_id FROM doc_task_files WHERE id = ?`, s(c, "p_file_id"));
    if (!f?.teacher_id || !(await yes(c, "can_review_teacher", f.teacher_id))) fail("not allowed");
    await c.write([{ sql: `UPDATE doc_task_files SET review_status = ?, review_note = ?, reviewed_by = ?, reviewed_at = ${NOW} WHERE id = ?`, params: [status, note || null, c.who.uid, s(c, "p_file_id")] }]);
    return null;
  },

  /** Practice mode: is this answer right (and, after a choice question, which choices are). */
  async practice_check(c) {
    const session = s(c, "p_session"), question = s(c, "p_question");
    if (!(await yes(c, "can_read_exam_session", session)) || !(await c.one(`SELECT 1 AS v FROM exam_session_practice_questions WHERE session_id = ? AND question_id = ?`, session, question))) fail("ไม่มีสิทธิ์ฝึกข้อสอบนี้");
    const q = await c.one<{ question_type: string; correct_answer: string | null }>(`SELECT question_type, correct_answer FROM exam_questions WHERE id = ?`, question);
    if (q?.question_type === "short_answer") return { correct: lower(c.args.p_text) === lower(q.correct_answer), correct_answer: q.correct_answer, correct_choice_ids: [] };
    const correct = !!(await c.one(`SELECT 1 AS v FROM exam_question_choices WHERE id = ? AND question_id = ? AND is_correct`, (c.args.p_choice as string | null) ?? null, question));
    const ids = await c.all<{ id: string }>(`SELECT id FROM exam_question_choices WHERE question_id = ? AND is_correct`, question);
    return { correct, correct_answer: null, correct_choice_ids: ids.map((r) => r.id) };
  },

  /** Student's answer in a practice round: saved and graded at once; returns the stored row. */
  async save_practice_answer(c) {
    const attempt = s(c, "p_attempt_id"), question = s(c, "p_question_id");
    if (!(await c.one(`SELECT 1 AS v FROM practice_attempts WHERE id = ? AND status = 'in_progress' AND student_id IN (SELECT id FROM students WHERE profile_id = ?)`, attempt, c.who.uid))) fail("attempt not found, not yours, or already submitted");
    const right = `CASE WHEN q.question_type = 'short_answer' THEN paa.short_answer IS NOT NULL AND lower(trim(paa.short_answer)) = lower(trim(q.correct_answer))
                        ELSE EXISTS (SELECT 1 FROM exam_question_choices c WHERE c.id = paa.choice_id AND c.is_correct) END`;
    const [, , , rows] = await c.write([
      { sql: `INSERT INTO practice_attempt_answers (attempt_id, question_id, choice_id, short_answer, answered_at) VALUES (?, ?, ?, ?, ${NOW})
              ON CONFLICT (attempt_id, question_id) DO UPDATE SET choice_id = excluded.choice_id, short_answer = excluded.short_answer, answered_at = excluded.answered_at`,
        params: [attempt, question, c.args.p_choice_id ?? null, c.args.p_short_answer ?? null] },
      { sql: `UPDATE practice_attempt_answers AS paa SET is_correct = (${right}), points_awarded = CASE WHEN (${right}) THEN q.points ELSE 0 END
              FROM exam_questions q WHERE paa.question_id = q.id AND paa.attempt_id = ? AND paa.question_id = ?`, params: [attempt, question] },
      { sql: `UPDATE practice_attempts SET score = (SELECT COALESCE(SUM(points_awarded), 0) FROM practice_attempt_answers WHERE attempt_id = ?1), updated_at = ${NOW} WHERE id = ?1`, params: [attempt] },
      { sql: `SELECT * FROM practice_attempt_answers WHERE attempt_id = ? AND question_id = ?`, params: [attempt, question] },
    ]);
    return toApiRow("practice_attempt_answers", rows![0]!);
  },

  async submit_practice_attempt(c) {
    const attempt = s(c, "p_attempt_id");
    if (!(await c.one(`SELECT 1 AS v FROM practice_attempts WHERE id = ? AND student_id IN (SELECT id FROM students WHERE profile_id = ?) AND status = 'in_progress'`, attempt, c.who.uid))) fail("attempt not found, not yours, or already submitted");
    await c.write([{ sql: `UPDATE practice_attempts SET status = 'submitted', submitted_at = ${NOW}, updated_at = ${NOW} WHERE id = ?`, params: [attempt] }]);
    return null;
  },

  /** What a teacher has to roll-call on a date: homeroom (latest year) and the day's periods (latest year of their assignments). */
  async attendance_duties(c) {
    const profile = s(c, "p_profile"), date = s(c, "p_date");
    return c.all(
      `SELECT cht.classroom_id AS classroom_id, NULL AS schedule_entry_id, 'เช็คชื่อเข้าแถว ' || gl.name || '/' || c.name AS label, NULL AS period_no
       FROM classroom_homeroom_teachers cht JOIN classrooms c ON c.id = cht.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id
       WHERE cht.teacher_id = ?1 AND cht.academic_year = (SELECT MAX(x.academic_year) FROM classroom_homeroom_teachers x WHERE x.classroom_id = cht.classroom_id)
       UNION ALL
       SELECT NULL, se.id, 'คาบ ' || se.period_no || ' ' || gl.name || '/' || c.name, se.period_no
       FROM schedule_entries se JOIN teaching_assignments ta ON ta.id = se.teaching_assignment_id JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id
       WHERE ta.teacher_id = ?1 AND se.day_of_week = CAST(strftime('%u', ?2) AS INTEGER) AND EXISTS (SELECT 1 FROM timetable_entry_spans sp WHERE sp.entry_id = se.id AND sp.valid_from <= ?2 AND (sp.valid_until IS NULL OR ?2 < sp.valid_until)) AND ta.academic_year = (SELECT MAX(y.academic_year) FROM teaching_assignments y WHERE y.teacher_id = ?1)`, profile, date);
  },

  /** Cover duties the caller took over from colleagues on leave. */
  async my_attendance_covers(c) {
    return c.all(
      `SELECT ac.id, ac.date, ac.status, COALESCE(ac.classroom_id, ta.classroom_id) AS classroom_id, ac.schedule_entry_id,
              CASE WHEN ac.classroom_id IS NOT NULL THEN 'เช็คชื่อเข้าแถว ' || gl.name || '/' || c.name ELSE 'คาบ ' || se.period_no || ' ' || gl.name || '/' || c.name END AS label,
              p.first_name || ' ' || p.last_name AS owner_name, lr.status AS leave_status, gl.name || '/' || c.name AS room_label, se.period_no,
              sub.code AS subject_code, sub.name_th AS subject_name, p.avatar_path AS owner_avatar_path, p.updated_at AS owner_updated_at
       FROM attendance_covers ac JOIN leave_requests lr ON lr.id = ac.leave_request_id JOIN profiles p ON p.id = lr.profile_id
         LEFT JOIN schedule_entries se ON se.id = ac.schedule_entry_id LEFT JOIN teaching_assignments ta ON ta.id = se.teaching_assignment_id LEFT JOIN subjects sub ON sub.id = ta.subject_id
         JOIN classrooms c ON c.id = COALESCE(ac.classroom_id, ta.classroom_id) JOIN grade_levels gl ON gl.id = c.grade_level_id
       WHERE ac.cover_staff_id = ? AND ac.date BETWEEN ? AND ? AND ac.status IN ('pending', 'confirmed')
       ORDER BY ac.date, se.period_no IS NOT NULL, se.period_no`, c.who.uid, c.args.p_from, c.args.p_to);
  },

  /** Staff clock-in status per person per work day (Mon-Fri) in a range, for the people the caller may see. */
  async staff_attendance_status(c) {
    const start = s(c, "p_start"), end = s(c, "p_end");
    const days = Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000);
    if (!(days >= 0 && days <= 3650)) return [];
    const manage = c.helper("can_manage"), org = c.helper("is_org_wide"), dept = c.helper("auth_department");
    const rows = await c.all<Record<string, unknown>>(
      `WITH eligible AS (
         SELECT DISTINCT p.id AS profile_id, p.department_id FROM profiles p LEFT JOIN employee_positions ep0 ON ep0.profile_id = p.id
           JOIN profile_roles pr ON pr.profile_id = p.id CROSS JOIN school_settings ss
         WHERE ss.id = 1 AND (p.is_active OR ep0.end_date IS NOT NULL) AND pr.role IN (SELECT value FROM json_each(ss.time_tracking_roles))
           AND (p.id = ? OR (${manage.sql} AND (${org.sql} OR p.department_id = ${dept.sql})))),
       work_days AS (SELECT date(?, '+' || n || ' days') AS date FROM _seq WHERE n <= ? AND CAST(strftime('%u', date(?, '+' || n || ' days')) AS INTEGER) BETWEEN 1 AND 5),
       candidates AS (
         SELECT ep.profile_id, ep.department_id, wd.date FROM eligible ep CROSS JOIN work_days wd
         WHERE wd.date <= COALESCE((SELECT end_date FROM employee_positions x WHERE x.profile_id = ep.profile_id), '9999-12-31')
           AND NOT EXISTS (SELECT 1 FROM academic_events e WHERE NOT e.staff_attend AND wd.date BETWEEN e.start_date AND e.end_date
             AND (NOT EXISTS (SELECT 1 FROM academic_event_departments aed WHERE aed.event_id = e.id)
                  OR EXISTS (SELECT 1 FROM academic_event_departments aed WHERE aed.event_id = e.id AND aed.department_id = ep.department_id))))
       SELECT c.profile_id, c.department_id, c.date,
              CASE WHEN ov.status IS NOT NULL THEN ov.status WHEN lr.id IS NOT NULL THEN 'leave'
                   WHEN tc.clock_in_time IS NULL AND c.date >= date('now', '+7 hours') THEN NULL
                   WHEN tc.clock_in_time IS NULL THEN 'absent'
                   WHEN ds.work_start_time IS NOT NULL AND time(tc.clock_in_time, '+7 hours') > ds.work_start_time THEN 'late' ELSE 'present' END AS status,
              tc.clock_in_time, tc.clock_out_time, (ov.status IS NOT NULL) AS overridden, ov.reason AS override_reason
       FROM candidates c LEFT JOIN staff_attendance_overrides ov ON ov.profile_id = c.profile_id AND ov.date = c.date
         LEFT JOIN time_clock_records tc ON tc.profile_id = c.profile_id AND tc.date = c.date LEFT JOIN department_settings ds ON ds.department_id = c.department_id
         LEFT JOIN leave_requests lr ON lr.profile_id = c.profile_id AND lr.status = 'approved' AND c.date BETWEEN lr.start_date AND lr.end_date
       ORDER BY c.date, c.profile_id`,
      c.who.uid, ...manage.params, ...org.params, ...dept.params, start, days, start);
    return rows.map((r) => ({ ...r, overridden: !!r.overridden }));
  },
};
