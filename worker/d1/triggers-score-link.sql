-- Hand-written, loaded last; migrations/0011_score_item_link.sql carries the ALTER plus this file verbatim.
-- Linked classes (same plan_group_id) share the definition of their score items: a new / edited / deleted item in one class is mirrored to the others,
-- paired by score_items.mirror_key. Per-student scores stay per class. A class that already holds scores is never overwritten or emptied
-- (its max_score only follows while every score still fits; its item is deleted only when nothing hangs on it), so it simply diverges.
-- Mirrored inserts carry a mirror_key, which is what keeps the insert trigger from firing on them; mirrored updates only touch rows that still differ, so they settle.

DROP TRIGGER IF EXISTS at_score_items_mirror_ins;
CREATE TRIGGER at_score_items_mirror_ins AFTER INSERT ON score_items FOR EACH ROW WHEN NEW.mirror_key IS NULL AND COALESCE((SELECT fixing FROM _ctx), 0) = 0 AND (SELECT plan_group_id FROM teaching_assignments WHERE id = NEW.teaching_assignment_id) IS NOT NULL BEGIN
  UPDATE score_items SET mirror_key = NEW.id WHERE id = NEW.id;
  INSERT INTO score_items (teaching_assignment_id, kind, label, max_score, description, due_date, publish_at, requires_submission, mirror_key)
  SELECT m.id, NEW.kind, NEW.label, NEW.max_score, NEW.description, NEW.due_date, NEW.publish_at, NEW.requires_submission, NEW.id
  FROM teaching_assignments a JOIN teaching_assignments m ON m.plan_group_id = a.plan_group_id AND m.id <> a.id WHERE a.id = NEW.teaching_assignment_id;
END;

DROP TRIGGER IF EXISTS at_score_items_mirror_upd;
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

DROP TRIGGER IF EXISTS at_score_items_mirror_del;
CREATE TRIGGER at_score_items_mirror_del AFTER DELETE ON score_items FOR EACH ROW WHEN OLD.mirror_key IS NOT NULL AND COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  DELETE FROM score_items WHERE mirror_key = OLD.mirror_key AND id <> OLD.id
    AND teaching_assignment_id IN (SELECT m.id FROM teaching_assignments a JOIN teaching_assignments m ON m.plan_group_id = a.plan_group_id AND m.id <> a.id WHERE a.id = OLD.teaching_assignment_id)
    AND NOT EXISTS (SELECT 1 FROM student_item_scores s WHERE s.score_item_id = score_items.id)
    AND NOT EXISTS (SELECT 1 FROM assignment_submissions s WHERE s.score_item_id = score_items.id)
    AND NOT EXISTS (SELECT 1 FROM practice_score_configs s WHERE s.score_item_id = score_items.id);
END;

-- The collect/exam ratio and the split-exam switch follow the linked classes too.
DROP TRIGGER IF EXISTS at_teaching_assignments_score_settings_mirror;
CREATE TRIGGER at_teaching_assignments_score_settings_mirror AFTER UPDATE OF score_collect_pct, score_exam_pct, split_exam_items ON teaching_assignments FOR EACH ROW WHEN NEW.plan_group_id IS NOT NULL AND COALESCE((SELECT fixing FROM _ctx), 0) = 0
  AND (OLD.score_collect_pct IS NOT NEW.score_collect_pct OR OLD.score_exam_pct IS NOT NEW.score_exam_pct OR OLD.split_exam_items IS NOT NEW.split_exam_items) BEGIN
  UPDATE teaching_assignments SET score_collect_pct = NEW.score_collect_pct, score_exam_pct = NEW.score_exam_pct, split_exam_items = NEW.split_exam_items, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
  WHERE plan_group_id = NEW.plan_group_id AND id <> NEW.id
    AND (score_collect_pct IS NOT NEW.score_collect_pct OR score_exam_pct IS NOT NEW.score_exam_pct OR split_exam_items IS NOT NEW.split_exam_items);
END;

-- Attachments of a posted item follow it to the linked classes' paired items; the row points at the same stored file (see storage/authz.ts for who may read it).
DROP TRIGGER IF EXISTS at_assignment_attachments_mirror_ins;
CREATE TRIGGER at_assignment_attachments_mirror_ins AFTER INSERT ON assignment_attachments FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  INSERT INTO assignment_attachments (score_item_id, storage_path, file_name)
  SELECT mi.id, NEW.storage_path, NEW.file_name FROM score_items si
    JOIN teaching_assignments a ON a.id = si.teaching_assignment_id
    JOIN teaching_assignments m ON m.plan_group_id = a.plan_group_id AND m.id <> a.id
    JOIN score_items mi ON mi.teaching_assignment_id = m.id AND mi.mirror_key = si.mirror_key
  WHERE si.id = NEW.score_item_id AND si.mirror_key IS NOT NULL AND a.plan_group_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM assignment_attachments x WHERE x.score_item_id = mi.id AND x.storage_path = NEW.storage_path);
END;

DROP TRIGGER IF EXISTS at_assignment_attachments_mirror_del;
CREATE TRIGGER at_assignment_attachments_mirror_del AFTER DELETE ON assignment_attachments FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  DELETE FROM assignment_attachments WHERE storage_path = OLD.storage_path AND score_item_id IN (
    SELECT mi.id FROM score_items si
      JOIN teaching_assignments a ON a.id = si.teaching_assignment_id
      JOIN teaching_assignments m ON m.plan_group_id = a.plan_group_id AND m.id <> a.id
      JOIN score_items mi ON mi.teaching_assignment_id = m.id AND mi.mirror_key = si.mirror_key
    WHERE si.id = OLD.score_item_id AND si.mirror_key IS NOT NULL AND a.plan_group_id IS NOT NULL);
END;
