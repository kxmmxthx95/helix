-- 0031 score_items.max_score may be 0 (a ใบงาน that carries no points). SQLite cannot drop a CHECK, so the table is rebuilt.
-- RISK: score_items has ON DELETE CASCADE / SET NULL children (scores, submissions, attachments, practice configs, exam links, LINE notifications).
-- `wrangler d1 migrations apply` ignores PRAGMA foreign_keys=OFF, so DROP TABLE cascades and the guard at the end fails the migration (nothing is lost).
-- Run it instead with:  npx wrangler d1 execute helix --remote --file d1/migrations/0031_score_item_zero_max.sql   (from worker/; honours the PRAGMA)
-- then record it:       npx wrangler d1 execute helix --remote --command "INSERT INTO d1_migrations (name) VALUES ('0031_score_item_zero_max.sql')"
-- The guard raises if any child count differs. D1 caps compound SELECT terms, so it is one INSERT per row.
-- Rehearsed on helix-shadow and run on production after a full export. Apply BEFORE the web client that allows 0 is deployed.

PRAGMA foreign_keys=OFF;
PRAGMA defer_foreign_keys=ON;

CREATE TABLE _si_guard (k TEXT, n INTEGER);
INSERT INTO _si_guard SELECT 'student_item_scores' AS k, COUNT(*) AS n FROM student_item_scores;
INSERT INTO _si_guard SELECT 'assignment_attachments' AS k, COUNT(*) AS n FROM assignment_attachments;
INSERT INTO _si_guard SELECT 'assignment_submissions' AS k, COUNT(*) AS n FROM assignment_submissions;
INSERT INTO _si_guard SELECT 'practice_score_configs' AS k, COUNT(*) AS n FROM practice_score_configs;
INSERT INTO _si_guard SELECT 'submission_attachments' AS k, COUNT(*) AS n FROM submission_attachments;
INSERT INTO _si_guard SELECT 'score_items' AS k, COUNT(*) AS n FROM score_items;
INSERT INTO _si_guard SELECT 'exam_session_sets.gradebook_item_id', COUNT(gradebook_item_id) FROM exam_session_sets;
INSERT INTO _si_guard SELECT 'exam_sessions.gradebook_item_id', COUNT(gradebook_item_id) FROM exam_sessions;
INSERT INTO _si_guard SELECT 'line_notifications.score_item_id', COUNT(score_item_id) FROM line_notifications;

DROP VIEW resolved_grade_status;
CREATE TABLE _si_bak AS SELECT * FROM score_items;
DROP TABLE score_items;
CREATE TABLE score_items (
  id TEXT NOT NULL DEFAULT (lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))),
  teaching_assignment_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('collect', 'exam')),
  label TEXT NOT NULL,
  max_score REAL NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  description TEXT,
  due_date TEXT,
  publish_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  requires_submission INTEGER NOT NULL DEFAULT 0 CHECK (requires_submission IN (0,1)),
  notified_at TEXT,
  mirror_key TEXT,
  PRIMARY KEY (id),
  CHECK ((max_score >= 0)),
  FOREIGN KEY (teaching_assignment_id) REFERENCES teaching_assignments(id) ON DELETE CASCADE
);
INSERT INTO score_items (id, teaching_assignment_id, kind, label, max_score, created_at, updated_at, description, due_date, publish_at, requires_submission, notified_at, mirror_key) SELECT id, teaching_assignment_id, kind, label, max_score, created_at, updated_at, description, due_date, publish_at, requires_submission, notified_at, mirror_key FROM _si_bak;
DROP TABLE _si_bak;

