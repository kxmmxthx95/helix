-- Hand port of Postgres AFTER triggers that write OTHER tables. Load after triggers-set.sql.
-- Postgres sources: exam_sessions_first_room, exam_sessions_room_to_first_room, sync_student_leave_to_attendance.

-- 0..3650 for "every day in a range" (SQLite has no generate_series and cannot use WITH inside a trigger body)
CREATE TABLE IF NOT EXISTS _seq (n INTEGER PRIMARY KEY);
WITH RECURSIVE s(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM s WHERE n < 3650) INSERT OR IGNORE INTO _seq SELECT n FROM s;

-- every exam session starts with its room as room number 1
CREATE TRIGGER at_exam_sessions_first_room AFTER INSERT ON exam_sessions FOR EACH ROW BEGIN
  INSERT INTO exam_session_rooms (session_id, position, room_id) VALUES (NEW.id, 1, NEW.room_id);
END;
-- ...and changing the session's room moves room number 1
CREATE TRIGGER at_exam_sessions_room_sync AFTER UPDATE OF room_id ON exam_sessions FOR EACH ROW WHEN OLD.room_id IS NOT NEW.room_id BEGIN
  UPDATE exam_session_rooms SET room_id = NEW.room_id WHERE session_id = NEW.id AND position = 1 AND room_id IS NOT NEW.room_id;
END;

-- an approved student leave marks every weekday of the leave as 'leave' in the roll (existing marks are overwritten)
CREATE TRIGGER at_student_leave_to_attendance_ins AFTER INSERT ON student_leave_requests FOR EACH ROW WHEN NEW.status = 'approved' BEGIN
  INSERT INTO attendance_records (student_id, classroom_id, date, status, recorded_by)
  SELECT NEW.student_id, c.cid, date(NEW.start_date, '+' || n || ' days'), 'leave', NEW.approved_by
  FROM _seq, (SELECT (SELECT sce.classroom_id FROM student_classroom_enrollments sce
          WHERE sce.student_id = NEW.student_id
            AND sce.academic_year = COALESCE((SELECT at.academic_year FROM academic_terms at JOIN students s ON s.id = NEW.student_id
                 JOIN grade_levels gl ON gl.id = s.grade_level_id WHERE at.department_id = gl.department_id AND at.status = 'active'),
                 CAST(strftime('%Y', 'now') AS INTEGER) + 543)
          ORDER BY sce.created_at DESC LIMIT 1) AS cid) c
  WHERE c.cid IS NOT NULL AND n <= CAST(julianday(NEW.end_date) - julianday(NEW.start_date) AS INTEGER)
    AND strftime('%w', date(NEW.start_date, '+' || n || ' days')) NOT IN ('0', '6')
  ON CONFLICT (student_id, date) DO UPDATE SET status = 'leave', classroom_id = excluded.classroom_id, recorded_by = excluded.recorded_by;
END;
CREATE TRIGGER at_student_leave_to_attendance_upd AFTER UPDATE ON student_leave_requests FOR EACH ROW WHEN NEW.status = 'approved' AND OLD.status IS NOT 'approved' BEGIN
  INSERT INTO attendance_records (student_id, classroom_id, date, status, recorded_by)
  SELECT NEW.student_id, c.cid, date(NEW.start_date, '+' || n || ' days'), 'leave', NEW.approved_by
  FROM _seq, (SELECT (SELECT sce.classroom_id FROM student_classroom_enrollments sce
          WHERE sce.student_id = NEW.student_id
            AND sce.academic_year = COALESCE((SELECT at.academic_year FROM academic_terms at JOIN students s ON s.id = NEW.student_id
                 JOIN grade_levels gl ON gl.id = s.grade_level_id WHERE at.department_id = gl.department_id AND at.status = 'active'),
                 CAST(strftime('%Y', 'now') AS INTEGER) + 543)
          ORDER BY sce.created_at DESC LIMIT 1) AS cid) c
  WHERE c.cid IS NOT NULL AND n <= CAST(julianday(NEW.end_date) - julianday(NEW.start_date) AS INTEGER)
    AND strftime('%w', date(NEW.start_date, '+' || n || ' days')) NOT IN ('0', '6')
  ON CONFLICT (student_id, date) DO UPDATE SET status = 'leave', classroom_id = excluded.classroom_id, recorded_by = excluded.recorded_by;
END;

-- ===== batch 2: sync / integrity triggers (hand port) =====
-- pos_terminals: the terminal's profile follows the terminal's active flag
CREATE TRIGGER at_pos_terminal_sync_active AFTER UPDATE ON pos_terminals FOR EACH ROW WHEN NEW.profile_id IS NOT NULL BEGIN
  UPDATE profiles SET is_active = NEW.active WHERE id = NEW.profile_id;
END;

-- departments get their settings row
CREATE TRIGGER at_department_seed_settings AFTER INSERT ON departments FOR EACH ROW BEGIN
  INSERT INTO department_settings (department_id) VALUES (NEW.id);
END;

-- staff roles get an employee_positions row
CREATE TRIGGER at_profile_role_employee_position AFTER INSERT ON profile_roles FOR EACH ROW
WHEN NEW.role IN ('staff', 'teacher', 'dept_head', 'dept_director', 'director') BEGIN
  INSERT INTO employee_positions (profile_id) VALUES (NEW.profile_id) ON CONFLICT (profile_id) DO NOTHING;
END;

-- employee status history drives employee_positions + profiles.is_active
CREATE TRIGGER at_employee_status_sync AFTER INSERT ON employee_status_history FOR EACH ROW BEGIN
  INSERT INTO employee_positions (profile_id, employee_status, end_date)
  VALUES (NEW.profile_id, NEW.status, CASE WHEN NEW.status IN ('resigned', 'terminated') THEN NEW.effective_date END)
  ON CONFLICT (profile_id) DO UPDATE SET employee_status = excluded.employee_status, end_date = excluded.end_date,
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now');
  UPDATE profiles SET is_active = CASE WHEN NEW.status IN ('resigned', 'terminated') THEN NEW.effective_date >= date('now')
    ELSE NEW.status IN ('active', 'onboarding') END WHERE id = NEW.profile_id;
END;

-- student avatar mirrors to the profile
CREATE TRIGGER at_student_avatar_to_profile AFTER UPDATE ON students FOR EACH ROW
WHEN NEW.profile_id IS NOT NULL AND (NEW.avatar_path IS NULL OR NEW.avatar_path IS NOT OLD.avatar_path) BEGIN
  UPDATE profiles SET avatar_path = NEW.avatar_path WHERE id = NEW.profile_id AND avatar_path IS NOT NEW.avatar_path;
END;

-- approved no-return exit closes today's open clock-in
CREATE TRIGGER at_premises_exit_no_return AFTER UPDATE ON premises_exit_requests FOR EACH ROW
WHEN NEW.no_return AND NEW.status = 'approved' AND OLD.status IS NOT 'approved' BEGIN
  UPDATE time_clock_records SET clock_out_time = MAX(clock_in_time, NEW.exit_time), auto_clock_out = 1
  WHERE profile_id = NEW.profile_id AND date = NEW.date AND clock_in_time IS NOT NULL AND clock_out_time IS NULL;
END;

-- duty transfer decided: swap the duty on approval, tell the requester
CREATE TRIGGER at_duty_transfer_decision AFTER UPDATE ON duty_transfer_requests FOR EACH ROW
WHEN NEW.status IN ('approved', 'rejected_by_target', 'rejected_by_admin') BEGIN
  UPDATE duty_assignments SET staff_id = NEW.target_staff_id, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE id = NEW.assignment_id AND NEW.status = 'approved';
  INSERT INTO line_notifications (profile_id, message) VALUES (NEW.requester_id,
    'คำขอโอนเวร ' || (SELECT name FROM duty_points WHERE id = NEW.duty_point_id) || ' วันที่ '
    || substr(NEW.date, 9, 2) || '/' || substr(NEW.date, 6, 2) || '/' || substr(NEW.date, 1, 4)
    || CASE NEW.status WHEN 'approved' THEN ' ได้รับอนุมัติแล้ว' WHEN 'rejected_by_target' THEN ' ถูกปฏิเสธ' ELSE ' ไม่ได้รับอนุมัติจากแอดมิน' END);
END;

-- only one primary guardian per student: demote the others first (the partial unique index would reject otherwise)
CREATE TRIGGER bt_student_contacts_one_primary_ins BEFORE INSERT ON student_contacts FOR EACH ROW WHEN NEW.is_primary BEGIN
  UPDATE student_contacts SET is_primary = 0 WHERE student_id = NEW.student_id AND is_primary AND id IS NOT NEW.id;
END;
CREATE TRIGGER bt_student_contacts_one_primary_upd BEFORE UPDATE ON student_contacts FOR EACH ROW WHEN NEW.is_primary BEGIN
  UPDATE student_contacts SET is_primary = 0 WHERE student_id = NEW.student_id AND is_primary AND id IS NOT NEW.id;
END;

-- a period replaced by an academic event cannot be roll-called (message cannot carry the event name here)
CREATE TRIGGER bt_period_attendance_not_replaced_ins BEFORE INSERT ON period_attendance_records FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM (
  SELECT e.id FROM schedule_entries se
  JOIN teaching_assignments ta ON ta.id = se.teaching_assignment_id
  JOIN classrooms c ON c.id = ta.classroom_id
  JOIN grade_levels gl ON gl.id = c.grade_level_id
  JOIN academic_events e ON e.start_date <= NEW.date AND NEW.date <= e.end_date AND (NOT e.students_attend OR e.replaces_classes)
  WHERE se.id = NEW.schedule_entry_id
    AND (e.students_attend OR NOT EXISTS (
      SELECT 1 FROM academic_events o WHERE o.students_attend AND NOT o.replaces_classes AND o.start_date <= NEW.date AND NEW.date <= o.end_date
        AND (NOT EXISTS (SELECT 1 FROM academic_event_departments d WHERE d.event_id = o.id) OR EXISTS (SELECT 1 FROM academic_event_departments d WHERE d.event_id = o.id AND d.department_id = gl.department_id))
        AND (NOT EXISTS (SELECT 1 FROM academic_event_grade_levels g WHERE g.event_id = o.id) OR EXISTS (SELECT 1 FROM academic_event_grade_levels g WHERE g.event_id = o.id AND g.grade_level_id = gl.id))))
    AND (NOT e.students_attend OR e.start_time IS NULL OR EXISTS (
      SELECT 1 FROM (SELECT pd.start_time, pd.end_time FROM period_definitions pd
         WHERE pd.department_id = gl.department_id AND pd.day_of_week = se.day_of_week AND pd.period_no = se.period_no
           AND (pd.grade_level_id IS NULL OR pd.grade_level_id = gl.id) ORDER BY (pd.grade_level_id IS NULL) LIMIT 1) p
      WHERE p.start_time < e.end_time AND e.start_time < p.end_time))
    AND (NOT EXISTS (SELECT 1 FROM academic_event_departments d WHERE d.event_id = e.id) OR EXISTS (SELECT 1 FROM academic_event_departments d WHERE d.event_id = e.id AND d.department_id = gl.department_id))
    AND (NOT EXISTS (SELECT 1 FROM academic_event_grade_levels g WHERE g.event_id = e.id) OR EXISTS (SELECT 1 FROM academic_event_grade_levels g WHERE g.event_id = e.id AND g.grade_level_id = gl.id))
  LIMIT 1)) BEGIN SELECT RAISE(ABORT, 'คาบนี้ถูกแทนด้วยกิจกรรม ไม่ต้องเช็คชื่อ'); END;
