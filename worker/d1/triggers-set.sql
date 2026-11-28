-- Hand port of the Postgres BEFORE triggers that set fields of the new row (SQLite cannot change NEW in a BEFORE trigger, so each is an
-- AFTER trigger that fixes the row it just wrote; recursive triggers are off, and inside one transaction the result equals Postgres').
-- Caveat: the generic audit trigger sees the row before the fix and is followed by one extra UPDATE entry when a fix changed something.
-- Load after triggers.sql. Postgres sources: lock_attendance_to_leave, lock_period_attendance_to_leave, exam_sessions_close_from_duration,
-- subjects_apply_cover_id, set_card_frozen_by, exam_attempts_set_holder.

-- an approved student leave covering the date forces status 'leave'
CREATE TRIGGER st_attendance_records_leave_ins AFTER INSERT ON attendance_records FOR EACH ROW BEGIN
  UPDATE attendance_records SET status = 'leave' WHERE rowid = NEW.rowid AND status IS NOT 'leave'
    AND EXISTS (SELECT 1 FROM student_leave_requests slr WHERE slr.student_id = NEW.student_id AND slr.status = 'approved' AND NEW.date BETWEEN slr.start_date AND slr.end_date);
END;
CREATE TRIGGER st_attendance_records_leave_upd AFTER UPDATE ON attendance_records FOR EACH ROW BEGIN
  UPDATE attendance_records SET status = 'leave' WHERE rowid = NEW.rowid AND status IS NOT 'leave'
    AND EXISTS (SELECT 1 FROM student_leave_requests slr WHERE slr.student_id = NEW.student_id AND slr.status = 'approved' AND NEW.date BETWEEN slr.start_date AND slr.end_date);
END;
CREATE TRIGGER st_period_attendance_records_leave_ins AFTER INSERT ON period_attendance_records FOR EACH ROW BEGIN
  UPDATE period_attendance_records SET status = 'leave' WHERE rowid = NEW.rowid AND status IS NOT 'leave'
    AND EXISTS (SELECT 1 FROM student_leave_requests slr WHERE slr.student_id = NEW.student_id AND slr.status = 'approved' AND NEW.date BETWEEN slr.start_date AND slr.end_date);
END;
CREATE TRIGGER st_period_attendance_records_leave_upd AFTER UPDATE ON period_attendance_records FOR EACH ROW BEGIN
  UPDATE period_attendance_records SET status = 'leave' WHERE rowid = NEW.rowid AND status IS NOT 'leave'
    AND EXISTS (SELECT 1 FROM student_leave_requests slr WHERE slr.student_id = NEW.student_id AND slr.status = 'approved' AND NEW.date BETWEEN slr.start_date AND slr.end_date);
END;

-- closes_at = opens_at + duration
CREATE TRIGGER st_exam_sessions_close_ins AFTER INSERT ON exam_sessions FOR EACH ROW WHEN NEW.opens_at IS NOT NULL AND NEW.duration_minutes IS NOT NULL BEGIN
  UPDATE exam_sessions SET closes_at = strftime('%Y-%m-%dT%H:%M:%fZ', NEW.opens_at, '+' || NEW.duration_minutes || ' minutes') WHERE rowid = NEW.rowid;
END;
CREATE TRIGGER st_exam_sessions_close_upd AFTER UPDATE ON exam_sessions FOR EACH ROW WHEN NEW.opens_at IS NOT NULL AND NEW.duration_minutes IS NOT NULL BEGIN
  UPDATE exam_sessions SET closes_at = strftime('%Y-%m-%dT%H:%M:%fZ', NEW.opens_at, '+' || NEW.duration_minutes || ' minutes') WHERE rowid = NEW.rowid
    AND closes_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ', NEW.opens_at, '+' || NEW.duration_minutes || ' minutes');
END;

-- cover_path follows cover_id
CREATE TRIGGER st_subjects_cover_ins AFTER INSERT ON subjects FOR EACH ROW WHEN NEW.cover_id IS NOT NULL BEGIN
  UPDATE subjects SET cover_path = 'lib/' || NEW.cover_id WHERE rowid = NEW.rowid;
END;
CREATE TRIGGER st_subjects_cover_upd AFTER UPDATE ON subjects FOR EACH ROW WHEN NEW.cover_id IS NOT NULL BEGIN
  UPDATE subjects SET cover_path = 'lib/' || NEW.cover_id WHERE rowid = NEW.rowid AND cover_path IS NOT 'lib/' || NEW.cover_id;
END;

-- who froze a card: cleared when unfrozen; 'school' or 'parent' when it becomes frozen (_can_issue_qr inlined, actor from _ctx)
CREATE TRIGGER st_student_cards_frozen_by AFTER UPDATE ON student_cards FOR EACH ROW BEGIN
  UPDATE student_cards SET frozen_by = NULL WHERE rowid = NEW.rowid AND NEW.status <> 'frozen' AND frozen_by IS NOT NULL;
  UPDATE student_cards SET frozen_by = CASE WHEN
      EXISTS (SELECT 1 FROM profile_roles WHERE profile_id = (SELECT uid FROM _ctx) AND role IN ('super_admin', 'director', 'staff'))
      OR EXISTS (SELECT 1 FROM students s JOIN profiles p ON p.id = (SELECT uid FROM _ctx) AND p.department_id = s.department_id
                 JOIN profile_roles r ON r.profile_id = p.id AND r.role = 'dept_director' WHERE s.id = NEW.student_id)
    THEN 'school' ELSE 'parent' END
  WHERE rowid = NEW.rowid AND NEW.status = 'frozen' AND OLD.status IS NOT 'frozen';
END;

-- a new exam attempt belongs to the session that creates it
CREATE TRIGGER st_exam_attempts_holder AFTER INSERT ON exam_attempts FOR EACH ROW BEGIN
  UPDATE exam_attempts SET holder_session = NULLIF((SELECT sid FROM _ctx), ''), holder_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE rowid = NEW.rowid;
END;

-- the CHECK ((opens_at IS NULL) = (closes_at IS NULL)) of exam_sessions, evaluated on what the trigger above will store
CREATE TRIGGER st_exam_sessions_window_ins BEFORE INSERT ON exam_sessions FOR EACH ROW BEGIN
  SELECT RAISE(ABORT, 'opens_at and closes_at must both be set or both be null')
  WHERE (NEW.opens_at IS NULL) <> (CASE WHEN NEW.opens_at IS NOT NULL AND NEW.duration_minutes IS NOT NULL THEN 0 ELSE NEW.closes_at IS NULL END);
END;
CREATE TRIGGER st_exam_sessions_window_upd BEFORE UPDATE ON exam_sessions FOR EACH ROW BEGIN
  SELECT RAISE(ABORT, 'opens_at and closes_at must both be set or both be null')
  WHERE (NEW.opens_at IS NULL) <> (CASE WHEN NEW.opens_at IS NOT NULL AND NEW.duration_minutes IS NOT NULL THEN 0 ELSE NEW.closes_at IS NULL END);
END;