CREATE INDEX score_items_assignment_idx ON score_items (teaching_assignment_id);
CREATE INDEX score_items_mirror_key_idx ON score_items (mirror_key) WHERE (mirror_key IS NOT NULL);
CREATE TRIGGER audit_score_items_insert AFTER INSERT ON score_items FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 AND (SELECT uid FROM _ctx) IS NOT NULL AND EXISTS (SELECT 1 FROM profile_roles WHERE profile_id = (SELECT uid FROM _ctx) AND role NOT IN ('student', 'parent')) BEGIN INSERT INTO audit_logs (actor_id, actor_roles, action, table_name, record_id, changes) VALUES ((SELECT uid FROM _ctx), (SELECT json_group_array(role) FROM profile_roles WHERE profile_id = (SELECT uid FROM _ctx)), 'INSERT', 'score_items', COALESCE(CAST(NEW.id AS TEXT), ''), json_object('new', json_object('id', NEW.id, 'teaching_assignment_id', NEW.teaching_assignment_id, 'kind', NEW.kind, 'label', NEW.label, 'max_score', NEW.max_score, 'created_at', NEW.created_at, 'updated_at', NEW.updated_at, 'description', NEW.description, 'due_date', NEW.due_date, 'publish_at', NEW.publish_at, 'requires_submission', CASE WHEN NEW.requires_submission IS NULL THEN NULL WHEN NEW.requires_submission THEN json('true') ELSE json('false') END, 'notified_at', NEW.notified_at))); END;
CREATE TRIGGER audit_score_items_update AFTER UPDATE ON score_items FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 AND (SELECT uid FROM _ctx) IS NOT NULL AND EXISTS (SELECT 1 FROM profile_roles WHERE profile_id = (SELECT uid FROM _ctx) AND role NOT IN ('student', 'parent')) BEGIN INSERT INTO audit_logs (actor_id, actor_roles, action, table_name, record_id, changes) VALUES ((SELECT uid FROM _ctx), (SELECT json_group_array(role) FROM profile_roles WHERE profile_id = (SELECT uid FROM _ctx)), 'UPDATE', 'score_items', COALESCE(CAST(NEW.id AS TEXT), ''), json_object('old', json_object('id', OLD.id, 'teaching_assignment_id', OLD.teaching_assignment_id, 'kind', OLD.kind, 'label', OLD.label, 'max_score', OLD.max_score, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'description', OLD.description, 'due_date', OLD.due_date, 'publish_at', OLD.publish_at, 'requires_submission', CASE WHEN OLD.requires_submission IS NULL THEN NULL WHEN OLD.requires_submission THEN json('true') ELSE json('false') END, 'notified_at', OLD.notified_at), 'new', json_object('id', NEW.id, 'teaching_assignment_id', NEW.teaching_assignment_id, 'kind', NEW.kind, 'label', NEW.label, 'max_score', NEW.max_score, 'created_at', NEW.created_at, 'updated_at', NEW.updated_at, 'description', NEW.description, 'due_date', NEW.due_date, 'publish_at', NEW.publish_at, 'requires_submission', CASE WHEN NEW.requires_submission IS NULL THEN NULL WHEN NEW.requires_submission THEN json('true') ELSE json('false') END, 'notified_at', NEW.notified_at))); END;
CREATE TRIGGER audit_score_items_delete AFTER DELETE ON score_items FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 AND (SELECT uid FROM _ctx) IS NOT NULL AND EXISTS (SELECT 1 FROM profile_roles WHERE profile_id = (SELECT uid FROM _ctx) AND role NOT IN ('student', 'parent')) BEGIN INSERT INTO audit_logs (actor_id, actor_roles, action, table_name, record_id, changes) VALUES ((SELECT uid FROM _ctx), (SELECT json_group_array(role) FROM profile_roles WHERE profile_id = (SELECT uid FROM _ctx)), 'DELETE', 'score_items', COALESCE(CAST(OLD.id AS TEXT), ''), json_object('old', json_object('id', OLD.id, 'teaching_assignment_id', OLD.teaching_assignment_id, 'kind', OLD.kind, 'label', OLD.label, 'max_score', OLD.max_score, 'created_at', OLD.created_at, 'updated_at', OLD.updated_at, 'description', OLD.description, 'due_date', OLD.due_date, 'publish_at', OLD.publish_at, 'requires_submission', CASE WHEN OLD.requires_submission IS NULL THEN NULL WHEN OLD.requires_submission THEN json('true') ELSE json('false') END, 'notified_at', OLD.notified_at))); END;
CREATE TRIGGER vt_score_items_term_lock_check_ins BEFORE INSERT ON score_items FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN SELECT RAISE(ABORT, 'academic term for this teaching assignment is locked/archived or not configured') WHERE COALESCE(NOT (SELECT COUNT(*) > 0 AND COUNT(*) FILTER(WHERE t__h81.status IN ('locked', 'archived')) = 0 FROM teaching_assignments AS ta__h78 JOIN classrooms AS c__h79 ON c__h79.id = ta__h78.classroom_id JOIN grade_levels AS gl__h80 ON gl__h80.id = c__h79.grade_level_id JOIN academic_terms AS t__h81 ON t__h81.department_id = gl__h80.department_id AND t__h81.academic_year = ta__h78.academic_year AND (ta__h78.term IS NULL OR t__h81.term_type = (CASE ta__h78.term WHEN 1 THEN 'term1' ELSE 'term2' END)) WHERE ta__h78.id = new.teaching_assignment_id), FALSE); END;
CREATE TRIGGER vt_score_items_term_lock_check_upd BEFORE UPDATE ON score_items FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN SELECT RAISE(ABORT, 'academic term for this teaching assignment is locked/archived or not configured') WHERE COALESCE(NOT (SELECT COUNT(*) > 0 AND COUNT(*) FILTER(WHERE t__h85.status IN ('locked', 'archived')) = 0 FROM teaching_assignments AS ta__h82 JOIN classrooms AS c__h83 ON c__h83.id = ta__h82.classroom_id JOIN grade_levels AS gl__h84 ON gl__h84.id = c__h83.grade_level_id JOIN academic_terms AS t__h85 ON t__h85.department_id = gl__h84.department_id AND t__h85.academic_year = ta__h82.academic_year AND (ta__h82.term IS NULL OR t__h85.term_type = (CASE ta__h82.term WHEN 1 THEN 'term1' ELSE 'term2' END)) WHERE ta__h82.id = new.teaching_assignment_id), FALSE); END;
CREATE TRIGGER at_score_items_notify_posted_ins AFTER INSERT ON score_items FOR EACH ROW BEGIN
  INSERT INTO line_notifications (profile_id, message, score_item_id)
  SELECT DISTINCT rec.recipient, 'มีงานใหม่: ' || si.label || CASE WHEN si.due_date IS NOT NULL THEN ' (กำหนดส่ง ' || (substr(si.due_date, 9, 2) || '/' || substr(si.due_date, 6, 2) || '/' || substr(si.due_date, 1, 4)) || ')' ELSE '' END, si.id
  FROM score_items si JOIN teaching_assignments ta ON ta.id = si.teaching_assignment_id
  JOIN (SELECT sce.classroom_id AS cid, sce.academic_year AS yr, s.profile_id AS recipient FROM student_classroom_enrollments sce JOIN students s ON s.id = sce.student_id WHERE s.status = 'studying' AND s.profile_id IS NOT NULL
        UNION SELECT sce.classroom_id, sce.academic_year, g.parent_id FROM student_classroom_enrollments sce JOIN students s ON s.id = sce.student_id JOIN guardianships g ON g.student_id = s.id WHERE s.status = 'studying') rec
    ON rec.cid = ta.classroom_id AND rec.yr = ta.academic_year
  WHERE si.description IS NOT NULL AND si.publish_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AND si.notified_at IS NULL AND rec.recipient IS NOT NULL;
  UPDATE score_items SET notified_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE description IS NOT NULL AND publish_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AND notified_at IS NULL;