CREATE TRIGGER bt_period_attendance_not_replaced_upd BEFORE UPDATE ON period_attendance_records FOR EACH ROW
WHEN EXISTS (SELECT 1 FROM (
  SELECT e.id FROM schedule_entries se
  JOIN teaching_assignments ta ON ta.id = se.teaching_assignment_id
  JOIN classrooms c ON c.id = ta.classroom_id
  JOIN grade_levels gl ON gl.id = c.grade_level_id
  JOIN academic_events e ON e.start_date <= NEW.date AND NEW.date <= e.end_date AND (NOT e.students_attend OR e.replaces_classes)
  WHERE se.id = NEW.schedule_entry_id
    AND (e.students_attend OR NOT EXISTS (
      SELECT 1 FROM academic_events o WHERE o.students_attend AND NOT o.replaces_classes AND o.start_date <= NEW.date AND NEW.date <= o.end_date
        AND (NOT EXISTS (SELECT 1 FROM academic_event_departments d WHERE d.event_id = o.id) OR EXISTS (SELECT 1 FROM academic_event_departments d WHERE d.event_id = o.id AND d.department_id = gl.department_id))
        AND (NOT EXISTS (SELECT 1 FROM academic_event_grade_levels g WHERE g.event_id = o.id) OR EXISTS (SELECT 1 FROM academic_event_grade_levels g WHERE g.event_id = o.id AND g.grade_level_id = gl.id))))
    AND (NOT e.students_attend OR e.start_time IS NULL OR EXISTS (
      SELECT 1 FROM (SELECT pd.start_time, pd.end_time FROM period_definitions pd
         WHERE pd.department_id = gl.department_id AND pd.day_of_week = se.day_of_week AND pd.period_no = se.period_no
           AND (pd.grade_level_id IS NULL OR pd.grade_level_id = gl.id) ORDER BY (pd.grade_level_id IS NULL) LIMIT 1) p
      WHERE p.start_time < e.end_time AND e.start_time < p.end_time))
    AND (NOT EXISTS (SELECT 1 FROM academic_event_departments d WHERE d.event_id = e.id) OR EXISTS (SELECT 1 FROM academic_event_departments d WHERE d.event_id = e.id AND d.department_id = gl.department_id))
    AND (NOT EXISTS (SELECT 1 FROM academic_event_grade_levels g WHERE g.event_id = e.id) OR EXISTS (SELECT 1 FROM academic_event_grade_levels g WHERE g.event_id = e.id AND g.grade_level_id = gl.id))
  LIMIT 1)) BEGIN SELECT RAISE(ABORT, 'คาบนี้ถูกแทนด้วยกิจกรรม ไม่ต้องเช็คชื่อ'); END;

-- every period of the day is 'leave' -> the daily roll says 'leave'; otherwise an unjustified daily 'leave' is removed
CREATE TRIGGER at_period_attendance_to_daily_ins AFTER INSERT ON period_attendance_records FOR EACH ROW BEGIN
  INSERT INTO attendance_records (student_id, classroom_id, date, status, recorded_by)
  SELECT NEW.student_id, x.cid, NEW.date, 'leave', NEW.recorded_by FROM (SELECT ta.classroom_id cid, ta.academic_year yr, ta.term tm, se.day_of_week dow FROM schedule_entries se JOIN teaching_assignments ta ON ta.id = se.teaching_assignment_id WHERE se.id = NEW.schedule_entry_id) x WHERE (SELECT COUNT(*) FROM schedule_entries se2 JOIN teaching_assignments ta2 ON ta2.id = se2.teaching_assignment_id WHERE ta2.classroom_id = x.cid AND ta2.academic_year = x.yr AND ta2.term IS x.tm AND se2.day_of_week = x.dow) > 0 AND (SELECT COUNT(*) FROM period_attendance_records par JOIN schedule_entries se3 ON se3.id = par.schedule_entry_id JOIN teaching_assignments ta3 ON ta3.id = se3.teaching_assignment_id WHERE par.student_id = NEW.student_id AND par.date = NEW.date AND par.status = 'leave' AND ta3.classroom_id = x.cid AND ta3.academic_year = x.yr AND ta3.term IS x.tm AND se3.day_of_week = x.dow) = (SELECT COUNT(*) FROM schedule_entries se2 JOIN teaching_assignments ta2 ON ta2.id = se2.teaching_assignment_id WHERE ta2.classroom_id = x.cid AND ta2.academic_year = x.yr AND ta2.term IS x.tm AND se2.day_of_week = x.dow)
  ON CONFLICT (student_id, date) DO UPDATE SET status = 'leave', classroom_id = excluded.classroom_id, recorded_by = excluded.recorded_by;
  DELETE FROM attendance_records WHERE student_id = NEW.student_id AND date = NEW.date AND status = 'leave'
    AND NOT EXISTS (SELECT 1 FROM student_leave_requests slr WHERE slr.student_id = NEW.student_id AND slr.status = 'approved' AND NEW.date BETWEEN slr.start_date AND slr.end_date)
    AND NOT EXISTS (SELECT 1 FROM (SELECT ta.classroom_id cid, ta.academic_year yr, ta.term tm, se.day_of_week dow FROM schedule_entries se JOIN teaching_assignments ta ON ta.id = se.teaching_assignment_id WHERE se.id = NEW.schedule_entry_id) x WHERE (SELECT COUNT(*) FROM schedule_entries se2 JOIN teaching_assignments ta2 ON ta2.id = se2.teaching_assignment_id WHERE ta2.classroom_id = x.cid AND ta2.academic_year = x.yr AND ta2.term IS x.tm AND se2.day_of_week = x.dow) > 0 AND (SELECT COUNT(*) FROM period_attendance_records par JOIN schedule_entries se3 ON se3.id = par.schedule_entry_id JOIN teaching_assignments ta3 ON ta3.id = se3.teaching_assignment_id WHERE par.student_id = NEW.student_id AND par.date = NEW.date AND par.status = 'leave' AND ta3.classroom_id = x.cid AND ta3.academic_year = x.yr AND ta3.term IS x.tm AND se3.day_of_week = x.dow) = (SELECT COUNT(*) FROM schedule_entries se2 JOIN teaching_assignments ta2 ON ta2.id = se2.teaching_assignment_id WHERE ta2.classroom_id = x.cid AND ta2.academic_year = x.yr AND ta2.term IS x.tm AND se2.day_of_week = x.dow));
END;
CREATE TRIGGER at_period_attendance_to_daily_upd AFTER UPDATE ON period_attendance_records FOR EACH ROW BEGIN
  INSERT INTO attendance_records (student_id, classroom_id, date, status, recorded_by)
  SELECT NEW.student_id, x.cid, NEW.date, 'leave', NEW.recorded_by FROM (SELECT ta.classroom_id cid, ta.academic_year yr, ta.term tm, se.day_of_week dow FROM schedule_entries se JOIN teaching_assignments ta ON ta.id = se.teaching_assignment_id WHERE se.id = NEW.schedule_entry_id) x WHERE (SELECT COUNT(*) FROM schedule_entries se2 JOIN teaching_assignments ta2 ON ta2.id = se2.teaching_assignment_id WHERE ta2.classroom_id = x.cid AND ta2.academic_year = x.yr AND ta2.term IS x.tm AND se2.day_of_week = x.dow) > 0 AND (SELECT COUNT(*) FROM period_attendance_records par JOIN schedule_entries se3 ON se3.id = par.schedule_entry_id JOIN teaching_assignments ta3 ON ta3.id = se3.teaching_assignment_id WHERE par.student_id = NEW.student_id AND par.date = NEW.date AND par.status = 'leave' AND ta3.classroom_id = x.cid AND ta3.academic_year = x.yr AND ta3.term IS x.tm AND se3.day_of_week = x.dow) = (SELECT COUNT(*) FROM schedule_entries se2 JOIN teaching_assignments ta2 ON ta2.id = se2.teaching_assignment_id WHERE ta2.classroom_id = x.cid AND ta2.academic_year = x.yr AND ta2.term IS x.tm AND se2.day_of_week = x.dow)
  ON CONFLICT (student_id, date) DO UPDATE SET status = 'leave', classroom_id = excluded.classroom_id, recorded_by = excluded.recorded_by;
  DELETE FROM attendance_records WHERE student_id = NEW.student_id AND date = NEW.date AND status = 'leave'
    AND NOT EXISTS (SELECT 1 FROM student_leave_requests slr WHERE slr.student_id = NEW.student_id AND slr.status = 'approved' AND NEW.date BETWEEN slr.start_date AND slr.end_date)
    AND NOT EXISTS (SELECT 1 FROM (SELECT ta.classroom_id cid, ta.academic_year yr, ta.term tm, se.day_of_week dow FROM schedule_entries se JOIN teaching_assignments ta ON ta.id = se.teaching_assignment_id WHERE se.id = NEW.schedule_entry_id) x WHERE (SELECT COUNT(*) FROM schedule_entries se2 JOIN teaching_assignments ta2 ON ta2.id = se2.teaching_assignment_id WHERE ta2.classroom_id = x.cid AND ta2.academic_year = x.yr AND ta2.term IS x.tm AND se2.day_of_week = x.dow) > 0 AND (SELECT COUNT(*) FROM period_attendance_records par JOIN schedule_entries se3 ON se3.id = par.schedule_entry_id JOIN teaching_assignments ta3 ON ta3.id = se3.teaching_assignment_id WHERE par.student_id = NEW.student_id AND par.date = NEW.date AND par.status = 'leave' AND ta3.classroom_id = x.cid AND ta3.academic_year = x.yr AND ta3.term IS x.tm AND se3.day_of_week = x.dow) = (SELECT COUNT(*) FROM schedule_entries se2 JOIN teaching_assignments ta2 ON ta2.id = se2.teaching_assignment_id WHERE ta2.classroom_id = x.cid AND ta2.academic_year = x.yr AND ta2.term IS x.tm AND se2.day_of_week = x.dow));
END;

