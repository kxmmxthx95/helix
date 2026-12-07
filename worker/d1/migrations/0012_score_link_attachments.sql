-- 0012 linked classes (รวมแผน), part 2: attachments of an item follow it to the paired items of linked classes; one-off backfill of items created before 0011.
-- Apply with: npx wrangler d1 migrations apply helix --remote (from worker/). Take a D1 Time Travel bookmark first (npx wrangler d1 time-travel info helix).
-- Backfill, per plan group: the class with the most items is the source. Classes with no items get a copy (and the source's ratio); classes that already have items keep them
-- and only pair items of the same kind + label. Nothing is deleted or overwritten. Runs with _ctx.fixing = 1 so no mirror / audit trigger fires on it.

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

UPDATE _ctx SET fixing = 1;

CREATE TABLE link_src AS
  SELECT g, id FROM (
    SELECT ta.plan_group_id AS g, ta.id, ROW_NUMBER() OVER (PARTITION BY ta.plan_group_id ORDER BY (SELECT COUNT(*) FROM score_items si WHERE si.teaching_assignment_id = ta.id) DESC, ta.id) AS rn,
           (SELECT COUNT(*) FROM score_items si WHERE si.teaching_assignment_id = ta.id) AS n
    FROM teaching_assignments ta WHERE ta.plan_group_id IS NOT NULL) WHERE rn = 1 AND n > 0;

UPDATE score_items SET mirror_key = id WHERE mirror_key IS NULL AND teaching_assignment_id IN (SELECT id FROM link_src);

-- empty classes: ratio first (while they are still empty), then the items
UPDATE teaching_assignments SET
  score_collect_pct = (SELECT s.score_collect_pct FROM teaching_assignments s JOIN link_src l ON l.id = s.id WHERE l.g = teaching_assignments.plan_group_id),
  score_exam_pct = (SELECT s.score_exam_pct FROM teaching_assignments s JOIN link_src l ON l.id = s.id WHERE l.g = teaching_assignments.plan_group_id),
  split_exam_items = (SELECT s.split_exam_items FROM teaching_assignments s JOIN link_src l ON l.id = s.id WHERE l.g = teaching_assignments.plan_group_id)
WHERE plan_group_id IN (SELECT g FROM link_src) AND id NOT IN (SELECT id FROM link_src)
  AND NOT EXISTS (SELECT 1 FROM score_items si WHERE si.teaching_assignment_id = teaching_assignments.id);

INSERT INTO score_items (teaching_assignment_id, kind, label, max_score, description, due_date, publish_at, requires_submission, notified_at, mirror_key)
SELECT m.id, si.kind, si.label, si.max_score, si.description, si.due_date, si.publish_at, si.requires_submission, si.notified_at, si.mirror_key
FROM link_src l JOIN score_items si ON si.teaching_assignment_id = l.id
  JOIN teaching_assignments m ON m.plan_group_id = l.g AND m.id <> l.id
WHERE NOT EXISTS (SELECT 1 FROM score_items x WHERE x.teaching_assignment_id = m.id);

-- classes that already had items: pair same kind + label
UPDATE score_items SET mirror_key = (
  SELECT s.mirror_key FROM score_items s JOIN link_src l ON l.id = s.teaching_assignment_id
  WHERE l.g = (SELECT plan_group_id FROM teaching_assignments WHERE id = score_items.teaching_assignment_id) AND s.kind = score_items.kind AND s.label = score_items.label LIMIT 1)
WHERE mirror_key IS NULL AND teaching_assignment_id NOT IN (SELECT id FROM link_src)
  AND teaching_assignment_id IN (SELECT id FROM teaching_assignments WHERE plan_group_id IN (SELECT g FROM link_src));

-- attachments: every paired item gets the files of its mates (same stored file)
INSERT INTO assignment_attachments (score_item_id, storage_path, file_name)
SELECT DISTINCT mi.id, aa.storage_path, aa.file_name FROM assignment_attachments aa
  JOIN score_items si ON si.id = aa.score_item_id AND si.mirror_key IS NOT NULL
  JOIN teaching_assignments a ON a.id = si.teaching_assignment_id AND a.plan_group_id IS NOT NULL
  JOIN teaching_assignments m ON m.plan_group_id = a.plan_group_id AND m.id <> a.id
  JOIN score_items mi ON mi.teaching_assignment_id = m.id AND mi.mirror_key = si.mirror_key
WHERE NOT EXISTS (SELECT 1 FROM assignment_attachments x WHERE x.score_item_id = mi.id AND x.storage_path = aa.storage_path);

DROP TABLE link_src;
UPDATE _ctx SET fixing = 0;
