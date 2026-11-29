-- Hand port of the Postgres BEFORE triggers that set fields of the new row (SQLite cannot change NEW in a BEFORE trigger, so each is an
-- AFTER trigger that fixes the row it just wrote; recursive triggers are off, and inside one transaction the result equals Postgres').
-- Caveat: the generic audit trigger sees the row before the fix and is followed by one extra UPDATE entry when a fix changed something.
-- Load after triggers.sql. Postgres sources: lock_attendance_to_leave, lock_period_attendance_to_leave, exam_sessions_close_from_duration,
-- subjects_apply_cover_id, set_card_frozen_by, exam_attempts_set_holder.

-- an approved student leave covering the date forces status 'leave'
CREATE TRIGGER st_attendance_records_leave_ins AFTER INSERT ON attendance_records FOR EACH ROW BEGIN
  UPDATE _ctx SET fixing = 1;
  UPDATE attendance_records SET status = 'leave' WHERE rowid = NEW.rowid AND status IS NOT 'leave'
    AND EXISTS (SELECT 1 FROM student_leave_requests slr WHERE slr.student_id = NEW.student_id AND slr.status = 'approved' AND NEW.date BETWEEN slr.start_date AND slr.end_date);
  UPDATE _ctx SET fixing = 0;
END;
CREATE TRIGGER st_attendance_records_leave_upd AFTER UPDATE ON attendance_records FOR EACH ROW BEGIN
  UPDATE _ctx SET fixing = 1;
  UPDATE attendance_records SET status = 'leave' WHERE rowid = NEW.rowid AND status IS NOT 'leave'
    AND EXISTS (SELECT 1 FROM student_leave_requests slr WHERE slr.student_id = NEW.student_id AND slr.status = 'approved' AND NEW.date BETWEEN slr.start_date AND slr.end_date);
  UPDATE _ctx SET fixing = 0;
END;
CREATE TRIGGER st_period_attendance_records_leave_ins AFTER INSERT ON period_attendance_records FOR EACH ROW BEGIN
  UPDATE _ctx SET fixing = 1;
  UPDATE period_attendance_records SET status = 'leave' WHERE rowid = NEW.rowid AND status IS NOT 'leave'
    AND EXISTS (SELECT 1 FROM student_leave_requests slr WHERE slr.student_id = NEW.student_id AND slr.status = 'approved' AND NEW.date BETWEEN slr.start_date AND slr.end_date);
  UPDATE _ctx SET fixing = 0;
END;
CREATE TRIGGER st_period_attendance_records_leave_upd AFTER UPDATE ON period_attendance_records FOR EACH ROW BEGIN
  UPDATE _ctx SET fixing = 1;
  UPDATE period_attendance_records SET status = 'leave' WHERE rowid = NEW.rowid AND status IS NOT 'leave'
    AND EXISTS (SELECT 1 FROM student_leave_requests slr WHERE slr.student_id = NEW.student_id AND slr.status = 'approved' AND NEW.date BETWEEN slr.start_date AND slr.end_date);
  UPDATE _ctx SET fixing = 0;
END;

-- closes_at = opens_at + duration
CREATE TRIGGER st_exam_sessions_close_ins AFTER INSERT ON exam_sessions FOR EACH ROW WHEN NEW.opens_at IS NOT NULL AND NEW.duration_minutes IS NOT NULL BEGIN
  UPDATE _ctx SET fixing = 1;
  UPDATE exam_sessions SET closes_at = strftime('%Y-%m-%dT%H:%M:%fZ', NEW.opens_at, '+' || NEW.duration_minutes || ' minutes') WHERE rowid = NEW.rowid;
  UPDATE _ctx SET fixing = 0;
END;
CREATE TRIGGER st_exam_sessions_close_upd AFTER UPDATE OF opens_at, duration_minutes ON exam_sessions FOR EACH ROW WHEN NEW.opens_at IS NOT NULL AND NEW.duration_minutes IS NOT NULL BEGIN
  UPDATE _ctx SET fixing = 1;
  UPDATE exam_sessions SET closes_at = strftime('%Y-%m-%dT%H:%M:%fZ', NEW.opens_at, '+' || NEW.duration_minutes || ' minutes') WHERE rowid = NEW.rowid
    AND closes_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ', NEW.opens_at, '+' || NEW.duration_minutes || ' minutes');
  UPDATE _ctx SET fixing = 0;
END;

-- cover_path follows cover_id
CREATE TRIGGER st_subjects_cover_ins AFTER INSERT ON subjects FOR EACH ROW WHEN NEW.cover_id IS NOT NULL BEGIN
  UPDATE _ctx SET fixing = 1;
  UPDATE subjects SET cover_path = 'lib/' || NEW.cover_id WHERE rowid = NEW.rowid;
  UPDATE _ctx SET fixing = 0;
END;
CREATE TRIGGER st_subjects_cover_upd AFTER UPDATE ON subjects FOR EACH ROW WHEN NEW.cover_id IS NOT NULL BEGIN
  UPDATE _ctx SET fixing = 1;
  UPDATE subjects SET cover_path = 'lib/' || NEW.cover_id WHERE rowid = NEW.rowid AND cover_path IS NOT 'lib/' || NEW.cover_id;
  UPDATE _ctx SET fixing = 0;
END;

-- who froze a card: cleared when unfrozen; 'school' or 'parent' when it becomes frozen (_can_issue_qr inlined, actor from _ctx)
CREATE TRIGGER st_student_cards_frozen_by AFTER UPDATE ON student_cards FOR EACH ROW BEGIN
  UPDATE _ctx SET fixing = 1;
  UPDATE student_cards SET frozen_by = NULL WHERE rowid = NEW.rowid AND NEW.status <> 'frozen' AND frozen_by IS NOT NULL;
  UPDATE student_cards SET frozen_by = CASE WHEN
      EXISTS (SELECT 1 FROM profile_roles WHERE profile_id = (SELECT uid FROM _ctx) AND role IN ('super_admin', 'director', 'staff'))
      OR EXISTS (SELECT 1 FROM students s JOIN profiles p ON p.id = (SELECT uid FROM _ctx) AND p.department_id = s.department_id
                 JOIN profile_roles r ON r.profile_id = p.id AND r.role = 'dept_director' WHERE s.id = NEW.student_id)
    THEN 'school' ELSE 'parent' END
  WHERE rowid = NEW.rowid AND NEW.status = 'frozen' AND OLD.status IS NOT 'frozen';
  UPDATE _ctx SET fixing = 0;
END;

-- a new exam attempt belongs to the session that creates it
CREATE TRIGGER st_exam_attempts_holder AFTER INSERT ON exam_attempts FOR EACH ROW BEGIN
  UPDATE _ctx SET fixing = 1;
  UPDATE exam_attempts SET holder_session = NULLIF((SELECT sid FROM _ctx), ''), holder_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE rowid = NEW.rowid;
  UPDATE _ctx SET fixing = 0;
END;

-- the CHECK ((opens_at IS NULL) = (closes_at IS NULL)) of exam_sessions, evaluated on what the trigger above will store
CREATE TRIGGER st_exam_sessions_window_ins BEFORE INSERT ON exam_sessions FOR EACH ROW BEGIN
  SELECT RAISE(ABORT, 'opens_at and closes_at must both be set or both be null')
  WHERE (NEW.opens_at IS NULL) <> (CASE WHEN NEW.opens_at IS NOT NULL AND NEW.duration_minutes IS NOT NULL THEN 0 ELSE NEW.closes_at IS NULL END);
END;
CREATE TRIGGER st_exam_sessions_order_ins BEFORE INSERT ON exam_sessions FOR EACH ROW BEGIN
  SELECT RAISE(ABORT, 'closes_at must be after opens_at')
  WHERE NEW.opens_at IS NOT NULL AND COALESCE(CASE WHEN NEW.duration_minutes IS NOT NULL THEN strftime('%Y-%m-%dT%H:%M:%fZ', NEW.opens_at, '+' || NEW.duration_minutes || ' minutes') ELSE NEW.closes_at END, NEW.opens_at) <= NEW.opens_at;
END;
CREATE TRIGGER st_exam_sessions_order_upd BEFORE UPDATE OF closes_at ON exam_sessions FOR EACH ROW BEGIN
  SELECT RAISE(ABORT, 'closes_at must be after opens_at')
  WHERE NEW.opens_at IS NOT NULL AND COALESCE(NEW.closes_at, NEW.opens_at) <= NEW.opens_at;
END;
CREATE TRIGGER st_exam_sessions_order_upd2 BEFORE UPDATE OF opens_at, duration_minutes ON exam_sessions FOR EACH ROW BEGIN
  SELECT RAISE(ABORT, 'closes_at must be after opens_at')
  WHERE NEW.opens_at IS NOT NULL AND COALESCE(CASE WHEN NEW.duration_minutes IS NOT NULL THEN strftime('%Y-%m-%dT%H:%M:%fZ', NEW.opens_at, '+' || NEW.duration_minutes || ' minutes') ELSE NEW.closes_at END, NEW.opens_at) <= NEW.opens_at;
END;
CREATE TRIGGER st_exam_sessions_window_upd BEFORE UPDATE ON exam_sessions FOR EACH ROW BEGIN
  SELECT RAISE(ABORT, 'opens_at and closes_at must both be set or both be null')
  WHERE (NEW.opens_at IS NULL) <> (CASE WHEN NEW.opens_at IS NOT NULL AND NEW.duration_minutes IS NOT NULL THEN 0 ELSE NEW.closes_at IS NULL END);
END;

-- attendance_covers (check_attendance_cover_insert, set half): a proposal always starts pending, proposed by the caller.
-- The validation half is generated (triggers-validate.sql).
CREATE TRIGGER st_attendance_covers_propose AFTER INSERT ON attendance_covers FOR EACH ROW BEGIN
  UPDATE _ctx SET fixing = 1;
  UPDATE attendance_covers SET status = 'pending', proposed_by = (SELECT uid FROM _ctx) WHERE rowid = NEW.rowid;
  UPDATE _ctx SET fixing = 0;
END;

-- exam_topic_sets (exam_topic_sets_guard, set half, INSERT only): unless the approval RPC set helix.exam_approval=1, a new set is
-- 'approved' by the caller when they are a dept_head/dept_director (is_exam_self_approver()), else 'draft'.
CREATE TRIGGER st_exam_topic_sets_approval AFTER INSERT ON exam_topic_sets FOR EACH ROW
WHEN COALESCE(json_extract((SELECT settings FROM _ctx), '$."helix.exam_approval"'), '') <> '1' BEGIN
  UPDATE _ctx SET fixing = 1;
  UPDATE exam_topic_sets SET
    approval_status = CASE WHEN EXISTS (SELECT 1 FROM profile_roles WHERE profile_id = (SELECT uid FROM _ctx) AND role IN ('dept_head', 'dept_director')) THEN 'approved' ELSE 'draft' END,
    approved_by = CASE WHEN EXISTS (SELECT 1 FROM profile_roles WHERE profile_id = (SELECT uid FROM _ctx) AND role IN ('dept_head', 'dept_director')) THEN (SELECT uid FROM _ctx) END,
    approved_at = CASE WHEN EXISTS (SELECT 1 FROM profile_roles WHERE profile_id = (SELECT uid FROM _ctx) AND role IN ('dept_head', 'dept_director')) THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') END,
    approval_note = NULL
  WHERE rowid = NEW.rowid;
  UPDATE _ctx SET fixing = 0;
END;

-- doc_print_requests_before: department comes from the file's subject, status starts 'pending'; identity columns never change;
-- status change to 'printed' stamps printed_by/at, any other status change clears them
CREATE TRIGGER st_doc_print_requests_ins AFTER INSERT ON doc_print_requests FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  UPDATE _ctx SET fixing = 1;
  UPDATE doc_print_requests SET status = 'pending', printed_by = NULL, printed_at = NULL,
    department_id = (SELECT s.department_id FROM doc_files f JOIN doc_lessons l ON l.id = f.lesson_id JOIN subjects s ON s.id = l.subject_id WHERE f.id = NEW.doc_file_id)
  WHERE rowid = NEW.rowid;
  UPDATE _ctx SET fixing = 0;
END;
CREATE TRIGGER st_doc_print_requests_upd AFTER UPDATE ON doc_print_requests FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  UPDATE _ctx SET fixing = 1;
  UPDATE doc_print_requests SET doc_file_id = OLD.doc_file_id, department_id = OLD.department_id, requested_by = OLD.requested_by,
    printed_by = CASE WHEN NEW.status = OLD.status THEN NEW.printed_by WHEN NEW.status = 'printed' THEN (SELECT uid FROM _ctx LIMIT 1) END,
    printed_at = CASE WHEN NEW.status = OLD.status THEN NEW.printed_at WHEN NEW.status = 'printed' THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') END
  WHERE rowid = NEW.rowid;
  UPDATE _ctx SET fixing = 0;
END;

-- check_schedule_entry (validation; messages cannot carry the formatted values)
CREATE TRIGGER vt_schedule_entries_check_ins BEFORE INSERT ON schedule_entries FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  SELECT RAISE(ABORT, 'no period_definitions row for this slot') WHERE 1 AND (SELECT period_type FROM period_definitions WHERE department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = NEW.teaching_assignment_id) AND day_of_week = NEW.day_of_week AND period_no = NEW.period_no AND (grade_level_id = (SELECT gl.id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = NEW.teaching_assignment_id) OR grade_level_id IS NULL) ORDER BY grade_level_id IS NULL LIMIT 1) IS NULL;
  SELECT RAISE(ABORT, 'period is not a teaching period') WHERE 1 AND (SELECT period_type FROM period_definitions WHERE department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = NEW.teaching_assignment_id) AND day_of_week = NEW.day_of_week AND period_no = NEW.period_no AND (grade_level_id = (SELECT gl.id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = NEW.teaching_assignment_id) OR grade_level_id IS NULL) ORDER BY grade_level_id IS NULL LIMIT 1) IS NOT NULL AND (SELECT period_type FROM period_definitions WHERE department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = NEW.teaching_assignment_id) AND day_of_week = NEW.day_of_week AND period_no = NEW.period_no AND (grade_level_id = (SELECT gl.id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = NEW.teaching_assignment_id) OR grade_level_id IS NULL) ORDER BY grade_level_id IS NULL LIMIT 1) <> 'teaching';
  SELECT RAISE(ABORT, 'schedule conflict: teacher or classroom already booked') WHERE 1 AND EXISTS (SELECT 1 FROM schedule_entries se JOIN teaching_assignments ta2 ON ta2.id = se.teaching_assignment_id WHERE se.id <> NEW.id AND se.day_of_week = NEW.day_of_week AND se.period_no = NEW.period_no AND ta2.academic_year = (SELECT ta.academic_year FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) AND ta2.term IS (SELECT ta.term FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) AND (ta2.teacher_id = (SELECT ta.teacher_id FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) OR ta2.classroom_id = (SELECT ta.classroom_id FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id)) AND NOT ((SELECT ta.group_id FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) IS NOT NULL AND ta2.group_id = (SELECT ta.group_id FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id)));
  SELECT RAISE(ABORT, 'room belongs to a different department than the assignment') WHERE NEW.room_id IS NOT NULL AND (SELECT department_id FROM rooms WHERE id = NEW.room_id) IS NOT (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = NEW.teaching_assignment_id);
  SELECT RAISE(ABORT, 'room conflict: room already booked') WHERE NEW.room_id IS NOT NULL AND EXISTS (SELECT 1 FROM schedule_entries se JOIN teaching_assignments ta2 ON ta2.id = se.teaching_assignment_id WHERE se.id <> NEW.id AND se.room_id = NEW.room_id AND se.day_of_week = NEW.day_of_week AND se.period_no = NEW.period_no AND ta2.academic_year = (SELECT ta.academic_year FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) AND ta2.term IS (SELECT ta.term FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) AND ta2.classroom_id <> (SELECT ta.classroom_id FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) AND NOT ((SELECT ta.group_id FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) IS NOT NULL AND ta2.group_id = (SELECT ta.group_id FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id)));
  SELECT RAISE(ABORT, 'no academic_terms row for this department/year - set up the academic term first') WHERE (SELECT COUNT(*) FROM academic_terms WHERE department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = NEW.teaching_assignment_id) AND academic_year = (SELECT ta.academic_year FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) AND ((SELECT ta.term FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) IS NULL OR term_type = CASE (SELECT ta.term FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) WHEN 1 THEN 'term1' ELSE 'term2' END)) = 0;
  SELECT RAISE(ABORT, 'academic term is locked/archived') WHERE (SELECT COUNT(*) FROM academic_terms WHERE department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = NEW.teaching_assignment_id) AND academic_year = (SELECT ta.academic_year FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) AND ((SELECT ta.term FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) IS NULL OR term_type = CASE (SELECT ta.term FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) WHEN 1 THEN 'term1' ELSE 'term2' END) AND status IN ('locked', 'archived')) > 0;