-- ===== batch 3 =====
-- each exam session gets a 6-digit join code (Postgres: lpad(abs(random 28 bit) % 1000000, 6, '0'))
CREATE TRIGGER at_exam_sessions_code AFTER INSERT ON exam_sessions FOR EACH ROW BEGIN
  INSERT INTO exam_session_codes (session_id, code) VALUES (NEW.id, printf('%06d', abs(random()) % 1000000));
END;
-- room number 1 drives exam_sessions.room_id (the other direction is at_exam_sessions_room_sync)
CREATE TRIGGER at_exam_session_rooms_first_sync_ins AFTER INSERT ON exam_session_rooms FOR EACH ROW WHEN NEW."position" = 1 BEGIN
  UPDATE exam_sessions SET room_id = NEW.room_id WHERE id = NEW.session_id AND room_id IS NOT NEW.room_id;
END;
CREATE TRIGGER at_exam_session_rooms_first_sync_upd AFTER UPDATE OF room_id ON exam_session_rooms FOR EACH ROW WHEN NEW."position" = 1 BEGIN
  UPDATE exam_sessions SET room_id = NEW.room_id WHERE id = NEW.session_id AND room_id IS NOT NEW.room_id;
END;
-- shrinking a room / the session grid drops the seats outside it
CREATE TRIGGER at_exam_session_rooms_trim AFTER UPDATE OF seat_rows, seat_cols ON exam_session_rooms FOR EACH ROW BEGIN
  DELETE FROM exam_session_seats WHERE session_room_id = NEW.id AND (seat_row > NEW.seat_rows OR seat_col > NEW.seat_cols);
END;
CREATE TRIGGER at_exam_session_seating_trim_ins AFTER INSERT ON exam_session_seating FOR EACH ROW BEGIN
  DELETE FROM exam_session_seats WHERE session_id = NEW.session_id AND (seat_row > NEW.seat_rows OR seat_col > NEW.seat_cols);
END;
CREATE TRIGGER at_exam_session_seating_trim_upd AFTER UPDATE OF seat_rows, seat_cols ON exam_session_seating FOR EACH ROW BEGIN
  DELETE FROM exam_session_seats WHERE session_id = NEW.session_id AND (seat_row > NEW.seat_rows OR seat_col > NEW.seat_cols);
END;
-- a changed cover in the library bumps every subject using it
CREATE TRIGGER at_subject_cover_library_bump AFTER UPDATE ON subject_cover_library FOR EACH ROW BEGIN
  UPDATE subjects SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE cover_id = NEW.id;
END;
-- teacher history of an assignment (handover date may be set by the RPC through helix.handover_date)
CREATE TRIGGER at_teaching_assignment_teacher_ins AFTER INSERT ON teaching_assignments FOR EACH ROW WHEN NEW.teacher_id IS NOT NULL BEGIN
  INSERT INTO teaching_assignment_teachers (assignment_id, teacher_id, from_date)
  VALUES (NEW.id, NEW.teacher_id, COALESCE(NULLIF(json_extract((SELECT settings FROM _ctx), '$."helix.handover_date"'), ''), date('now')));
END;
CREATE TRIGGER at_teaching_assignment_teacher_upd AFTER UPDATE OF teacher_id ON teaching_assignments FOR EACH ROW WHEN NEW.teacher_id IS NOT OLD.teacher_id BEGIN
  DELETE FROM teaching_assignment_teachers WHERE assignment_id = NEW.id AND to_date IS NULL
    AND from_date >= COALESCE(NULLIF(json_extract((SELECT settings FROM _ctx), '$."helix.handover_date"'), ''), date('now'));
  UPDATE teaching_assignment_teachers SET to_date = COALESCE(NULLIF(json_extract((SELECT settings FROM _ctx), '$."helix.handover_date"'), ''), date('now'))
    WHERE assignment_id = NEW.id AND to_date IS NULL;
  UPDATE teaching_assignment_teachers SET to_date = NULL
    WHERE id = (SELECT id FROM teaching_assignment_teachers WHERE assignment_id = NEW.id AND teacher_id = NEW.teacher_id
                AND to_date = COALESCE(NULLIF(json_extract((SELECT settings FROM _ctx), '$."helix.handover_date"'), ''), date('now'))
                ORDER BY from_date DESC LIMIT 1);
  INSERT INTO teaching_assignment_teachers (assignment_id, teacher_id, from_date)
  SELECT NEW.id, NEW.teacher_id, COALESCE(NULLIF(json_extract((SELECT settings FROM _ctx), '$."helix.handover_date"'), ''), date('now'))
  WHERE NEW.teacher_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM teaching_assignment_teachers WHERE assignment_id = NEW.id AND teacher_id = NEW.teacher_id AND to_date IS NULL);
END;
-- a teacher's leave changing (rejected / dates moved) cancels the covers it no longer justifies and tells the cover staff
CREATE TRIGGER at_leave_sync_covers AFTER UPDATE ON leave_requests FOR EACH ROW
WHEN NEW.status IS NOT OLD.status OR NEW.start_date IS NOT OLD.start_date OR NEW.end_date IS NOT OLD.end_date BEGIN
  UPDATE _ctx SET settings = json_set(COALESCE(settings, '{}'), '$."app.cover_system"', '1');
  INSERT INTO line_notifications (profile_id, message)
  SELECT ac.cover_staff_id, 'งานเช็คชื่อแทนวันที่ ' || substr(ac.date, 9, 2) || '/' || substr(ac.date, 6, 2) || '/' || substr(ac.date, 1, 4)
         || ' ถูกยกเลิก (ใบลาของครูเจ้าของมีการเปลี่ยนแปลง)'
  FROM attendance_covers ac WHERE ac.leave_request_id = NEW.id AND ac.status IN ('pending', 'confirmed')
    AND (NEW.status IN ('rejected', 'cancelled') OR ac.date NOT BETWEEN NEW.start_date AND NEW.end_date);
  UPDATE attendance_covers SET status = 'cancelled' WHERE leave_request_id = NEW.id AND status IN ('pending', 'confirmed')
    AND (NEW.status IN ('rejected', 'cancelled') OR date NOT BETWEEN NEW.start_date AND NEW.end_date);
  UPDATE _ctx SET settings = json_set(COALESCE(settings, '{}'), '$."app.cover_system"', '0');
END;

-- ===== batch 4: exam topic set approval triggers =====
-- notify_exam_topic_set_status: a status change tells the approvers (pending), or the teacher (approved / rejected)
CREATE TRIGGER at_exam_topic_sets_notify_pending AFTER UPDATE ON exam_topic_sets FOR EACH ROW WHEN NEW.approval_status IS NOT OLD.approval_status AND NEW.approval_status = 'pending' BEGIN
  INSERT INTO line_notifications (profile_id, message)
  SELECT DISTINCT pr.profile_id, (SELECT trim(COALESCE(prefix, '') || first_name || ' ' || last_name) FROM profiles WHERE id = NEW.teacher_id) || ' ส่งขออนุมัติหัวข้อการสอบ ' || COALESCE((SELECT name_th FROM subjects WHERE id = NEW.subject_id), '') || ' รออนุมัติ'
  FROM profile_roles pr JOIN profiles p ON p.id = pr.profile_id
  WHERE pr.role IN ('dept_head', 'dept_director') AND p.is_active AND pr.profile_id <> NEW.teacher_id
    AND p.department_id IN (SELECT ps.department_id FROM exam_topic_set_topics t JOIN plan_topics pt ON pt.id = t.topic_id JOIN plan_lessons pl ON pl.id = pt.lesson_id JOIN plan_subjects ps ON ps.id = pl.subject_id WHERE t.set_id = NEW.id);
  -- nobody in the departments: the director is asked instead
  INSERT INTO line_notifications (profile_id, message)
  SELECT DISTINCT pr.profile_id, (SELECT trim(COALESCE(prefix, '') || first_name || ' ' || last_name) FROM profiles WHERE id = NEW.teacher_id) || ' ส่งขออนุมัติหัวข้อการสอบ ' || COALESCE((SELECT name_th FROM subjects WHERE id = NEW.subject_id), '') || ' รออนุมัติ'
  FROM profile_roles pr JOIN profiles p ON p.id = pr.profile_id
  WHERE pr.role = 'director' AND p.is_active AND pr.profile_id <> NEW.teacher_id
    AND NOT EXISTS (SELECT 1 FROM profile_roles pr2 JOIN profiles p2 ON p2.id = pr2.profile_id WHERE pr2.role IN ('dept_head', 'dept_director') AND p2.is_active AND pr2.profile_id <> NEW.teacher_id
      AND p2.department_id IN (SELECT ps.department_id FROM exam_topic_set_topics t JOIN plan_topics pt ON pt.id = t.topic_id JOIN plan_lessons pl ON pl.id = pt.lesson_id JOIN plan_subjects ps ON ps.id = pl.subject_id WHERE t.set_id = NEW.id));
END;
CREATE TRIGGER at_exam_topic_sets_notify_approved AFTER UPDATE ON exam_topic_sets FOR EACH ROW WHEN NEW.approval_status IS NOT OLD.approval_status AND NEW.approval_status = 'approved' BEGIN
  INSERT INTO line_notifications (profile_id, message) VALUES (NEW.teacher_id, 'หัวข้อการสอบ ' || COALESCE((SELECT name_th FROM subjects WHERE id = NEW.subject_id), '') || ' อนุมัติแล้ว เปิดสอบได้');
END;
CREATE TRIGGER at_exam_topic_sets_notify_rejected AFTER UPDATE ON exam_topic_sets FOR EACH ROW WHEN NEW.approval_status IS NOT OLD.approval_status AND NEW.approval_status = 'rejected' BEGIN
  INSERT INTO line_notifications (profile_id, message) VALUES (NEW.teacher_id, 'หัวข้อการสอบ ' || COALESCE((SELECT name_th FROM subjects WHERE id = NEW.subject_id), '') || ' ไม่อนุมัติ เหตุผล: ' || COALESCE(NEW.approval_note, '-'));
END;