END;
CREATE TRIGGER at_score_items_notify_posted_upd AFTER UPDATE ON score_items FOR EACH ROW WHEN NEW.notified_at IS OLD.notified_at BEGIN
  INSERT INTO line_notifications (profile_id, message, score_item_id)
  SELECT DISTINCT rec.recipient, 'มีงานใหม่: ' || si.label || CASE WHEN si.due_date IS NOT NULL THEN ' (กำหนดส่ง ' || (substr(si.due_date, 9, 2) || '/' || substr(si.due_date, 6, 2) || '/' || substr(si.due_date, 1, 4)) || ')' ELSE '' END, si.id
  FROM score_items si JOIN teaching_assignments ta ON ta.id = si.teaching_assignment_id
  JOIN (SELECT sce.classroom_id AS cid, sce.academic_year AS yr, s.profile_id AS recipient FROM student_classroom_enrollments sce JOIN students s ON s.id = sce.student_id WHERE s.status = 'studying' AND s.profile_id IS NOT NULL
        UNION SELECT sce.classroom_id, sce.academic_year, g.parent_id FROM student_classroom_enrollments sce JOIN students s ON s.id = sce.student_id JOIN guardianships g ON g.student_id = s.id WHERE s.status = 'studying') rec
    ON rec.cid = ta.classroom_id AND rec.yr = ta.academic_year
  WHERE si.description IS NOT NULL AND si.publish_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AND si.notified_at IS NULL AND rec.recipient IS NOT NULL;
  UPDATE score_items SET notified_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE description IS NOT NULL AND publish_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now') AND notified_at IS NULL;