END;
CREATE TRIGGER vt_schedule_entries_check_upd BEFORE UPDATE ON schedule_entries FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  SELECT RAISE(ABORT, 'no period_definitions row for this slot') WHERE (OLD.teaching_assignment_id <> NEW.teaching_assignment_id OR OLD.day_of_week <> NEW.day_of_week OR OLD.period_no <> NEW.period_no) AND (SELECT period_type FROM period_definitions WHERE department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = NEW.teaching_assignment_id) AND day_of_week = NEW.day_of_week AND period_no = NEW.period_no AND (grade_level_id = (SELECT gl.id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = NEW.teaching_assignment_id) OR grade_level_id IS NULL) ORDER BY grade_level_id IS NULL LIMIT 1) IS NULL;
  SELECT RAISE(ABORT, 'period is not a teaching period') WHERE (OLD.teaching_assignment_id <> NEW.teaching_assignment_id OR OLD.day_of_week <> NEW.day_of_week OR OLD.period_no <> NEW.period_no) AND (SELECT period_type FROM period_definitions WHERE department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = NEW.teaching_assignment_id) AND day_of_week = NEW.day_of_week AND period_no = NEW.period_no AND (grade_level_id = (SELECT gl.id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = NEW.teaching_assignment_id) OR grade_level_id IS NULL) ORDER BY grade_level_id IS NULL LIMIT 1) IS NOT NULL AND (SELECT period_type FROM period_definitions WHERE department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = NEW.teaching_assignment_id) AND day_of_week = NEW.day_of_week AND period_no = NEW.period_no AND (grade_level_id = (SELECT gl.id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = NEW.teaching_assignment_id) OR grade_level_id IS NULL) ORDER BY grade_level_id IS NULL LIMIT 1) <> 'teaching';
  SELECT RAISE(ABORT, 'schedule conflict: teacher or classroom already booked') WHERE (OLD.teaching_assignment_id <> NEW.teaching_assignment_id OR OLD.day_of_week <> NEW.day_of_week OR OLD.period_no <> NEW.period_no) AND EXISTS (SELECT 1 FROM schedule_entries se JOIN teaching_assignments ta2 ON ta2.id = se.teaching_assignment_id WHERE se.id <> NEW.id AND se.day_of_week = NEW.day_of_week AND se.period_no = NEW.period_no AND ta2.academic_year = (SELECT ta.academic_year FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) AND ta2.term IS (SELECT ta.term FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) AND (ta2.teacher_id = (SELECT ta.teacher_id FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) OR ta2.classroom_id = (SELECT ta.classroom_id FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id)) AND NOT ((SELECT ta.group_id FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) IS NOT NULL AND ta2.group_id = (SELECT ta.group_id FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id)));
  SELECT RAISE(ABORT, 'room belongs to a different department than the assignment') WHERE NEW.room_id IS NOT NULL AND (SELECT department_id FROM rooms WHERE id = NEW.room_id) IS NOT (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = NEW.teaching_assignment_id);
  SELECT RAISE(ABORT, 'room conflict: room already booked') WHERE NEW.room_id IS NOT NULL AND EXISTS (SELECT 1 FROM schedule_entries se JOIN teaching_assignments ta2 ON ta2.id = se.teaching_assignment_id WHERE se.id <> NEW.id AND se.room_id = NEW.room_id AND se.day_of_week = NEW.day_of_week AND se.period_no = NEW.period_no AND ta2.academic_year = (SELECT ta.academic_year FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) AND ta2.term IS (SELECT ta.term FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) AND ta2.classroom_id <> (SELECT ta.classroom_id FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) AND NOT ((SELECT ta.group_id FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) IS NOT NULL AND ta2.group_id = (SELECT ta.group_id FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id)));
  SELECT RAISE(ABORT, 'no academic_terms row for this department/year - set up the academic term first') WHERE (SELECT COUNT(*) FROM academic_terms WHERE department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = NEW.teaching_assignment_id) AND academic_year = (SELECT ta.academic_year FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) AND ((SELECT ta.term FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) IS NULL OR term_type = CASE (SELECT ta.term FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) WHEN 1 THEN 'term1' ELSE 'term2' END)) = 0;
  SELECT RAISE(ABORT, 'academic term is locked/archived') WHERE (SELECT COUNT(*) FROM academic_terms WHERE department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = NEW.teaching_assignment_id) AND academic_year = (SELECT ta.academic_year FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) AND ((SELECT ta.term FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) IS NULL OR term_type = CASE (SELECT ta.term FROM teaching_assignments ta WHERE ta.id = NEW.teaching_assignment_id) WHEN 1 THEN 'term1' ELSE 'term2' END) AND status IN ('locked', 'archived')) > 0;
END;
CREATE TRIGGER vt_schedule_entries_check_del BEFORE DELETE ON schedule_entries FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  SELECT RAISE(ABORT, 'academic term is locked/archived') WHERE (SELECT COUNT(*) FROM academic_terms WHERE department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = OLD.teaching_assignment_id) AND academic_year = (SELECT ta.academic_year FROM teaching_assignments ta WHERE ta.id = OLD.teaching_assignment_id) AND ((SELECT ta.term FROM teaching_assignments ta WHERE ta.id = OLD.teaching_assignment_id) IS NULL OR term_type = CASE (SELECT ta.term FROM teaching_assignments ta WHERE ta.id = OLD.teaching_assignment_id) WHEN 1 THEN 'term1' ELSE 'term2' END) AND status IN ('locked', 'archived')) > 0;
END;
