-- Only published collect items can trigger an automatic ร.
DROP VIEW IF EXISTS resolved_grade_status;
CREATE VIEW resolved_grade_status AS
SELECT ta.id AS teaching_assignment_id, s.id AS student_id,
  COALESCE(gs.status, (
    SELECT CASE
      WHEN m.marked >= 5 AND m.rate < 0.8 THEN 'มส'
      WHEN EXISTS (
        SELECT 1 FROM score_items si
        WHERE si.teaching_assignment_id = ta.id AND si.kind = 'collect'
          AND julianday(si.publish_at) <= julianday('now')
          AND NOT EXISTS (SELECT 1 FROM assignment_submissions sub WHERE sub.score_item_id = si.id AND sub.student_id = s.id)
          AND NOT EXISTS (SELECT 1 FROM student_item_scores sis WHERE sis.score_item_id = si.id AND sis.student_id = s.id)
      ) THEN 'ร'
    END
    FROM (
      SELECT COUNT(*) AS marked,
             CASE WHEN COUNT(*) = 0 THEN NULL ELSE 1.0 * SUM(par.status IN ('present', 'late', 'leave')) / COUNT(*) END AS rate
      FROM period_attendance_records par
      JOIN schedule_entries se ON se.id = par.schedule_entry_id
      WHERE se.teaching_assignment_id = ta.id AND par.student_id = s.id
    ) m
  )) AS status,
  (gs.status IS NOT NULL) AS is_manual, sce.id AS enrollment_id
FROM teaching_assignments ta
JOIN student_classroom_enrollments sce ON sce.classroom_id = ta.classroom_id AND sce.academic_year = ta.academic_year
JOIN students s ON s.id = sce.student_id
LEFT JOIN student_grade_status gs ON gs.teaching_assignment_id = ta.id AND gs.student_id = s.id
WHERE
  COALESCE(gs.status, (
    SELECT CASE
      WHEN m.marked >= 5 AND m.rate < 0.8 THEN 'มส'
      WHEN EXISTS (
        SELECT 1 FROM score_items si
        WHERE si.teaching_assignment_id = ta.id AND si.kind = 'collect'
          AND julianday(si.publish_at) <= julianday('now')
          AND NOT EXISTS (SELECT 1 FROM assignment_submissions sub WHERE sub.score_item_id = si.id AND sub.student_id = s.id)
          AND NOT EXISTS (SELECT 1 FROM student_item_scores sis WHERE sis.score_item_id = si.id AND sis.student_id = s.id)
      ) THEN 'ร'
    END
    FROM (
      SELECT COUNT(*) AS marked,
             CASE WHEN COUNT(*) = 0 THEN NULL ELSE 1.0 * SUM(par.status IN ('present', 'late', 'leave')) / COUNT(*) END AS rate
      FROM period_attendance_records par
      JOIN schedule_entries se ON se.id = par.schedule_entry_id
      WHERE se.teaching_assignment_id = ta.id AND par.student_id = s.id
    ) m
  )) IS NOT NULL;
