-- 0032 an exam question that students have already answered keeps its content: prompt, answer key, points and choices are locked.
-- Tags, topic and difficulty stay editable. super_admin may still correct it (audit_exam_questions_update records the change).
-- "Answered" = a row in exam_attempt_answers (practice answers do not lock). Apply with: npx wrangler d1 migrations apply helix --remote (from worker/).
-- Scores are stored per answer (is_correct), so changing the key afterwards would make the review page disagree with the grades already given.

CREATE INDEX IF NOT EXISTS exam_attempt_answers_question_idx ON exam_attempt_answers (question_id);

DROP TRIGGER IF EXISTS vt_exam_questions_locked_upd;
CREATE TRIGGER vt_exam_questions_locked_upd BEFORE UPDATE ON exam_questions FOR EACH ROW
WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0
  AND (NEW.prompt IS NOT OLD.prompt OR json(NEW.prompt_json) IS NOT json(OLD.prompt_json) OR NEW.correct_answer IS NOT OLD.correct_answer OR NEW.question_type IS NOT OLD.question_type OR NEW.points IS NOT OLD.points)
  AND EXISTS (SELECT 1 FROM exam_attempt_answers WHERE question_id = OLD.id)
  AND NOT EXISTS (SELECT 1 FROM profile_roles WHERE profile_id = (SELECT uid FROM _ctx) AND role = 'super_admin')
BEGIN SELECT RAISE(ABORT, 'ข้อสอบนี้มีนักเรียนตอบแล้ว แก้โจทย์/เฉลย/ตัวเลือกไม่ได้ (คัดลอกเป็นข้อใหม่แทน)'); END;

DROP TRIGGER IF EXISTS vt_exam_question_choices_locked_ins;
CREATE TRIGGER vt_exam_question_choices_locked_ins BEFORE INSERT ON exam_question_choices FOR EACH ROW
WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0
  AND EXISTS (SELECT 1 FROM exam_attempt_answers WHERE question_id = NEW.question_id)
  AND NOT EXISTS (SELECT 1 FROM profile_roles WHERE profile_id = (SELECT uid FROM _ctx) AND role = 'super_admin')
BEGIN SELECT RAISE(ABORT, 'ข้อสอบนี้มีนักเรียนตอบแล้ว แก้โจทย์/เฉลย/ตัวเลือกไม่ได้ (คัดลอกเป็นข้อใหม่แทน)'); END;

DROP TRIGGER IF EXISTS vt_exam_question_choices_locked_upd;
CREATE TRIGGER vt_exam_question_choices_locked_upd BEFORE UPDATE ON exam_question_choices FOR EACH ROW
WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0
  AND (NEW.question_id IS NOT OLD.question_id OR NEW.label IS NOT OLD.label OR json(NEW.label_json) IS NOT json(OLD.label_json) OR NEW.is_correct IS NOT OLD.is_correct OR NEW.position IS NOT OLD.position)
  AND EXISTS (SELECT 1 FROM exam_attempt_answers WHERE question_id = OLD.question_id)
  AND NOT EXISTS (SELECT 1 FROM profile_roles WHERE profile_id = (SELECT uid FROM _ctx) AND role = 'super_admin')
BEGIN SELECT RAISE(ABORT, 'ข้อสอบนี้มีนักเรียนตอบแล้ว แก้โจทย์/เฉลย/ตัวเลือกไม่ได้ (คัดลอกเป็นข้อใหม่แทน)'); END;

DROP TRIGGER IF EXISTS vt_exam_question_choices_locked_del;
CREATE TRIGGER vt_exam_question_choices_locked_del BEFORE DELETE ON exam_question_choices FOR EACH ROW
WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0
  AND EXISTS (SELECT 1 FROM exam_attempt_answers WHERE question_id = OLD.question_id)
  AND NOT EXISTS (SELECT 1 FROM profile_roles WHERE profile_id = (SELECT uid FROM _ctx) AND role = 'super_admin')
BEGIN SELECT RAISE(ABORT, 'ข้อสอบนี้มีนักเรียนตอบแล้ว แก้โจทย์/เฉลย/ตัวเลือกไม่ได้ (คัดลอกเป็นข้อใหม่แทน)'); END;
