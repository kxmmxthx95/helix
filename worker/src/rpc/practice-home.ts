import type { Sql } from "../api/compile";
import { fail } from "./common";
import type { Rpc } from "./index";
import { closeDue, dueSql, hiddenLessonsSql, hiddenTopicsSql, scoreMineSql, type Due } from "./practice-score";

/**
 * Everything the student แบบฝึกหัด page shows, in ONE D1 call: the room and its subjects, the sets the student's room studies with their topic
 * and question count, the sets already submitted, and the caller's เก็บคะแนน configs and the lessons / topics their room has hidden (the same
 * answers as practice_score_mine, practice_lesson_hidden_mine and practice_topic_hidden_mine; the two hidden-list rpcs are no longer called by the app).
 * Sets, topics and lessons come as three flat lists (a lesson is shared by its topics, so it is sent once) with only the columns the page uses.
 *
 * The generic select engine answers the same thing through embeds, but it evaluates row-level security for every embedded row and a student
 * can read hundreds of topic sets (306 for one real account): 300-400 ms of D1 time per page view, which D1 serves one call at a time. Here the
 * visibility is written out once as joins:
 *  - the caller must be the student or a guardian of the student (the page's child picker), else nothing is returned;
 *  - a set is shown when its subject is taught in the student's current room and, if it has a topic, the topic's lesson is of the room's
 *    grade; or when it has no subject, its lesson is of the room's grade and tagged with a subject of the room. This is the RLS rule for
 *    practice_sets narrowed to what the page displays, so it never returns a set the select engine would hide (a test holds that).
 */
export const practiceHome: Record<string, Rpc> = {
  async practice_home(c) {
    const asked = c.args["p_student_id"] == null || c.args["p_student_id"] === "" ? null : String(c.args["p_student_id"]);
    // `t`: the student this call is about, only if the caller may see them; `cur`: their newest enrollment; `mine`: the subjects taught there this year
    const WITH = `WITH t AS (SELECT s.id FROM students s WHERE (?2 IS NULL OR s.id = ?2) AND (s.profile_id = ?1 OR (?2 IS NOT NULL AND EXISTS (SELECT 1 FROM guardianships g WHERE g.student_id = s.id AND g.parent_id = ?1))) ORDER BY s.profile_id = ?1 DESC LIMIT 1),
      cur AS (SELECT e.classroom_id, e.academic_year, cl.grade_level_id FROM student_classroom_enrollments e JOIN classrooms cl ON cl.id = e.classroom_id WHERE e.student_id = (SELECT id FROM t) ORDER BY e.created_at DESC LIMIT 1),
      mine AS (SELECT DISTINCT ta.subject_id FROM cur JOIN teaching_assignments ta ON ta.classroom_id = cur.classroom_id AND ta.academic_year = cur.academic_year)`;
    const q = (sql: string): Sql => ({ sql: `${WITH} ${sql}`, params: [c.who.uid, asked] });
    const score = scoreMineSql(c.who.uid), hiddenL = hiddenLessonsSql(c.who.uid), hiddenT = hiddenTopicsSql(c.who.uid);
    const readAll = () => c.read([
      q(`SELECT id FROM t`),
      q(`SELECT cur.classroom_id, cur.academic_year, ta.subject_id, ta.plan_group_id, s.code, s.name_th, s.learning_area_id, s.cover_path, s.cover_focus_x, s.cover_focus_y, s.updated_at
           FROM cur LEFT JOIN teaching_assignments ta ON ta.classroom_id = cur.classroom_id AND ta.academic_year = cur.academic_year LEFT JOIN subjects s ON s.id = ta.subject_id`),
      q(`SELECT ps.id, ps.subject_id, ps.topic_id, ps.title, ps.practice_draw_count, (SELECT COUNT(*) FROM practice_set_questions q WHERE q.set_id = ps.id) AS question_count,
                pt.name AS t_name, pt.sort_order AS t_sort, pl.id AS l_id, pl.name AS l_name, pl.sort_order AS l_sort, pl.subject_id AS l_subject,
                (SELECT json_group_array(pls.subject_id) FROM plan_lesson_subjects pls WHERE pls.lesson_id = pl.id AND pls.subject_id IN (SELECT subject_id FROM mine)) AS tagged
           FROM practice_sets ps LEFT JOIN plan_topics pt ON pt.id = ps.topic_id LEFT JOIN plan_lessons pl ON pl.id = pt.lesson_id
          WHERE ps.is_teacher_curated = 1 AND (
                (ps.subject_id IN (SELECT subject_id FROM mine) AND (ps.topic_id IS NULL OR pl.grade_level_id = (SELECT grade_level_id FROM cur)))
             OR (ps.subject_id IS NULL AND pl.grade_level_id = (SELECT grade_level_id FROM cur)
                 AND EXISTS (SELECT 1 FROM plan_lesson_subjects pls WHERE pls.lesson_id = pl.id AND pls.subject_id IN (SELECT subject_id FROM mine))))
          ORDER BY ps.created_at DESC`),
      q(`SELECT DISTINCT set_id FROM practice_attempts WHERE student_id = (SELECT id FROM t) AND status = 'submitted'`),
      dueSql({ profileId: c.who.uid }), score, hiddenL, hiddenT,
    ]);
    let [who, room, sets, tried, due, scoreRows, lessonsHidden, topicsHidden] = await readAll();
    if (!who!.length) return fail("ไม่มีสิทธิ์ดูแบบฝึกหัดของนักเรียนคนนี้");
    if (due!.length) { // a timed-out scored try is closed (and counts as used) before the student looks, as practice_score_mine does
      await closeDue(c, due as Due[]);
      [, room, sets, tried, , scoreRows, lessonsHidden, topicsHidden] = await readAll();
    }

    const first = room![0];
    const subjects = new Map<string, Record<string, unknown>>();
    const links: { subject_id: string; plan_group_id: string }[] = [];
    for (const r of room!) {
      if (r.subject_id && r.code != null && !subjects.has(r.subject_id as string)) {
        subjects.set(r.subject_id as string, { id: r.subject_id, code: r.code, name_th: r.name_th, learning_area_id: r.learning_area_id, cover_path: r.cover_path ?? null, cover_focus_x: r.cover_focus_x, cover_focus_y: r.cover_focus_y, updated_at: r.updated_at });
      }
      if (r.subject_id && r.plan_group_id) links.push({ subject_id: r.subject_id as string, plan_group_id: r.plan_group_id as string });
    }
    const topics: Record<string, unknown>[] = [];
    const lessons = new Map<string, Record<string, unknown>>();
    for (const r of sets!) {
      if (!r.topic_id) continue;
      topics.push({ id: r.topic_id, name: r.t_name, sort_order: r.t_sort, lesson_id: r.l_id });
      if (!lessons.has(r.l_id as string)) lessons.set(r.l_id as string, { id: r.l_id, name: r.l_name, sort_order: r.l_sort, subject_id: r.l_subject, tagged_subject_ids: JSON.parse(String(r.tagged ?? "[]")) });
    }
    return {
      classroom: first ? { classroomId: first.classroom_id, academicYear: first.academic_year } : null,
      subjects: [...subjects.values()],
      links,
      sets: sets!.map(({ t_name, t_sort, l_id, l_name, l_sort, l_subject, tagged, ...set }) => set),
      topics,
      lessons: [...lessons.values()],
      tried: tried!.map((r) => r.set_id),
      score: scoreRows,
      hiddenLessons: lessonsHidden!.map((r) => r.lesson_id),
      hiddenTopics: topicsHidden!.map((r) => r.topic_id),
    };
  },
};