END;
CREATE TRIGGER at_score_items_mirror_ins AFTER INSERT ON score_items FOR EACH ROW WHEN NEW.mirror_key IS NULL AND COALESCE((SELECT fixing FROM _ctx), 0) = 0 AND (SELECT plan_group_id FROM teaching_assignments WHERE id = NEW.teaching_assignment_id) IS NOT NULL BEGIN
  UPDATE score_items SET mirror_key = NEW.id WHERE id = NEW.id;
  INSERT INTO score_items (teaching_assignment_id, kind, label, max_score, description, due_date, publish_at, requires_submission, mirror_key)
  SELECT m.id, NEW.kind, NEW.label, NEW.max_score, NEW.description, NEW.due_date, NEW.publish_at, NEW.requires_submission, NEW.id
  FROM teaching_assignments a JOIN teaching_assignments m ON m.plan_group_id = a.plan_group_id AND m.id <> a.id WHERE a.id = NEW.teaching_assignment_id;
END;
CREATE TRIGGER at_score_items_mirror_upd AFTER UPDATE ON score_items FOR EACH ROW WHEN NEW.mirror_key IS NOT NULL AND COALESCE((SELECT fixing FROM _ctx), 0) = 0
  AND (OLD.label IS NOT NEW.label OR OLD.max_score IS NOT NEW.max_score OR OLD.description IS NOT NEW.description OR OLD.due_date IS NOT NEW.due_date OR OLD.publish_at IS NOT NEW.publish_at OR OLD.requires_submission IS NOT NEW.requires_submission) BEGIN
  UPDATE score_items SET label = NEW.label, description = NEW.description, due_date = NEW.due_date, publish_at = NEW.publish_at, requires_submission = NEW.requires_submission,
    max_score = CASE WHEN EXISTS (SELECT 1 FROM student_item_scores s WHERE s.score_item_id = score_items.id AND s.score > NEW.max_score) THEN max_score ELSE NEW.max_score END,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE mirror_key = NEW.mirror_key AND id <> NEW.id
    AND teaching_assignment_id IN (SELECT m.id FROM teaching_assignments a JOIN teaching_assignments m ON m.plan_group_id = a.plan_group_id AND m.id <> a.id WHERE a.id = NEW.teaching_assignment_id)
    AND (label IS NOT NEW.label OR description IS NOT NEW.description OR due_date IS NOT NEW.due_date OR publish_at IS NOT NEW.publish_at OR requires_submission IS NOT NEW.requires_submission
      OR (max_score IS NOT NEW.max_score AND NOT EXISTS (SELECT 1 FROM student_item_scores s WHERE s.score_item_id = score_items.id AND s.score > NEW.max_score)));
END;
CREATE TRIGGER at_score_items_mirror_del AFTER DELETE ON score_items FOR EACH ROW WHEN OLD.mirror_key IS NOT NULL AND COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  DELETE FROM score_items WHERE mirror_key = OLD.mirror_key AND id <> OLD.id
    AND teaching_assignment_id IN (SELECT m.id FROM teaching_assignments a JOIN teaching_assignments m ON m.plan_group_id = a.plan_group_id AND m.id <> a.id WHERE a.id = OLD.teaching_assignment_id)
    AND NOT EXISTS (SELECT 1 FROM student_item_scores s WHERE s.score_item_id = score_items.id)
    AND NOT EXISTS (SELECT 1 FROM assignment_submissions s WHERE s.score_item_id = score_items.id)
    AND NOT EXISTS (SELECT 1 FROM practice_score_configs s WHERE s.score_item_id = score_items.id);
END;