-- exam_topic_set_scope_changed (INSERT): topics of a set that sessions use, or that waits for approval, cannot change; an approved unused set goes back to draft
CREATE TRIGGER at_exam_topic_set_topics_scope_insert AFTER INSERT ON exam_topic_set_topics FOR EACH ROW WHEN (SELECT approval_status FROM exam_topic_sets WHERE id = NEW.set_id) IS NOT NULL BEGIN
  SELECT RAISE(ABORT, 'มีห้องสอบใช้ชุดหัวข้อนี้แล้ว แก้ไขไม่ได้') WHERE EXISTS (SELECT 1 FROM exam_sessions es WHERE es.topic_set_id = NEW.set_id OR EXISTS (SELECT 1 FROM exam_session_sets ess WHERE ess.session_id = es.id AND ess.topic_set_id = NEW.set_id)) AND (EXISTS (SELECT 1 FROM exam_sessions es WHERE (es.topic_set_id = NEW.set_id OR EXISTS (SELECT 1 FROM exam_session_sets ess WHERE ess.session_id = es.id AND ess.topic_set_id = NEW.set_id)) AND ((es.opens_at IS NOT NULL AND es.opens_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')) OR EXISTS (SELECT 1 FROM exam_attempts ea WHERE ea.session_id = es.id))) OR (SELECT approval_status FROM exam_topic_sets WHERE id = NEW.set_id) <> 'approved' OR NOT COALESCE((SELECT EXISTS(SELECT 1 FROM profile_roles AS profile_roles__h2072 WHERE profile_id = (SELECT uid FROM _ctx) AND role IN ('super_admin', 'director')) OR (EXISTS(SELECT 1 FROM profile_roles AS profile_roles__h2073 WHERE profile_id = (SELECT uid FROM _ctx) AND role IN ('dept_head', 'dept_director')) AND (EXISTS(SELECT 1 FROM exam_topic_set_topics AS t__h2074 JOIN plan_topics AS pt__h2075 ON pt__h2075.id = t__h2074.topic_id JOIN plan_lessons AS pl__h2076 ON pl__h2076.id = pt__h2075.lesson_id JOIN plan_subjects AS ps__h2077 ON ps__h2077.id = pl__h2076.subject_id WHERE t__h2074.set_id = NEW.set_id AND ps__h2077.department_id = (SELECT department_id FROM profiles AS profiles__h2080 WHERE id = (SELECT uid FROM _ctx))) OR EXISTS(SELECT 1 FROM exam_topic_sets AS s__h2078 JOIN subjects AS sub__h2079 ON sub__h2079.id = s__h2078.subject_id WHERE s__h2078.id = NEW.set_id AND sub__h2079.department_id = (SELECT department_id FROM profiles AS profiles__h2081 WHERE id = (SELECT uid FROM _ctx)))))), 0));
  SELECT RAISE(ABORT, 'ชุดหัวข้อกำลังรออนุมัติ แก้ไขไม่ได้') WHERE (SELECT approval_status FROM exam_topic_sets WHERE id = NEW.set_id) = 'pending';
  UPDATE _ctx SET settings = json_set(COALESCE(settings, '{}'), '$."helix.exam_approval"', '1') WHERE (SELECT approval_status FROM exam_topic_sets WHERE id = NEW.set_id) = 'approved' AND NOT EXISTS (SELECT 1 FROM exam_sessions es WHERE es.topic_set_id = NEW.set_id OR EXISTS (SELECT 1 FROM exam_session_sets ess WHERE ess.session_id = es.id AND ess.topic_set_id = NEW.set_id)) AND NOT COALESCE((SELECT EXISTS(SELECT 1 FROM profile_roles AS profile_roles__h2067 WHERE profile_id = (SELECT uid FROM _ctx) AND role IN ('dept_head', 'dept_director'))), 0);
  UPDATE exam_topic_sets SET approval_status = 'draft', approval_note = NULL, approved_by = NULL, approved_at = NULL WHERE id = NEW.set_id AND approval_status = 'approved' AND NOT EXISTS (SELECT 1 FROM exam_sessions es WHERE es.topic_set_id = NEW.set_id OR EXISTS (SELECT 1 FROM exam_session_sets ess WHERE ess.session_id = es.id AND ess.topic_set_id = NEW.set_id)) AND NOT COALESCE((SELECT EXISTS(SELECT 1 FROM profile_roles AS profile_roles__h2067 WHERE profile_id = (SELECT uid FROM _ctx) AND role IN ('dept_head', 'dept_director'))), 0);
  UPDATE _ctx SET settings = json_set(COALESCE(settings, '{}'), '$."helix.exam_approval"', '');
END;

-- exam_topic_set_scope_changed (UPDATE): topics of a set that sessions use, or that waits for approval, cannot change; an approved unused set goes back to draft
CREATE TRIGGER at_exam_topic_set_topics_scope_update AFTER UPDATE ON exam_topic_set_topics FOR EACH ROW WHEN (SELECT approval_status FROM exam_topic_sets WHERE id = NEW.set_id) IS NOT NULL BEGIN
  SELECT RAISE(ABORT, 'มีห้องสอบใช้ชุดหัวข้อนี้แล้ว แก้ไขไม่ได้') WHERE EXISTS (SELECT 1 FROM exam_sessions es WHERE es.topic_set_id = NEW.set_id OR EXISTS (SELECT 1 FROM exam_session_sets ess WHERE ess.session_id = es.id AND ess.topic_set_id = NEW.set_id)) AND (EXISTS (SELECT 1 FROM exam_sessions es WHERE (es.topic_set_id = NEW.set_id OR EXISTS (SELECT 1 FROM exam_session_sets ess WHERE ess.session_id = es.id AND ess.topic_set_id = NEW.set_id)) AND ((es.opens_at IS NOT NULL AND es.opens_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')) OR EXISTS (SELECT 1 FROM exam_attempts ea WHERE ea.session_id = es.id))) OR (SELECT approval_status FROM exam_topic_sets WHERE id = NEW.set_id) <> 'approved' OR NOT COALESCE((SELECT EXISTS(SELECT 1 FROM profile_roles AS profile_roles__h2072 WHERE profile_id = (SELECT uid FROM _ctx) AND role IN ('super_admin', 'director')) OR (EXISTS(SELECT 1 FROM profile_roles AS profile_roles__h2073 WHERE profile_id = (SELECT uid FROM _ctx) AND role IN ('dept_head', 'dept_director')) AND (EXISTS(SELECT 1 FROM exam_topic_set_topics AS t__h2074 JOIN plan_topics AS pt__h2075 ON pt__h2075.id = t__h2074.topic_id JOIN plan_lessons AS pl__h2076 ON pl__h2076.id = pt__h2075.lesson_id JOIN plan_subjects AS ps__h2077 ON ps__h2077.id = pl__h2076.subject_id WHERE t__h2074.set_id = NEW.set_id AND ps__h2077.department_id = (SELECT department_id FROM profiles AS profiles__h2080 WHERE id = (SELECT uid FROM _ctx))) OR EXISTS(SELECT 1 FROM exam_topic_sets AS s__h2078 JOIN subjects AS sub__h2079 ON sub__h2079.id = s__h2078.subject_id WHERE s__h2078.id = NEW.set_id AND sub__h2079.department_id = (SELECT department_id FROM profiles AS profiles__h2081 WHERE id = (SELECT uid FROM _ctx)))))), 0));
  SELECT RAISE(ABORT, 'ชุดหัวข้อกำลังรออนุมัติ แก้ไขไม่ได้') WHERE (SELECT approval_status FROM exam_topic_sets WHERE id = NEW.set_id) = 'pending';
  UPDATE _ctx SET settings = json_set(COALESCE(settings, '{}'), '$."helix.exam_approval"', '1') WHERE (SELECT approval_status FROM exam_topic_sets WHERE id = NEW.set_id) = 'approved' AND NOT EXISTS (SELECT 1 FROM exam_sessions es WHERE es.topic_set_id = NEW.set_id OR EXISTS (SELECT 1 FROM exam_session_sets ess WHERE ess.session_id = es.id AND ess.topic_set_id = NEW.set_id)) AND NOT COALESCE((SELECT EXISTS(SELECT 1 FROM profile_roles AS profile_roles__h2067 WHERE profile_id = (SELECT uid FROM _ctx) AND role IN ('dept_head', 'dept_director'))), 0);
  UPDATE exam_topic_sets SET approval_status = 'draft', approval_note = NULL, approved_by = NULL, approved_at = NULL WHERE id = NEW.set_id AND approval_status = 'approved' AND NOT EXISTS (SELECT 1 FROM exam_sessions es WHERE es.topic_set_id = NEW.set_id OR EXISTS (SELECT 1 FROM exam_session_sets ess WHERE ess.session_id = es.id AND ess.topic_set_id = NEW.set_id)) AND NOT COALESCE((SELECT EXISTS(SELECT 1 FROM profile_roles AS profile_roles__h2067 WHERE profile_id = (SELECT uid FROM _ctx) AND role IN ('dept_head', 'dept_director'))), 0);
  UPDATE _ctx SET settings = json_set(COALESCE(settings, '{}'), '$."helix.exam_approval"', '');
END;

-- exam_topic_set_scope_changed (DELETE): topics of a set that sessions use, or that waits for approval, cannot change; an approved unused set goes back to draft
CREATE TRIGGER at_exam_topic_set_topics_scope_delete AFTER DELETE ON exam_topic_set_topics FOR EACH ROW WHEN (SELECT approval_status FROM exam_topic_sets WHERE id = OLD.set_id) IS NOT NULL BEGIN
  SELECT RAISE(ABORT, 'มีห้องสอบใช้ชุดหัวข้อนี้แล้ว แก้ไขไม่ได้') WHERE EXISTS (SELECT 1 FROM exam_sessions es WHERE es.topic_set_id = OLD.set_id OR EXISTS (SELECT 1 FROM exam_session_sets ess WHERE ess.session_id = es.id AND ess.topic_set_id = OLD.set_id)) AND (EXISTS (SELECT 1 FROM exam_sessions es WHERE (es.topic_set_id = OLD.set_id OR EXISTS (SELECT 1 FROM exam_session_sets ess WHERE ess.session_id = es.id AND ess.topic_set_id = OLD.set_id)) AND ((es.opens_at IS NOT NULL AND es.opens_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')) OR EXISTS (SELECT 1 FROM exam_attempts ea WHERE ea.session_id = es.id))) OR (SELECT approval_status FROM exam_topic_sets WHERE id = OLD.set_id) <> 'approved' OR NOT COALESCE((SELECT EXISTS(SELECT 1 FROM profile_roles AS profile_roles__h2072 WHERE profile_id = (SELECT uid FROM _ctx) AND role IN ('super_admin', 'director')) OR (EXISTS(SELECT 1 FROM profile_roles AS profile_roles__h2073 WHERE profile_id = (SELECT uid FROM _ctx) AND role IN ('dept_head', 'dept_director')) AND (EXISTS(SELECT 1 FROM exam_topic_set_topics AS t__h2074 JOIN plan_topics AS pt__h2075 ON pt__h2075.id = t__h2074.topic_id JOIN plan_lessons AS pl__h2076 ON pl__h2076.id = pt__h2075.lesson_id JOIN plan_subjects AS ps__h2077 ON ps__h2077.id = pl__h2076.subject_id WHERE t__h2074.set_id = OLD.set_id AND ps__h2077.department_id = (SELECT department_id FROM profiles AS profiles__h2080 WHERE id = (SELECT uid FROM _ctx))) OR EXISTS(SELECT 1 FROM exam_topic_sets AS s__h2078 JOIN subjects AS sub__h2079 ON sub__h2079.id = s__h2078.subject_id WHERE s__h2078.id = OLD.set_id AND sub__h2079.department_id = (SELECT department_id FROM profiles AS profiles__h2081 WHERE id = (SELECT uid FROM _ctx)))))), 0));
  SELECT RAISE(ABORT, 'ชุดหัวข้อกำลังรออนุมัติ แก้ไขไม่ได้') WHERE (SELECT approval_status FROM exam_topic_sets WHERE id = OLD.set_id) = 'pending';
  UPDATE _ctx SET settings = json_set(COALESCE(settings, '{}'), '$."helix.exam_approval"', '1') WHERE (SELECT approval_status FROM exam_topic_sets WHERE id = OLD.set_id) = 'approved' AND NOT EXISTS (SELECT 1 FROM exam_sessions es WHERE es.topic_set_id = OLD.set_id OR EXISTS (SELECT 1 FROM exam_session_sets ess WHERE ess.session_id = es.id AND ess.topic_set_id = OLD.set_id)) AND NOT COALESCE((SELECT EXISTS(SELECT 1 FROM profile_roles AS profile_roles__h2067 WHERE profile_id = (SELECT uid FROM _ctx) AND role IN ('dept_head', 'dept_director'))), 0);
  UPDATE exam_topic_sets SET approval_status = 'draft', approval_note = NULL, approved_by = NULL, approved_at = NULL WHERE id = OLD.set_id AND approval_status = 'approved' AND NOT EXISTS (SELECT 1 FROM exam_sessions es WHERE es.topic_set_id = OLD.set_id OR EXISTS (SELECT 1 FROM exam_session_sets ess WHERE ess.session_id = es.id AND ess.topic_set_id = OLD.set_id)) AND NOT COALESCE((SELECT EXISTS(SELECT 1 FROM profile_roles AS profile_roles__h2067 WHERE profile_id = (SELECT uid FROM _ctx) AND role IN ('dept_head', 'dept_director'))), 0);
  UPDATE _ctx SET settings = json_set(COALESCE(settings, '{}'), '$."helix.exam_approval"', '');
END;

-- ===== batch 5: card top-up notification (notify_card_topup): every guardian of the student is told the amount and the new balance =====
CREATE TRIGGER at_card_transactions_notify_topup AFTER INSERT ON card_transactions FOR EACH ROW WHEN NEW.type IN ('topup_cash', 'topup_slip') BEGIN
  INSERT INTO line_notifications (profile_id, message)
  SELECT parent_id, 'เติมเงินบัตรของ ' || (SELECT first_name FROM students WHERE id = NEW.student_id) || ' จำนวน ' || (CASE WHEN ((NEW.amount)/100)>=1000000 THEN (((NEW.amount)/100)/1000000)||','||printf('%03d',(((NEW.amount)/100)/1000)%1000)||','||printf('%03d',((NEW.amount)/100)%1000) WHEN ((NEW.amount)/100)>=1000 THEN (((NEW.amount)/100)/1000)||','||printf('%03d',((NEW.amount)/100)%1000) ELSE ((NEW.amount)/100) END)||'.'||printf('%02d',((NEW.amount)%100)) || ' บาท ยอดคงเหลือ ' || (CASE WHEN (((SELECT COALESCE(SUM(amount), 0) FROM card_transactions WHERE student_id = NEW.student_id AND voided_at IS NULL))/100)>=1000000 THEN ((((SELECT COALESCE(SUM(amount), 0) FROM card_transactions WHERE student_id = NEW.student_id AND voided_at IS NULL))/100)/1000000)||','||printf('%03d',((((SELECT COALESCE(SUM(amount), 0) FROM card_transactions WHERE student_id = NEW.student_id AND voided_at IS NULL))/100)/1000)%1000)||','||printf('%03d',(((SELECT COALESCE(SUM(amount), 0) FROM card_transactions WHERE student_id = NEW.student_id AND voided_at IS NULL))/100)%1000) WHEN (((SELECT COALESCE(SUM(amount), 0) FROM card_transactions WHERE student_id = NEW.student_id AND voided_at IS NULL))/100)>=1000 THEN ((((SELECT COALESCE(SUM(amount), 0) FROM card_transactions WHERE student_id = NEW.student_id AND voided_at IS NULL))/100)/1000)||','||printf('%03d',(((SELECT COALESCE(SUM(amount), 0) FROM card_transactions WHERE student_id = NEW.student_id AND voided_at IS NULL))/100)%1000) ELSE (((SELECT COALESCE(SUM(amount), 0) FROM card_transactions WHERE student_id = NEW.student_id AND voided_at IS NULL))/100) END)||'.'||printf('%02d',(((SELECT COALESCE(SUM(amount), 0) FROM card_transactions WHERE student_id = NEW.student_id AND voided_at IS NULL))%100)) || ' บาท'
  FROM guardianships WHERE student_id = NEW.student_id;
END;

-- ===== batch 6: teaching plan slot topics (check_teaching_plan_slot_topic, mirror_slot_topic, mirror_slot_clear) =====
-- touching the slot makes its own trigger enforce the locked/archived-term freeze
CREATE TRIGGER vt_teaching_plan_slot_topics_check2_insert BEFORE INSERT ON teaching_plan_slot_topics FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 AND EXISTS (SELECT 1 FROM teaching_plan_slots WHERE id = NEW.slot_id) BEGIN
  SELECT RAISE(ABORT, 'reopen the taught slot before changing its topics') WHERE (SELECT completed_at FROM teaching_plan_slots WHERE id = NEW.slot_id) IS NOT NULL;
  SELECT RAISE(ABORT, 'topic is not in the ผังการเรียน of the assignment''s subject and grade') WHERE NOT EXISTS (SELECT 1 FROM plan_topics pt JOIN plan_lessons pl ON pl.id = pt.lesson_id WHERE pt.id = NEW.topic_id AND ((pl.grade_level_id = (SELECT gl.id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = (SELECT teaching_assignment_id FROM teaching_plan_slots WHERE id = NEW.slot_id)) AND EXISTS (SELECT 1 FROM plan_subjects ps, subjects sj WHERE ps.id = pl.subject_id AND sj.id = (SELECT subject_id FROM teaching_assignments WHERE id = (SELECT teaching_assignment_id FROM teaching_plan_slots WHERE id = NEW.slot_id)) AND ps.department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = (SELECT teaching_assignment_id FROM teaching_plan_slots WHERE id = NEW.slot_id)) AND substr(trim(sj.name_th), 1, length(trim(ps.name))) = trim(ps.name))) OR EXISTS (SELECT 1 FROM plan_lesson_subjects pls WHERE pls.lesson_id = pl.id AND pls.subject_id = (SELECT subject_id FROM teaching_assignments WHERE id = (SELECT teaching_assignment_id FROM teaching_plan_slots WHERE id = NEW.slot_id)))));
  UPDATE teaching_plan_slots SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.slot_id;
END;
-- touching the slot makes its own trigger enforce the locked/archived-term freeze
CREATE TRIGGER vt_teaching_plan_slot_topics_check2_update BEFORE UPDATE ON teaching_plan_slot_topics FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 AND EXISTS (SELECT 1 FROM teaching_plan_slots WHERE id = NEW.slot_id) BEGIN
  SELECT RAISE(ABORT, 'reopen the taught slot before changing its topics') WHERE (SELECT completed_at FROM teaching_plan_slots WHERE id = NEW.slot_id) IS NOT NULL;
  SELECT RAISE(ABORT, 'topic is not in the ผังการเรียน of the assignment''s subject and grade') WHERE NOT EXISTS (SELECT 1 FROM plan_topics pt JOIN plan_lessons pl ON pl.id = pt.lesson_id WHERE pt.id = NEW.topic_id AND ((pl.grade_level_id = (SELECT gl.id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = (SELECT teaching_assignment_id FROM teaching_plan_slots WHERE id = NEW.slot_id)) AND EXISTS (SELECT 1 FROM plan_subjects ps, subjects sj WHERE ps.id = pl.subject_id AND sj.id = (SELECT subject_id FROM teaching_assignments WHERE id = (SELECT teaching_assignment_id FROM teaching_plan_slots WHERE id = NEW.slot_id)) AND ps.department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = (SELECT teaching_assignment_id FROM teaching_plan_slots WHERE id = NEW.slot_id)) AND substr(trim(sj.name_th), 1, length(trim(ps.name))) = trim(ps.name))) OR EXISTS (SELECT 1 FROM plan_lesson_subjects pls WHERE pls.lesson_id = pl.id AND pls.subject_id = (SELECT subject_id FROM teaching_assignments WHERE id = (SELECT teaching_assignment_id FROM teaching_plan_slots WHERE id = NEW.slot_id)))));
  UPDATE teaching_plan_slots SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.slot_id;
END;
-- touching the slot makes its own trigger enforce the locked/archived-term freeze
CREATE TRIGGER vt_teaching_plan_slot_topics_check2_delete BEFORE DELETE ON teaching_plan_slot_topics FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 AND EXISTS (SELECT 1 FROM teaching_plan_slots WHERE id = OLD.slot_id) BEGIN
  SELECT RAISE(ABORT, 'reopen the taught slot before changing its topics') WHERE (SELECT completed_at FROM teaching_plan_slots WHERE id = OLD.slot_id) IS NOT NULL;
  UPDATE teaching_plan_slots SET updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = OLD.slot_id;
END;
-- mirror_slot_topic (insert): the same topic goes into every linked class's slot for that date/period, unless that slot is taught, already has other topics, or the topic does not fit there (those mates are skipped, as Postgres swallows the error)
CREATE TRIGGER at_teaching_plan_slot_topics_mirror_ins AFTER INSERT ON teaching_plan_slot_topics FOR EACH ROW BEGIN
  INSERT INTO teaching_plan_slots (teaching_assignment_id, slot_date, period_no)
  SELECT m.id, s.slot_date, s.period_no FROM teaching_plan_slots s JOIN teaching_assignments a ON a.id = s.teaching_assignment_id JOIN teaching_assignments m ON m.plan_group_id = a.plan_group_id AND m.id <> a.id WHERE s.id = NEW.slot_id AND a.plan_group_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM teaching_plan_slots y WHERE y.teaching_assignment_id = m.id AND y.slot_date = s.slot_date AND y.period_no = s.period_no) AND EXISTS (SELECT 1 FROM schedule_entries se WHERE se.teaching_assignment_id = m.id AND se.period_no = s.period_no AND se.day_of_week = CAST(strftime('%u', s.slot_date) AS INTEGER)) AND NOT (SELECT COUNT(*) FROM academic_terms t WHERE t.department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = m.id) AND t.academic_year = (SELECT academic_year FROM teaching_assignments WHERE id = m.id) AND ((SELECT term FROM teaching_assignments WHERE id = m.id) IS NULL OR t.term_type = CASE (SELECT term FROM teaching_assignments WHERE id = m.id) WHEN 1 THEN 'term1' ELSE 'term2' END) AND t.status IN ('locked', 'archived')) > 0 AND EXISTS (SELECT 1 FROM plan_topics pt JOIN plan_lessons pl ON pl.id = pt.lesson_id WHERE pt.id = NEW.topic_id AND ((pl.grade_level_id = (SELECT gl.id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = m.id) AND EXISTS (SELECT 1 FROM plan_subjects ps, subjects sj WHERE ps.id = pl.subject_id AND sj.id = (SELECT subject_id FROM teaching_assignments WHERE id = m.id) AND ps.department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = m.id) AND substr(trim(sj.name_th), 1, length(trim(ps.name))) = trim(ps.name))) OR EXISTS (SELECT 1 FROM plan_lesson_subjects pls WHERE pls.lesson_id = pl.id AND pls.subject_id = (SELECT subject_id FROM teaching_assignments WHERE id = m.id))));
  INSERT OR IGNORE INTO teaching_plan_slot_topics (slot_id, topic_id, position)
  SELECT y.id, NEW.topic_id, NEW.position FROM teaching_plan_slots s JOIN teaching_assignments a ON a.id = s.teaching_assignment_id JOIN teaching_assignments m ON m.plan_group_id = a.plan_group_id AND m.id <> a.id JOIN teaching_plan_slots y ON y.teaching_assignment_id = m.id AND y.slot_date = s.slot_date AND y.period_no = s.period_no WHERE s.id = NEW.slot_id AND a.plan_group_id IS NOT NULL
    AND y.completed_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM teaching_plan_slot_topics x WHERE x.slot_id = y.id AND x.topic_id NOT IN (SELECT topic_id FROM teaching_plan_slot_topics WHERE slot_id = s.id)) AND EXISTS (SELECT 1 FROM schedule_entries se WHERE se.teaching_assignment_id = m.id AND se.period_no = s.period_no AND se.day_of_week = CAST(strftime('%u', s.slot_date) AS INTEGER)) AND NOT (SELECT COUNT(*) FROM academic_terms t WHERE t.department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = m.id) AND t.academic_year = (SELECT academic_year FROM teaching_assignments WHERE id = m.id) AND ((SELECT term FROM teaching_assignments WHERE id = m.id) IS NULL OR t.term_type = CASE (SELECT term FROM teaching_assignments WHERE id = m.id) WHEN 1 THEN 'term1' ELSE 'term2' END) AND t.status IN ('locked', 'archived')) > 0 AND EXISTS (SELECT 1 FROM plan_topics pt JOIN plan_lessons pl ON pl.id = pt.lesson_id WHERE pt.id = NEW.topic_id AND ((pl.grade_level_id = (SELECT gl.id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = m.id) AND EXISTS (SELECT 1 FROM plan_subjects ps, subjects sj WHERE ps.id = pl.subject_id AND sj.id = (SELECT subject_id FROM teaching_assignments WHERE id = m.id) AND ps.department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = m.id) AND substr(trim(sj.name_th), 1, length(trim(ps.name))) = trim(ps.name))) OR EXISTS (SELECT 1 FROM plan_lesson_subjects pls WHERE pls.lesson_id = pl.id AND pls.subject_id = (SELECT subject_id FROM teaching_assignments WHERE id = m.id))));
END;
-- mirror_slot_topic (delete): the topic leaves the linked classes' slots; a slot left without topics goes too
CREATE TRIGGER at_teaching_plan_slot_topics_mirror_del AFTER DELETE ON teaching_plan_slot_topics FOR EACH ROW BEGIN
  DELETE FROM teaching_plan_slot_topics WHERE topic_id = OLD.topic_id AND slot_id IN (
    SELECT y.id FROM teaching_plan_slots s JOIN teaching_assignments a ON a.id = s.teaching_assignment_id JOIN teaching_assignments m ON m.plan_group_id = a.plan_group_id AND m.id <> a.id
      JOIN teaching_plan_slots y ON y.teaching_assignment_id = m.id AND y.slot_date = s.slot_date AND y.period_no = s.period_no
    WHERE s.id = OLD.slot_id AND a.plan_group_id IS NOT NULL AND y.completed_at IS NULL AND NOT (SELECT COUNT(*) FROM academic_terms t WHERE t.department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = m.id) AND t.academic_year = (SELECT academic_year FROM teaching_assignments WHERE id = m.id) AND ((SELECT term FROM teaching_assignments WHERE id = m.id) IS NULL OR t.term_type = CASE (SELECT term FROM teaching_assignments WHERE id = m.id) WHEN 1 THEN 'term1' ELSE 'term2' END) AND t.status IN ('locked', 'archived')) > 0);
  DELETE FROM teaching_plan_slots WHERE id IN (
    SELECT y.id FROM teaching_plan_slots s JOIN teaching_assignments a ON a.id = s.teaching_assignment_id JOIN teaching_assignments m ON m.plan_group_id = a.plan_group_id AND m.id <> a.id
      JOIN teaching_plan_slots y ON y.teaching_assignment_id = m.id AND y.slot_date = s.slot_date AND y.period_no = s.period_no
    WHERE s.id = OLD.slot_id AND a.plan_group_id IS NOT NULL AND y.completed_at IS NULL AND NOT (SELECT COUNT(*) FROM academic_terms t WHERE t.department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = m.id) AND t.academic_year = (SELECT academic_year FROM teaching_assignments WHERE id = m.id) AND ((SELECT term FROM teaching_assignments WHERE id = m.id) IS NULL OR t.term_type = CASE (SELECT term FROM teaching_assignments WHERE id = m.id) WHEN 1 THEN 'term1' ELSE 'term2' END) AND t.status IN ('locked', 'archived')) > 0)
    AND NOT EXISTS (SELECT 1 FROM teaching_plan_slot_topics x WHERE x.slot_id = teaching_plan_slots.id);
END;
-- mirror_slot_clear: deleting a slot clears the linked classes' slots of that date/period whose topics are all among its topics (and are not taught)
CREATE TRIGGER at_teaching_plan_slots_mirror_clear BEFORE DELETE ON teaching_plan_slots FOR EACH ROW BEGIN
  DELETE FROM teaching_plan_slots WHERE id IN (
    SELECT y.id FROM teaching_assignments a JOIN teaching_assignments m ON m.plan_group_id = a.plan_group_id AND m.id <> a.id
      JOIN teaching_plan_slots y ON y.teaching_assignment_id = m.id AND y.slot_date = OLD.slot_date AND y.period_no = OLD.period_no
    WHERE a.id = OLD.teaching_assignment_id AND a.plan_group_id IS NOT NULL AND y.completed_at IS NULL AND NOT (SELECT COUNT(*) FROM academic_terms t WHERE t.department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = m.id) AND t.academic_year = (SELECT academic_year FROM teaching_assignments WHERE id = m.id) AND ((SELECT term FROM teaching_assignments WHERE id = m.id) IS NULL OR t.term_type = CASE (SELECT term FROM teaching_assignments WHERE id = m.id) WHEN 1 THEN 'term1' ELSE 'term2' END) AND t.status IN ('locked', 'archived')) > 0
      AND NOT EXISTS (SELECT 1 FROM teaching_plan_slot_topics x WHERE x.slot_id = y.id AND x.topic_id NOT IN (SELECT topic_id FROM teaching_plan_slot_topics WHERE slot_id = OLD.id)));
END;

-- ===== batch 7: notification triggers (they only queue rows in line_notifications; sending is the line-notify worker's job) =====
CREATE TRIGGER at_attendance_covers_notify_ins AFTER INSERT ON attendance_covers FOR EACH ROW BEGIN
  INSERT INTO line_notifications (profile_id, message) VALUES (NEW.cover_staff_id, 'มีการขอให้คุณเช็คชื่อแทน ' || (SELECT first_name || ' ' || last_name FROM profiles WHERE id = (SELECT profile_id FROM leave_requests WHERE id = NEW.leave_request_id)) || ': ' || (SELECT CASE WHEN NEW.classroom_id IS NOT NULL THEN 'เช็คชื่อเข้าแถว ' || gl.name || '/' || c.name ELSE 'คาบ ' || se.period_no || ' ' || gl.name || '/' || c.name END FROM (SELECT 1) x LEFT JOIN schedule_entries se ON se.id = NEW.schedule_entry_id LEFT JOIN teaching_assignments ta ON ta.id = se.teaching_assignment_id JOIN classrooms c ON c.id = COALESCE(NEW.classroom_id, ta.classroom_id) JOIN grade_levels gl ON gl.id = c.grade_level_id) || ' วันที่ ' || (substr(NEW.date, 9, 2) || '/' || substr(NEW.date, 6, 2) || '/' || substr(NEW.date, 1, 4)) || ' กรุณายืนยันในระบบ');
END;
CREATE TRIGGER at_attendance_covers_notify_declined AFTER UPDATE ON attendance_covers FOR EACH ROW WHEN NEW.status = 'declined' AND OLD.status = 'pending' BEGIN
  INSERT INTO line_notifications (profile_id, message)
  SELECT DISTINCT r.pid, 'ครูแทนปฏิเสธการเช็คชื่อแทน ' || (SELECT first_name || ' ' || last_name FROM profiles WHERE id = (SELECT profile_id FROM leave_requests WHERE id = NEW.leave_request_id)) || ': ' || (SELECT CASE WHEN NEW.classroom_id IS NOT NULL THEN 'เช็คชื่อเข้าแถว ' || gl.name || '/' || c.name ELSE 'คาบ ' || se.period_no || ' ' || gl.name || '/' || c.name END FROM (SELECT 1) x LEFT JOIN schedule_entries se ON se.id = NEW.schedule_entry_id LEFT JOIN teaching_assignments ta ON ta.id = se.teaching_assignment_id JOIN classrooms c ON c.id = COALESCE(NEW.classroom_id, ta.classroom_id) JOIN grade_levels gl ON gl.id = c.grade_level_id) || ' วันที่ ' || (substr(NEW.date, 9, 2) || '/' || substr(NEW.date, 6, 2) || '/' || substr(NEW.date, 1, 4)) || ' กรุณาหาคนใหม่'
  FROM (SELECT (SELECT profile_id FROM leave_requests WHERE id = NEW.leave_request_id) AS pid UNION SELECT pr.profile_id FROM profile_roles pr WHERE pr.role IN ('super_admin', 'director', 'staff')) r;
END;
CREATE TRIGGER at_attendance_covers_notify_confirmed AFTER UPDATE ON attendance_covers FOR EACH ROW WHEN NEW.status = 'confirmed' AND OLD.status = 'pending' BEGIN
  INSERT INTO line_notifications (profile_id, message)
  SELECT DISTINCT r.pid, (SELECT first_name || ' ' || last_name FROM profiles WHERE id = NEW.cover_staff_id) || ' รับเช็คชื่อแทน ' || (SELECT first_name || ' ' || last_name FROM profiles WHERE id = (SELECT profile_id FROM leave_requests WHERE id = NEW.leave_request_id)) || ' แล้ว: ' || (SELECT CASE WHEN NEW.classroom_id IS NOT NULL THEN 'เช็คชื่อเข้าแถว ' || gl.name || '/' || c.name ELSE 'คาบ ' || se.period_no || ' ' || gl.name || '/' || c.name END FROM (SELECT 1) x LEFT JOIN schedule_entries se ON se.id = NEW.schedule_entry_id LEFT JOIN teaching_assignments ta ON ta.id = se.teaching_assignment_id JOIN classrooms c ON c.id = COALESCE(NEW.classroom_id, ta.classroom_id) JOIN grade_levels gl ON gl.id = c.grade_level_id) || ' วันที่ ' || (substr(NEW.date, 9, 2) || '/' || substr(NEW.date, 6, 2) || '/' || substr(NEW.date, 1, 4))
  FROM (SELECT (SELECT profile_id FROM leave_requests WHERE id = NEW.leave_request_id) AS pid UNION SELECT NEW.proposed_by) r;
END;
CREATE TRIGGER at_duty_assignments_notify AFTER INSERT ON duty_assignments FOR EACH ROW BEGIN
  INSERT INTO line_notifications (profile_id, message) VALUES (NEW.staff_id, 'คุณได้รับมอบหมายเวร ' || (SELECT name FROM duty_points WHERE id = NEW.duty_point_id) || ' วันที่ ' || (substr(NEW.date, 9, 2) || '/' || substr(NEW.date, 6, 2) || '/' || substr(NEW.date, 1, 4)));
END;
-- check_duty_transfer_insert + notify_duty_transfer_target. assignment_id / duty_point_id / date are nullable in D1 (the client sends either the assignment or point+date).
CREATE TRIGGER bt_duty_transfer_requests_check BEFORE INSERT ON duty_transfer_requests FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  SELECT RAISE(ABORT, 'เวรนี้ไม่ได้เป็นของคุณ') WHERE NEW.assignment_id IS NOT NULL AND (SELECT staff_id FROM duty_assignments WHERE id = NEW.assignment_id) IS NOT NEW.requester_id;
  SELECT RAISE(ABORT, 'ต้องระบุจุดเวรและวันที่') WHERE NEW.assignment_id IS NULL AND (NEW.duty_point_id IS NULL OR NEW.date IS NULL);
  SELECT RAISE(ABORT, 'เวรนี้ไม่ได้เป็นของคุณ') WHERE NEW.assignment_id IS NULL AND NOT EXISTS (SELECT 1 FROM duty_points WHERE id = NEW.duty_point_id AND mode = 'fixed' AND fixed_staff_id = NEW.requester_id);
  INSERT OR IGNORE INTO duty_assignments (duty_point_id, staff_id, date, created_by) SELECT NEW.duty_point_id, NEW.requester_id, NEW.date, NEW.requester_id WHERE NEW.assignment_id IS NULL;
END;
CREATE TRIGGER at_duty_transfer_requests_filled AFTER INSERT ON duty_transfer_requests FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  UPDATE _ctx SET fixing = 1;
  UPDATE duty_transfer_requests SET
    duty_point_id = CASE WHEN NEW.assignment_id IS NOT NULL THEN (SELECT duty_point_id FROM duty_assignments WHERE id = NEW.assignment_id) ELSE NEW.duty_point_id END,
    date = CASE WHEN NEW.assignment_id IS NOT NULL THEN (SELECT date FROM duty_assignments WHERE id = NEW.assignment_id) ELSE NEW.date END,
    assignment_id = COALESCE(NEW.assignment_id, (SELECT id FROM duty_assignments WHERE duty_point_id = NEW.duty_point_id AND staff_id = NEW.requester_id AND date = NEW.date))
  WHERE rowid = NEW.rowid;
  UPDATE _ctx SET fixing = 0;
  SELECT RAISE(ABORT, 'ต้องระบุจุดเวรและวันที่') WHERE EXISTS (SELECT 1 FROM duty_transfer_requests WHERE rowid = NEW.rowid AND (assignment_id IS NULL OR duty_point_id IS NULL OR date IS NULL));
  INSERT INTO line_notifications (profile_id, message)
  SELECT r.target_staff_id, 'มีคำขอให้คุณรับเวรแทน: ' || (SELECT name FROM duty_points WHERE id = r.duty_point_id) || ' วันที่ ' || (substr(r.date, 9, 2) || '/' || substr(r.date, 6, 2) || '/' || substr(r.date, 1, 4)) || ' กรุณายืนยันในระบบ' FROM duty_transfer_requests r WHERE r.rowid = NEW.rowid;
END;
CREATE TRIGGER at_leave_requests_notify_submitted AFTER INSERT ON leave_requests FOR EACH ROW BEGIN
  INSERT INTO line_notifications (profile_id, message) SELECT DISTINCT pr.profile_id, (SELECT trim(COALESCE(prefix, '') || first_name || ' ' || last_name) FROM profiles WHERE id = NEW.profile_id) || ' ยื่นใบลา' || (COALESCE((SELECT name FROM leave_types WHERE id = NEW.leave_type_id), 'ลา') || ' ' || (substr(NEW.start_date, 9, 2) || '/' || substr(NEW.start_date, 6, 2) || '/' || substr(NEW.start_date, 1, 4)) || CASE WHEN NEW.end_date <> NEW.start_date THEN ' ถึง ' || (substr(NEW.end_date, 9, 2) || '/' || substr(NEW.end_date, 6, 2) || '/' || substr(NEW.end_date, 1, 4)) ELSE '' END || ' (' || NEW.days || ' วัน)') || ' เหตุผล: ' || NEW.reason || ' รออนุมัติ' FROM profile_roles pr JOIN profiles p ON p.id = pr.profile_id WHERE pr.role IN ('dept_head', 'dept_director') AND p.is_active AND p.department_id = (SELECT department_id FROM profiles WHERE id = NEW.profile_id) AND pr.profile_id <> NEW.profile_id;
  INSERT INTO line_notifications (profile_id, message) SELECT DISTINCT pr.profile_id, (SELECT trim(COALESCE(prefix, '') || first_name || ' ' || last_name) FROM profiles WHERE id = NEW.profile_id) || ' ยื่นใบลา' || (COALESCE((SELECT name FROM leave_types WHERE id = NEW.leave_type_id), 'ลา') || ' ' || (substr(NEW.start_date, 9, 2) || '/' || substr(NEW.start_date, 6, 2) || '/' || substr(NEW.start_date, 1, 4)) || CASE WHEN NEW.end_date <> NEW.start_date THEN ' ถึง ' || (substr(NEW.end_date, 9, 2) || '/' || substr(NEW.end_date, 6, 2) || '/' || substr(NEW.end_date, 1, 4)) ELSE '' END || ' (' || NEW.days || ' วัน)') || ' เหตุผล: ' || NEW.reason || ' รออนุมัติ' FROM profile_roles pr JOIN profiles p ON p.id = pr.profile_id WHERE pr.role = 'director' AND p.is_active AND pr.profile_id <> NEW.profile_id
    AND NOT EXISTS (SELECT 1 FROM profile_roles pr JOIN profiles p ON p.id = pr.profile_id WHERE pr.role IN ('dept_head', 'dept_director') AND p.is_active AND p.department_id = (SELECT department_id FROM profiles WHERE id = NEW.profile_id) AND pr.profile_id <> NEW.profile_id);
END;
CREATE TRIGGER at_leave_requests_notify_decided AFTER UPDATE ON leave_requests FOR EACH ROW WHEN NEW.status IS NOT OLD.status AND NEW.status IN ('approved', 'rejected') BEGIN
  INSERT INTO line_notifications (profile_id, message) VALUES (NEW.profile_id, 'ใบลา' || (COALESCE((SELECT name FROM leave_types WHERE id = NEW.leave_type_id), 'ลา') || ' ' || (substr(NEW.start_date, 9, 2) || '/' || substr(NEW.start_date, 6, 2) || '/' || substr(NEW.start_date, 1, 4)) || CASE WHEN NEW.end_date <> NEW.start_date THEN ' ถึง ' || (substr(NEW.end_date, 9, 2) || '/' || substr(NEW.end_date, 6, 2) || '/' || substr(NEW.end_date, 1, 4)) ELSE '' END || ' (' || NEW.days || ' วัน)') || CASE WHEN NEW.status = 'approved' THEN ' ได้รับการอนุมัติแล้ว' ELSE ' ไม่ได้รับการอนุมัติ' END);
END;
CREATE TRIGGER at_leave_requests_notify_cancelled AFTER UPDATE ON leave_requests FOR EACH ROW WHEN NEW.status IS NOT OLD.status AND NEW.status = 'cancelled' AND OLD.status IN ('pending', 'approved') BEGIN
  INSERT INTO line_notifications (profile_id, message) SELECT DISTINCT pr.profile_id, (SELECT trim(COALESCE(prefix, '') || first_name || ' ' || last_name) FROM profiles WHERE id = NEW.profile_id) || ' ยกเลิกใบลา' || (COALESCE((SELECT name FROM leave_types WHERE id = NEW.leave_type_id), 'ลา') || ' ' || (substr(NEW.start_date, 9, 2) || '/' || substr(NEW.start_date, 6, 2) || '/' || substr(NEW.start_date, 1, 4)) || CASE WHEN NEW.end_date <> NEW.start_date THEN ' ถึง ' || (substr(NEW.end_date, 9, 2) || '/' || substr(NEW.end_date, 6, 2) || '/' || substr(NEW.end_date, 1, 4)) ELSE '' END || ' (' || NEW.days || ' วัน)') FROM profile_roles pr JOIN profiles p ON p.id = pr.profile_id WHERE pr.role IN ('dept_head', 'dept_director') AND p.is_active AND p.department_id = (SELECT department_id FROM profiles WHERE id = NEW.profile_id) AND pr.profile_id <> NEW.profile_id;
  INSERT INTO line_notifications (profile_id, message) SELECT DISTINCT pr.profile_id, (SELECT trim(COALESCE(prefix, '') || first_name || ' ' || last_name) FROM profiles WHERE id = NEW.profile_id) || ' ยกเลิกใบลา' || (COALESCE((SELECT name FROM leave_types WHERE id = NEW.leave_type_id), 'ลา') || ' ' || (substr(NEW.start_date, 9, 2) || '/' || substr(NEW.start_date, 6, 2) || '/' || substr(NEW.start_date, 1, 4)) || CASE WHEN NEW.end_date <> NEW.start_date THEN ' ถึง ' || (substr(NEW.end_date, 9, 2) || '/' || substr(NEW.end_date, 6, 2) || '/' || substr(NEW.end_date, 1, 4)) ELSE '' END || ' (' || NEW.days || ' วัน)') FROM profile_roles pr JOIN profiles p ON p.id = pr.profile_id WHERE pr.role = 'director' AND p.is_active AND pr.profile_id <> NEW.profile_id
    AND NOT EXISTS (SELECT 1 FROM profile_roles pr JOIN profiles p ON p.id = pr.profile_id WHERE pr.role IN ('dept_head', 'dept_director') AND p.is_active AND p.department_id = (SELECT department_id FROM profiles WHERE id = NEW.profile_id) AND pr.profile_id <> NEW.profile_id);
END;
CREATE TRIGGER at_student_leave_notify_submitted AFTER INSERT ON student_leave_requests FOR EACH ROW WHEN NEW.status = 'pending' BEGIN
  INSERT INTO line_notifications (profile_id, message) SELECT DISTINCT cht.teacher_id, (SELECT first_name || ' ' || last_name FROM students WHERE id = NEW.student_id) || ' ยื่นคำขอลา ' || ((substr(NEW.start_date, 9, 2) || '/' || substr(NEW.start_date, 6, 2) || '/' || substr(NEW.start_date, 1, 4)) || CASE WHEN NEW.end_date <> NEW.start_date THEN ' ถึง ' || (substr(NEW.end_date, 9, 2) || '/' || substr(NEW.end_date, 6, 2) || '/' || substr(NEW.end_date, 1, 4)) ELSE '' END) || ' เหตุผล: ' || NEW.reason FROM classroom_homeroom_teachers cht WHERE cht.classroom_id = (SELECT sce.classroom_id FROM student_classroom_enrollments sce WHERE sce.student_id = NEW.student_id AND sce.academic_year = COALESCE((SELECT at.academic_year FROM academic_terms at JOIN students s ON s.id = NEW.student_id JOIN grade_levels gl ON gl.id = s.grade_level_id WHERE at.department_id = gl.department_id AND at.status = 'active'), CAST(strftime('%Y', 'now') AS INTEGER) + 543) ORDER BY sce.created_at DESC LIMIT 1) AND cht.academic_year = COALESCE((SELECT at.academic_year FROM academic_terms at JOIN students s ON s.id = NEW.student_id JOIN grade_levels gl ON gl.id = s.grade_level_id WHERE at.department_id = gl.department_id AND at.status = 'active'), CAST(strftime('%Y', 'now') AS INTEGER) + 543);
END;
CREATE TRIGGER at_student_leave_notify_decided AFTER UPDATE ON student_leave_requests FOR EACH ROW WHEN NEW.status IS NOT OLD.status AND NEW.status IN ('approved', 'rejected') BEGIN
  INSERT INTO line_notifications (profile_id, message) VALUES (NEW.submitted_by, 'คำขอลาของ ' || (SELECT first_name || ' ' || last_name FROM students WHERE id = NEW.student_id) || ' วันที่ ' || ((substr(NEW.start_date, 9, 2) || '/' || substr(NEW.start_date, 6, 2) || '/' || substr(NEW.start_date, 1, 4)) || CASE WHEN NEW.end_date <> NEW.start_date THEN ' ถึง ' || (substr(NEW.end_date, 9, 2) || '/' || substr(NEW.end_date, 6, 2) || '/' || substr(NEW.end_date, 1, 4)) ELSE '' END) || CASE WHEN NEW.status = 'approved' THEN ' ได้รับอนุมัติแล้ว' ELSE ' ไม่ได้รับอนุมัติ' END);
END;
CREATE TRIGGER at_student_leave_notify_cancelled AFTER UPDATE ON student_leave_requests FOR EACH ROW WHEN NEW.status IS NOT OLD.status AND NEW.status = 'cancelled' BEGIN
  INSERT INTO line_notifications (profile_id, message) SELECT DISTINCT cht.teacher_id, 'คำขอลาของ ' || (SELECT first_name || ' ' || last_name FROM students WHERE id = NEW.student_id) || ' วันที่ ' || ((substr(NEW.start_date, 9, 2) || '/' || substr(NEW.start_date, 6, 2) || '/' || substr(NEW.start_date, 1, 4)) || CASE WHEN NEW.end_date <> NEW.start_date THEN ' ถึง ' || (substr(NEW.end_date, 9, 2) || '/' || substr(NEW.end_date, 6, 2) || '/' || substr(NEW.end_date, 1, 4)) ELSE '' END) || ' ถูกยกเลิก' FROM classroom_homeroom_teachers cht WHERE cht.classroom_id = (SELECT sce.classroom_id FROM student_classroom_enrollments sce WHERE sce.student_id = NEW.student_id AND sce.academic_year = COALESCE((SELECT at.academic_year FROM academic_terms at JOIN students s ON s.id = NEW.student_id JOIN grade_levels gl ON gl.id = s.grade_level_id WHERE at.department_id = gl.department_id AND at.status = 'active'), CAST(strftime('%Y', 'now') AS INTEGER) + 543) ORDER BY sce.created_at DESC LIMIT 1) AND cht.academic_year = COALESCE((SELECT at.academic_year FROM academic_terms at JOIN students s ON s.id = NEW.student_id JOIN grade_levels gl ON gl.id = s.grade_level_id WHERE at.department_id = gl.department_id AND at.status = 'active'), CAST(strftime('%Y', 'now') AS INTEGER) + 543);
END;
CREATE TRIGGER at_student_exit_notify_submitted AFTER INSERT ON student_premises_exit_requests FOR EACH ROW BEGIN
  INSERT INTO line_notifications (profile_id, message) SELECT DISTINCT cht.teacher_id, (SELECT first_name || ' ' || last_name FROM students WHERE id = NEW.student_id) || ' ขอออกนอกโรงเรียน เวลา ' || strftime('%H:%M', NEW.exit_time, '+7 hours') || CASE WHEN NEW.no_return THEN ' (ไม่กลับ)' ELSE '' END || ' เหตุผล: ' || NEW.reason FROM classroom_homeroom_teachers cht WHERE cht.classroom_id = (SELECT sce.classroom_id FROM student_classroom_enrollments sce WHERE sce.student_id = NEW.student_id AND sce.academic_year = COALESCE((SELECT at.academic_year FROM academic_terms at JOIN students s ON s.id = NEW.student_id JOIN grade_levels gl ON gl.id = s.grade_level_id WHERE at.department_id = gl.department_id AND at.status = 'active'), CAST(strftime('%Y', 'now') AS INTEGER) + 543) ORDER BY sce.created_at DESC LIMIT 1) AND cht.academic_year = COALESCE((SELECT at.academic_year FROM academic_terms at JOIN students s ON s.id = NEW.student_id JOIN grade_levels gl ON gl.id = s.grade_level_id WHERE at.department_id = gl.department_id AND at.status = 'active'), CAST(strftime('%Y', 'now') AS INTEGER) + 543);
END;
CREATE TRIGGER at_student_exit_notify_decided AFTER UPDATE ON student_premises_exit_requests FOR EACH ROW WHEN NEW.status IS NOT OLD.status AND NEW.status IN ('approved', 'rejected') BEGIN
  INSERT INTO line_notifications (profile_id, message) VALUES (NEW.submitted_by, CASE WHEN NEW.status = 'approved' THEN 'คำขอออกนอกโรงเรียนของคุณได้รับอนุมัติแล้ว' ELSE 'คำขอออกนอกโรงเรียนของคุณไม่ได้รับอนุมัติ' END);
END;
-- score published to the student and the guardians (on every insert / update of a score, as in Postgres)
CREATE TRIGGER at_student_item_scores_notify AFTER INSERT ON student_item_scores FOR EACH ROW BEGIN
  INSERT INTO line_notifications (profile_id, message, score_item_id) SELECT r, 'คะแนนงาน ' || (SELECT label FROM score_items WHERE id = NEW.score_item_id) || ' ออกแล้ว', NEW.score_item_id FROM (SELECT profile_id AS r FROM students WHERE id = NEW.student_id AND profile_id IS NOT NULL UNION SELECT parent_id FROM guardianships WHERE student_id = NEW.student_id);
END;
CREATE TRIGGER at_student_item_scores_notify_upd AFTER UPDATE ON student_item_scores FOR EACH ROW BEGIN
  INSERT INTO line_notifications (profile_id, message, score_item_id) SELECT r, 'คะแนนงาน ' || (SELECT label FROM score_items WHERE id = NEW.score_item_id) || ' ออกแล้ว', NEW.score_item_id FROM (SELECT profile_id AS r FROM students WHERE id = NEW.student_id AND profile_id IS NOT NULL UNION SELECT parent_id FROM guardianships WHERE student_id = NEW.student_id);
END;
CREATE TRIGGER at_student_pass_fail_notify AFTER INSERT ON student_pass_fail_scores FOR EACH ROW BEGIN
  INSERT INTO line_notifications (profile_id, message) SELECT r, CASE WHEN NEW.passed THEN 'ผลการเรียนออกแล้ว: ผ่าน' ELSE 'ผลการเรียนออกแล้ว: ไม่ผ่าน' END FROM (SELECT profile_id AS r FROM students WHERE id = NEW.student_id AND profile_id IS NOT NULL UNION SELECT parent_id FROM guardianships WHERE student_id = NEW.student_id);
END;
CREATE TRIGGER at_student_pass_fail_notify_upd AFTER UPDATE ON student_pass_fail_scores FOR EACH ROW BEGIN
  INSERT INTO line_notifications (profile_id, message) SELECT r, CASE WHEN NEW.passed THEN 'ผลการเรียนออกแล้ว: ผ่าน' ELSE 'ผลการเรียนออกแล้ว: ไม่ผ่าน' END FROM (SELECT profile_id AS r FROM students WHERE id = NEW.student_id AND profile_id IS NOT NULL UNION SELECT parent_id FROM guardianships WHERE student_id = NEW.student_id);
END;
-- enqueue_due_assignment_notifications: a STATEMENT trigger in Postgres (scans every published, not yet announced assignment); here it runs per row, which finds nothing new after the first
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
-- exam_sessions_log_strict_off: turning strict mode off is logged (device / ip stay empty: a trigger has no request headers)
CREATE TRIGGER at_exam_sessions_log_strict_off AFTER UPDATE ON exam_sessions FOR EACH ROW WHEN OLD.strict_mode AND NOT NEW.strict_mode BEGIN
  INSERT INTO exam_security_events (session_id, event_type) VALUES (NEW.id, 'strict_disabled');
END;
