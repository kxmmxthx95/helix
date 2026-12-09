-- 0023 teaching documents become one flowing Word-like document (Plate JSON in teaching_docs.body) instead of template pages with slots.
-- Applied with: npx wrangler d1 migrations apply helix --remote (from worker/). Additive: one column, filled from the old pages; the old tables stay until the cleanup migration.
-- Conversion per document: pages in order, a page_break node before every page but the first; inside a page, slots top-to-bottom then left-to-right;
-- a content slot contributes its Plate nodes, an image slot becomes an img node. Blocks of slots no longer in the page's template (hidden content) are skipped.

ALTER TABLE teaching_docs ADD COLUMN body TEXT NOT NULL DEFAULT '[]';

UPDATE teaching_docs SET body = COALESCE((
  SELECT json_group_array(json(node) ORDER BY po, brk, r, c, k) FROM (
    SELECT p.sort_order AS po, 0 AS brk, s.row AS r, s.col AS c, j.key AS k, j.value AS node
      FROM teaching_doc_pages p
      JOIN teaching_doc_blocks b ON b.page_id = p.id
      JOIN doc_template_slots s ON s.id = b.slot_id AND s.template_id = p.template_id AND s.kind = 'content'
      JOIN json_each(CASE WHEN json_valid(b.body) AND json_type(b.body) = 'array' THEN b.body ELSE '[]' END) j
     WHERE p.doc_id = teaching_docs.id
    UNION ALL
    SELECT p.sort_order, 0, s.row, s.col, 0, json_object('type', 'img', 'url', b.body, 'children', json_array(json_object('text', '')))
      FROM teaching_doc_pages p
      JOIN teaching_doc_blocks b ON b.page_id = p.id AND b.body <> ''
      JOIN doc_template_slots s ON s.id = b.slot_id AND s.template_id = p.template_id AND s.kind = 'image'
     WHERE p.doc_id = teaching_docs.id
    UNION ALL
    SELECT p.sort_order, -1, 0, 0, 0, json_object('type', 'page_break', 'children', json_array(json_object('text', '')))
      FROM teaching_doc_pages p
     WHERE p.doc_id = teaching_docs.id AND p.sort_order > (SELECT min(sort_order) FROM teaching_doc_pages WHERE doc_id = teaching_docs.id)
  )
), '[]');
