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
