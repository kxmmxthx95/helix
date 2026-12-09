-- 0024 teaching documents cleanup: the template/slot model is gone (0023 moved every document into teaching_docs.body).
-- Applied with: npx wrangler d1 migrations apply helix --remote (from worker/), only after 0023 and after the code that reads `body` is live.
-- Irreversible: drops the old page/slot content and the templates. Pictures stay in the teaching-doc-images bucket (0023 kept their URLs in body).

DROP TABLE teaching_doc_blocks;
DROP TABLE teaching_doc_pages;
DROP TABLE doc_template_slots;
DROP TABLE doc_templates;
