-- 0029 สอบสัมภาษณ์: a teacher creates named interview items per teaching assignment (e.g. "ท่องตารางธาตุ", "ท่องศัพท์"), each with a pass/fail per student.
-- Applied with: npx wrangler d1 migrations apply helix --remote (from worker/). Additive: two new tables + the grade-status view is redefined.
-- ร rule: once an item's publish_at has passed, a student with no PASSED result for it (failed or not interviewed yet) gets ร (after มส);
-- a manual student_grade_status still wins. Re-testing = changing that student's result for the item (no attempt history).
-- Not wired to term-lock/audit triggers (kept minimal); add them if interview results must be frozen with the term.

CREATE TABLE interview_items (
  id TEXT NOT NULL DEFAULT (lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))),
  teaching_assignment_id TEXT NOT NULL,
  label TEXT NOT NULL,
  publish_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (id),
  FOREIGN KEY (teaching_assignment_id) REFERENCES teaching_assignments(id) ON DELETE CASCADE
);
CREATE INDEX interview_items_ta_idx ON interview_items (teaching_assignment_id);
CREATE TABLE student_interview_results (
  interview_item_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  passed INTEGER NOT NULL CHECK (passed IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (interview_item_id, student_id),
  FOREIGN KEY (interview_item_id) REFERENCES interview_items(id) ON DELETE CASCADE,
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
);

DROP VIEW IF EXISTS resolved_grade_status;
CREATE VIEW resolved_grade_status AS
SELECT ta.id AS teaching_assignment_id, s.id AS student_id,
  COALESCE(gs.status, (
    SELECT CASE
      WHEN m.marked >= 5 AND m.rate < 0.8 THEN 'มส'
      WHEN EXISTS (SELECT 1 FROM interview_items ii WHERE ii.teaching_assignment_id = ta.id AND julianday(ii.publish_at) <= julianday('now') AND NOT EXISTS (SELECT 1 FROM student_interview_results ir WHERE ir.interview_item_id = ii.id AND ir.student_id = s.id AND ir.passed = 1)) THEN 'ร'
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
      WHEN EXISTS (SELECT 1 FROM interview_items ii WHERE ii.teaching_assignment_id = ta.id AND julianday(ii.publish_at) <= julianday('now') AND NOT EXISTS (SELECT 1 FROM student_interview_results ir WHERE ir.interview_item_id = ii.id AND ir.student_id = s.id AND ir.passed = 1)) THEN 'ร'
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
