-- 0002 timetable activation: what switching to a draft timetable from a date moved, dropped and cancelled (so it can be undone before the date).
-- Apply after 0001: npx wrangler d1 migrations apply helix --remote (from worker/).

CREATE TABLE timetable_activations (
  id TEXT NOT NULL DEFAULT (lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))),
  version_id TEXT NOT NULL,
  department_id TEXT NOT NULL,
  effective_from TEXT NOT NULL,
  activated_by TEXT NOT NULL,
  activated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  summary TEXT NOT NULL,
  undone_at TEXT,
  undone_by TEXT,
  PRIMARY KEY (id),
  FOREIGN KEY (version_id) REFERENCES timetable_versions(id) ON DELETE CASCADE,
  FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE RESTRICT
);
CREATE TABLE timetable_activation_moves (
  activation_id TEXT NOT NULL,
  slot_id TEXT NOT NULL,
  old_date TEXT NOT NULL,
  old_period INTEGER NOT NULL,
  new_date TEXT NOT NULL,
  new_period INTEGER NOT NULL,
  PRIMARY KEY (activation_id, slot_id),
  FOREIGN KEY (activation_id) REFERENCES timetable_activations(id) ON DELETE CASCADE
);
CREATE TABLE timetable_activation_dropped (
  activation_id TEXT NOT NULL,
  slot_id TEXT NOT NULL,
  teaching_assignment_id TEXT NOT NULL,
  slot_date TEXT NOT NULL,
  period_no INTEGER NOT NULL,
  note TEXT,
  created_at TEXT NOT NULL,
  topics TEXT NOT NULL,
  PRIMARY KEY (activation_id, slot_id),
  FOREIGN KEY (activation_id) REFERENCES timetable_activations(id) ON DELETE CASCADE
);
CREATE TABLE timetable_activation_covers (
  activation_id TEXT NOT NULL,
  cover_id TEXT NOT NULL,
  PRIMARY KEY (activation_id, cover_id),
  FOREIGN KEY (activation_id) REFERENCES timetable_activations(id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX timetable_activations_open ON timetable_activations (version_id) WHERE (undone_at IS NULL);

-- triggers (verbatim copy of triggers-activation.sql)
-- Hand-written, loaded after triggers-timetable.sql; migrations/0002_timetable_activation.sql carries it verbatim (a test checks it).
-- The plan-mirroring triggers (a topic placed in / removed from one class's slot goes to its linked classes) stand down while an activation runs
-- (_ctx.fixing = 1): activate_timetable / undo_timetable_activation move every assignment's plan themselves, so a mirror would shift a linked class twice.

DROP TRIGGER IF EXISTS at_teaching_plan_slot_topics_mirror_ins;
CREATE TRIGGER at_teaching_plan_slot_topics_mirror_ins AFTER INSERT ON teaching_plan_slot_topics FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  INSERT INTO teaching_plan_slots (teaching_assignment_id, slot_date, period_no)
  SELECT m.id, s.slot_date, s.period_no FROM teaching_plan_slots s JOIN teaching_assignments a ON a.id = s.teaching_assignment_id JOIN teaching_assignments m ON m.plan_group_id = a.plan_group_id AND m.id <> a.id WHERE s.id = NEW.slot_id AND a.plan_group_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM teaching_plan_slots y WHERE y.teaching_assignment_id = m.id AND y.slot_date = s.slot_date AND y.period_no = s.period_no) AND EXISTS (SELECT 1 FROM schedule_entries se WHERE se.teaching_assignment_id = m.id AND se.period_no = s.period_no AND se.day_of_week = CAST(strftime('%u', s.slot_date) AS INTEGER) AND EXISTS (SELECT 1 FROM timetable_entry_spans sp WHERE sp.entry_id = se.id AND sp.valid_from <= s.slot_date AND (sp.valid_until IS NULL OR s.slot_date < sp.valid_until))) AND NOT (SELECT COUNT(*) FROM academic_terms t WHERE t.department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = m.id) AND t.academic_year = (SELECT academic_year FROM teaching_assignments WHERE id = m.id) AND ((SELECT term FROM teaching_assignments WHERE id = m.id) IS NULL OR t.term_type = CASE (SELECT term FROM teaching_assignments WHERE id = m.id) WHEN 1 THEN 'term1' ELSE 'term2' END) AND t.status IN ('locked', 'archived')) > 0 AND EXISTS (SELECT 1 FROM plan_topics pt JOIN plan_lessons pl ON pl.id = pt.lesson_id WHERE pt.id = NEW.topic_id AND ((pl.grade_level_id = (SELECT gl.id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = m.id) AND EXISTS (SELECT 1 FROM plan_subjects ps, subjects sj WHERE ps.id = pl.subject_id AND sj.id = (SELECT subject_id FROM teaching_assignments WHERE id = m.id) AND ps.department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = m.id) AND substr(trim(sj.name_th), 1, length(trim(ps.name))) = trim(ps.name))) OR EXISTS (SELECT 1 FROM plan_lesson_subjects pls WHERE pls.lesson_id = pl.id AND pls.subject_id = (SELECT subject_id FROM teaching_assignments WHERE id = m.id))));
  INSERT OR IGNORE INTO teaching_plan_slot_topics (slot_id, topic_id, position)
  SELECT y.id, NEW.topic_id, NEW.position FROM teaching_plan_slots s JOIN teaching_assignments a ON a.id = s.teaching_assignment_id JOIN teaching_assignments m ON m.plan_group_id = a.plan_group_id AND m.id <> a.id JOIN teaching_plan_slots y ON y.teaching_assignment_id = m.id AND y.slot_date = s.slot_date AND y.period_no = s.period_no WHERE s.id = NEW.slot_id AND a.plan_group_id IS NOT NULL
    AND y.completed_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM teaching_plan_slot_topics x WHERE x.slot_id = y.id AND x.topic_id NOT IN (SELECT topic_id FROM teaching_plan_slot_topics WHERE slot_id = s.id)) AND EXISTS (SELECT 1 FROM schedule_entries se WHERE se.teaching_assignment_id = m.id AND se.period_no = s.period_no AND se.day_of_week = CAST(strftime('%u', s.slot_date) AS INTEGER) AND EXISTS (SELECT 1 FROM timetable_entry_spans sp WHERE sp.entry_id = se.id AND sp.valid_from <= s.slot_date AND (sp.valid_until IS NULL OR s.slot_date < sp.valid_until))) AND NOT (SELECT COUNT(*) FROM academic_terms t WHERE t.department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = m.id) AND t.academic_year = (SELECT academic_year FROM teaching_assignments WHERE id = m.id) AND ((SELECT term FROM teaching_assignments WHERE id = m.id) IS NULL OR t.term_type = CASE (SELECT term FROM teaching_assignments WHERE id = m.id) WHEN 1 THEN 'term1' ELSE 'term2' END) AND t.status IN ('locked', 'archived')) > 0 AND EXISTS (SELECT 1 FROM plan_topics pt JOIN plan_lessons pl ON pl.id = pt.lesson_id WHERE pt.id = NEW.topic_id AND ((pl.grade_level_id = (SELECT gl.id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = m.id) AND EXISTS (SELECT 1 FROM plan_subjects ps, subjects sj WHERE ps.id = pl.subject_id AND sj.id = (SELECT subject_id FROM teaching_assignments WHERE id = m.id) AND ps.department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = m.id) AND substr(trim(sj.name_th), 1, length(trim(ps.name))) = trim(ps.name))) OR EXISTS (SELECT 1 FROM plan_lesson_subjects pls WHERE pls.lesson_id = pl.id AND pls.subject_id = (SELECT subject_id FROM teaching_assignments WHERE id = m.id))));