CREATE VIEW resolved_grade_status AS SELECT ta.id AS teaching_assignment_id, s.id AS student_id, COALESCE(gs.status, (SELECT CASE WHEN m.marked >= 5 AND m.rate < 0.8 THEN 'มส' WHEN EXISTS (SELECT 1 FROM interview_items ii WHERE ii.teaching_assignment_id = ta.id AND julianday(ii.publish_at) <= julianday('now') AND NOT EXISTS (SELECT 1 FROM student_interview_results ir WHERE ir.interview_item_id = ii.id AND ir.student_id = s.id AND ir.passed = 1)) THEN 'ร' WHEN EXISTS (SELECT 1 FROM score_items si WHERE si.teaching_assignment_id = ta.id AND si.kind = 'collect' AND julianday(si.publish_at) <= julianday('now') AND NOT EXISTS (SELECT 1 FROM assignment_submissions sub WHERE sub.score_item_id = si.id AND sub.student_id = s.id) AND NOT EXISTS (SELECT 1 FROM student_item_scores sis WHERE sis.score_item_id = si.id AND sis.student_id = s.id)) THEN 'ร' END FROM (SELECT COUNT(*) AS marked, CASE WHEN COUNT(*) = 0 THEN NULL ELSE 1.0 * SUM(par.status IN ('present', 'late', 'leave')) / COUNT(*) END AS rate FROM period_attendance_records par JOIN schedule_entries se ON se.id = par.schedule_entry_id WHERE se.teaching_assignment_id = ta.id AND par.student_id = s.id) m)) AS status, (gs.status IS NOT NULL) AS is_manual, sce.id AS enrollment_id FROM teaching_assignments ta JOIN student_classroom_enrollments sce ON sce.classroom_id = ta.classroom_id AND sce.academic_year = ta.academic_year JOIN students s ON s.id = sce.student_id LEFT JOIN student_grade_status gs ON gs.teaching_assignment_id = ta.id AND gs.student_id = s.id WHERE COALESCE(gs.status, (SELECT CASE WHEN m.marked >= 5 AND m.rate < 0.8 THEN 'มส' WHEN EXISTS (SELECT 1 FROM interview_items ii WHERE ii.teaching_assignment_id = ta.id AND julianday(ii.publish_at) <= julianday('now') AND NOT EXISTS (SELECT 1 FROM student_interview_results ir WHERE ir.interview_item_id = ii.id AND ir.student_id = s.id AND ir.passed = 1)) THEN 'ร' WHEN EXISTS (SELECT 1 FROM score_items si WHERE si.teaching_assignment_id = ta.id AND si.kind = 'collect' AND julianday(si.publish_at) <= julianday('now') AND NOT EXISTS (SELECT 1 FROM assignment_submissions sub WHERE sub.score_item_id = si.id AND sub.student_id = s.id) AND NOT EXISTS (SELECT 1 FROM student_item_scores sis WHERE sis.score_item_id = si.id AND sis.student_id = s.id)) THEN 'ร' END FROM (SELECT COUNT(*) AS marked, CASE WHEN COUNT(*) = 0 THEN NULL ELSE 1.0 * SUM(par.status IN ('present', 'late', 'leave')) / COUNT(*) END AS rate FROM period_attendance_records par JOIN schedule_entries se ON se.id = par.schedule_entry_id WHERE se.teaching_assignment_id = ta.id AND par.student_id = s.id) m)) IS NOT NULL;

CREATE TABLE _si_assert (ok INTEGER CHECK (ok = 1));
INSERT INTO _si_assert SELECT 0 WHERE EXISTS (
  SELECT 1 FROM _si_guard g WHERE g.n IS NOT (
    SELECT CASE g.k
      WHEN 'student_item_scores' THEN (SELECT COUNT(*) FROM student_item_scores)
      WHEN 'assignment_attachments' THEN (SELECT COUNT(*) FROM assignment_attachments)
      WHEN 'assignment_submissions' THEN (SELECT COUNT(*) FROM assignment_submissions)
      WHEN 'practice_score_configs' THEN (SELECT COUNT(*) FROM practice_score_configs)
      WHEN 'submission_attachments' THEN (SELECT COUNT(*) FROM submission_attachments)
      WHEN 'score_items' THEN (SELECT COUNT(*) FROM score_items)
      WHEN 'exam_session_sets.gradebook_item_id' THEN (SELECT COUNT(gradebook_item_id) FROM exam_session_sets)
      WHEN 'exam_sessions.gradebook_item_id' THEN (SELECT COUNT(gradebook_item_id) FROM exam_sessions)
      WHEN 'line_notifications.score_item_id' THEN (SELECT COUNT(score_item_id) FROM line_notifications)
    END));
DROP TABLE _si_assert;
DROP TABLE _si_guard;
