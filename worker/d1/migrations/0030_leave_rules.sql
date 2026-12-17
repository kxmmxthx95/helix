-- Existing leave_types remain the common immutable starting values and FK targets.
-- Append independent changes per audience. No leave request is rewritten.
CREATE TABLE IF NOT EXISTS leave_rules (
  revision INTEGER PRIMARY KEY AUTOINCREMENT,
  audience TEXT NOT NULL CHECK (audience IN ('student','staff')),
  effective TEXT NOT NULL,
  value TEXT NOT NULL CHECK (json_valid(value)),
  previous TEXT,
  actor TEXT NOT NULL,
  saved TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS leave_epoch (id INTEGER PRIMARY KEY CHECK (id=1), version INTEGER NOT NULL);
INSERT OR IGNORE INTO leave_epoch VALUES (1,0);

-- The Worker compares the epoch inside its write batch after computing calendar days.
CREATE TRIGGER IF NOT EXISTS leave_epoch_leave_rules_insert AFTER INSERT ON leave_rules BEGIN UPDATE leave_epoch SET version=version+1; END;
CREATE TRIGGER IF NOT EXISTS leave_epoch_leave_requests_insert AFTER INSERT ON leave_requests BEGIN UPDATE leave_epoch SET version=version+1; END;
CREATE TRIGGER IF NOT EXISTS leave_epoch_leave_requests_update AFTER UPDATE ON leave_requests BEGIN UPDATE leave_epoch SET version=version+1; END;
CREATE TRIGGER IF NOT EXISTS leave_epoch_leave_requests_delete AFTER DELETE ON leave_requests BEGIN UPDATE leave_epoch SET version=version+1; END;
CREATE TRIGGER IF NOT EXISTS leave_epoch_student_leave_requests_insert AFTER INSERT ON student_leave_requests BEGIN UPDATE leave_epoch SET version=version+1; END;
CREATE TRIGGER IF NOT EXISTS leave_epoch_student_leave_requests_update AFTER UPDATE ON student_leave_requests BEGIN UPDATE leave_epoch SET version=version+1; END;
CREATE TRIGGER IF NOT EXISTS leave_epoch_student_leave_requests_delete AFTER DELETE ON student_leave_requests BEGIN UPDATE leave_epoch SET version=version+1; END;
CREATE TRIGGER IF NOT EXISTS leave_epoch_academic_events_insert AFTER INSERT ON academic_events BEGIN UPDATE leave_epoch SET version=version+1; END;
CREATE TRIGGER IF NOT EXISTS leave_epoch_academic_events_update AFTER UPDATE ON academic_events BEGIN UPDATE leave_epoch SET version=version+1; END;
CREATE TRIGGER IF NOT EXISTS leave_epoch_academic_events_delete AFTER DELETE ON academic_events BEGIN UPDATE leave_epoch SET version=version+1; END;
CREATE TRIGGER IF NOT EXISTS leave_epoch_academic_event_departments_insert AFTER INSERT ON academic_event_departments BEGIN UPDATE leave_epoch SET version=version+1; END;
CREATE TRIGGER IF NOT EXISTS leave_epoch_academic_event_departments_update AFTER UPDATE ON academic_event_departments BEGIN UPDATE leave_epoch SET version=version+1; END;
CREATE TRIGGER IF NOT EXISTS leave_epoch_academic_event_departments_delete AFTER DELETE ON academic_event_departments BEGIN UPDATE leave_epoch SET version=version+1; END;
CREATE TRIGGER IF NOT EXISTS leave_epoch_academic_terms_insert AFTER INSERT ON academic_terms BEGIN UPDATE leave_epoch SET version=version+1; END;
CREATE TRIGGER IF NOT EXISTS leave_epoch_academic_terms_update AFTER UPDATE ON academic_terms BEGIN UPDATE leave_epoch SET version=version+1; END;
CREATE TRIGGER IF NOT EXISTS leave_epoch_academic_terms_delete AFTER DELETE ON academic_terms BEGIN UPDATE leave_epoch SET version=version+1; END;
CREATE TRIGGER IF NOT EXISTS leave_epoch_leave_types_insert AFTER INSERT ON leave_types BEGIN UPDATE leave_epoch SET version=version+1; END;
CREATE TRIGGER IF NOT EXISTS leave_epoch_leave_types_update AFTER UPDATE ON leave_types BEGIN UPDATE leave_epoch SET version=version+1; END;
CREATE TRIGGER IF NOT EXISTS leave_epoch_leave_types_delete AFTER DELETE ON leave_types BEGIN UPDATE leave_epoch SET version=version+1; END;
CREATE TRIGGER IF NOT EXISTS leave_epoch_profiles_update AFTER UPDATE OF department_id ON profiles BEGIN UPDATE leave_epoch SET version=version+1; END;
CREATE TRIGGER IF NOT EXISTS leave_epoch_students_update AFTER UPDATE OF department_id ON students BEGIN UPDATE leave_epoch SET version=version+1; END;

-- Preserve the original checks for clients outside a validated leave write.
DROP TRIGGER IF EXISTS vt_leave_requests_attachment_check_ins;
CREATE TRIGGER vt_leave_requests_attachment_check_ins BEFORE INSERT ON leave_requests FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 AND (SELECT settings FROM _ctx) IS NOT '{"leave":true}' BEGIN SELECT RAISE(ABORT, 'ลาต่อเนื่องเกิน วัน ต้องแนบเอกสารประกอบ') WHERE COALESCE(((SELECT requires_attachment_after_days FROM leave_types WHERE id = new.leave_type_id LIMIT 1) < (JULIANDAY(new.end_date) - JULIANDAY(new.start_date) + 1) AND (SELECT requires_attachment_after_days FROM leave_types WHERE id = new.leave_type_id LIMIT 1) IS NOT NULL AND new.attachment_path IS NULL), FALSE); END;
DROP TRIGGER IF EXISTS vt_leave_requests_attachment_check_upd;
CREATE TRIGGER vt_leave_requests_attachment_check_upd BEFORE UPDATE ON leave_requests FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 AND (SELECT settings FROM _ctx) IS NOT '{"leave":true}' BEGIN SELECT RAISE(ABORT, 'ลาต่อเนื่องเกิน วัน ต้องแนบเอกสารประกอบ') WHERE COALESCE(((SELECT requires_attachment_after_days FROM leave_types WHERE id = new.leave_type_id LIMIT 1) < (JULIANDAY(new.end_date) - JULIANDAY(new.start_date) + 1) AND (SELECT requires_attachment_after_days FROM leave_types WHERE id = new.leave_type_id LIMIT 1) IS NOT NULL AND new.attachment_path IS NULL), FALSE); END;
DROP TRIGGER IF EXISTS vt_student_leave_requests_attachment_check_ins;
CREATE TRIGGER vt_student_leave_requests_attachment_check_ins BEFORE INSERT ON student_leave_requests FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 AND (SELECT settings FROM _ctx) IS NOT '{"leave":true}' BEGIN SELECT RAISE(ABORT, 'ลาต่อเนื่องเกิน วัน ต้องแนบเอกสารประกอบ') WHERE COALESCE(((SELECT requires_attachment_after_days FROM leave_types WHERE id = new.leave_type_id LIMIT 1) < (JULIANDAY(new.end_date) - JULIANDAY(new.start_date) + 1) AND (SELECT requires_attachment_after_days FROM leave_types WHERE id = new.leave_type_id LIMIT 1) IS NOT NULL AND new.attachment_path IS NULL), FALSE); END;
DROP TRIGGER IF EXISTS vt_student_leave_requests_cutoff_check_ins;
CREATE TRIGGER vt_student_leave_requests_cutoff_check_ins BEFORE INSERT ON student_leave_requests FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 AND (SELECT settings FROM _ctx) IS NOT '{"leave":true}' BEGIN SELECT RAISE(ABORT, 'ยื่นลาของวันนี้ไม่ได้หลัง 08:00 น. กรุณาติดต่อครูประจำชั้น') WHERE COALESCE((STRFTIME('%H:%M', DATETIME('now', '+7 hours')) >= '08:00' AND new.end_date >= DATE('now', '+7 hours') AND new.start_date <= DATE('now', '+7 hours') AND new.status = 'pending'), FALSE); END;
