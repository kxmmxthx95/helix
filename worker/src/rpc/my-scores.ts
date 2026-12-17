import type { Sql } from "../api/compile";
import { fail, type Rpc } from "./common";

/**
 * Everything the student "ดูคะแนน" page needs to total each subject out of 100 the way the teacher's gradebook does, in ONE D1 call: the room's
 * subjects with their collect/exam ratio (the class's own, else the department's) and practice budget, the PUBLISHED score columns
 * (publish_at <= now, so a scheduled column never leaves the server early), the caller's scores on them, the practice columns with their
 * topics and what the room hides (the gradebook's practice budget needs both), and the teacher's manual ร/มส, pass/fail results and the PUBLISHED interview (สอบสัมภาษณ์) items with the student's result on each.
 * The caller must be the student or a guardian of the student, else nothing is returned. Totals and the grade are computed by the page with
 * the gradebook's own functions (weightedCollectScores, weightedItemScores, scoreToGrade), so the two screens cannot drift apart.
 */
export const myScores: Record<string, Rpc> = {
  async my_scores(c) {
    const asked = c.args["p_student_id"] == null || c.args["p_student_id"] === "" ? null : String(c.args["p_student_id"]);
    const now = new Date().toISOString();
    // `t`: the student this call is about, only if the caller may see them; `cur`: their newest enrollment; `ta`: the assignments of that room this year
    const WITH = `WITH t AS (SELECT s.id FROM students s WHERE (?2 IS NULL OR s.id = ?2) AND (s.profile_id = ?1 OR (?2 IS NOT NULL AND EXISTS (SELECT 1 FROM guardianships g WHERE g.student_id = s.id AND g.parent_id = ?1))) ORDER BY s.profile_id = ?1 DESC LIMIT 1),
      cur AS (SELECT e.classroom_id, e.academic_year, gl.department_id FROM student_classroom_enrollments e JOIN classrooms cl ON cl.id = e.classroom_id JOIN grade_levels gl ON gl.id = cl.grade_level_id WHERE e.student_id = (SELECT id FROM t) ORDER BY e.created_at DESC LIMIT 1),
      ta AS (SELECT a.* FROM cur JOIN teaching_assignments a ON a.classroom_id = cur.classroom_id AND a.academic_year = cur.academic_year)`;
    const q = (sql: string, ...extra: unknown[]): Sql => ({ sql: `${WITH} ${sql}`, params: [c.who.uid, asked, ...extra] });
    const [who, assignments, items, scores, practice, hiddenTopics, statuses, passFail, interviewItems, interviewResults] = await c.read([
      q(`SELECT id FROM t`),
      q(`SELECT ta.id, ta.subject_id, ta.term, s.code, s.name_th, s.grading_method, ta.score_collect_pct, ta.score_exam_pct, ta.practice_budget,
                ds.score_collect_pct AS dept_collect_pct, ds.score_exam_pct AS dept_exam_pct
           FROM ta JOIN subjects s ON s.id = ta.subject_id LEFT JOIN department_settings ds ON ds.department_id = (SELECT department_id FROM cur)
          ORDER BY s.code`),
      q(`SELECT si.id, si.teaching_assignment_id, si.kind, si.label, si.max_score FROM score_items si WHERE si.teaching_assignment_id IN (SELECT id FROM ta) AND si.publish_at <= ?3 ORDER BY si.created_at`, now),
      q(`SELECT sc.score_item_id, sc.score, sc.feedback FROM student_item_scores sc JOIN score_items si ON si.id = sc.score_item_id
          WHERE sc.student_id = (SELECT id FROM t) AND si.teaching_assignment_id IN (SELECT id FROM ta) AND si.publish_at <= ?3`, now),
      q(`SELECT cfg.teaching_assignment_id, cfg.score_item_id, ps.topic_id FROM practice_score_configs cfg JOIN practice_sets ps ON ps.id = cfg.set_id WHERE cfg.teaching_assignment_id IN (SELECT id FROM ta)`),
      q(`SELECT h.topic_id FROM practice_topic_hidden h WHERE h.classroom_id = (SELECT classroom_id FROM cur)`),
      q(`SELECT g.teaching_assignment_id, g.status FROM student_grade_status g WHERE g.student_id = (SELECT id FROM t) AND g.teaching_assignment_id IN (SELECT id FROM ta)`),
      q(`SELECT p.teaching_assignment_id, p.passed, p.feedback FROM student_pass_fail_scores p WHERE p.student_id = (SELECT id FROM t) AND p.teaching_assignment_id IN (SELECT id FROM ta)`),
      q(`SELECT ii.id, ii.teaching_assignment_id, ii.label FROM interview_items ii WHERE ii.teaching_assignment_id IN (SELECT id FROM ta) AND ii.publish_at <= ?3 ORDER BY ii.created_at`, now),
      q(`SELECT r.interview_item_id, r.passed FROM student_interview_results r JOIN interview_items ii ON ii.id = r.interview_item_id
          WHERE r.student_id = (SELECT id FROM t) AND ii.teaching_assignment_id IN (SELECT id FROM ta) AND ii.publish_at <= ?3`, now),
    ]);
    if (!who!.length) return fail("ไม่มีสิทธิ์ดูคะแนนของนักเรียนคนนี้");
    return {
      assignments,
      items,
      scores,
      practice,
      hiddenTopics: hiddenTopics!.map((r) => r.topic_id),
      statuses,
      passFail,
      interviewItems,
      interviewResults,
    };
  },
};