END;
DROP TRIGGER IF EXISTS at_teaching_plan_slot_topics_mirror_del;
CREATE TRIGGER at_teaching_plan_slot_topics_mirror_del AFTER DELETE ON teaching_plan_slot_topics FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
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
DROP TRIGGER IF EXISTS at_teaching_plan_slots_mirror_clear;
CREATE TRIGGER at_teaching_plan_slots_mirror_clear BEFORE DELETE ON teaching_plan_slots FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  DELETE FROM teaching_plan_slots WHERE id IN (
    SELECT y.id FROM teaching_assignments a JOIN teaching_assignments m ON m.plan_group_id = a.plan_group_id AND m.id <> a.id
      JOIN teaching_plan_slots y ON y.teaching_assignment_id = m.id AND y.slot_date = OLD.slot_date AND y.period_no = OLD.period_no
    WHERE a.id = OLD.teaching_assignment_id AND a.plan_group_id IS NOT NULL AND y.completed_at IS NULL AND NOT (SELECT COUNT(*) FROM academic_terms t WHERE t.department_id = (SELECT gl.department_id FROM teaching_assignments ta JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE ta.id = m.id) AND t.academic_year = (SELECT academic_year FROM teaching_assignments WHERE id = m.id) AND ((SELECT term FROM teaching_assignments WHERE id = m.id) IS NULL OR t.term_type = CASE (SELECT term FROM teaching_assignments WHERE id = m.id) WHEN 1 THEN 'term1' ELSE 'term2' END) AND t.status IN ('locked', 'archived')) > 0
      AND NOT EXISTS (SELECT 1 FROM teaching_plan_slot_topics x WHERE x.slot_id = y.id AND x.topic_id NOT IN (SELECT topic_id FROM teaching_plan_slot_topics WHERE slot_id = OLD.id)));
END;
