-- 0019 teaching documents (phase 2): one document per plan lesson or plan topic, made of pages; each page picks a doc template (0018) and holds the content of its slots.
-- Applied with: npx wrangler d1 migrations apply helix --remote (from worker/). Additive: three new tables, nothing existing is touched.
-- Written only through the teaching_doc_save RPC (checks the caller, a version for conflicts, and replaces the pages in one transaction); read through the API.
-- teaching_doc_blocks.slot_id has no foreign key on purpose: deleting a template slot must not delete the teachers' content (it stays, hidden).

CREATE TABLE teaching_docs (
  id TEXT NOT NULL DEFAULT (lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))),
  lesson_id TEXT NOT NULL,
  topic_id TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (id),
  FOREIGN KEY (lesson_id) REFERENCES plan_lessons(id) ON DELETE CASCADE,
  FOREIGN KEY (topic_id) REFERENCES plan_topics(id) ON DELETE CASCADE,
  FOREIGN KEY (updated_by) REFERENCES profiles(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX teaching_docs_lesson_uidx ON teaching_docs (lesson_id) WHERE topic_id IS NULL;
CREATE UNIQUE INDEX teaching_docs_topic_uidx ON teaching_docs (topic_id) WHERE topic_id IS NOT NULL;
CREATE TABLE teaching_doc_pages (
  id TEXT NOT NULL DEFAULT (lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))),
  doc_id TEXT NOT NULL,
  template_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  PRIMARY KEY (id),
  FOREIGN KEY (doc_id) REFERENCES teaching_docs(id) ON DELETE CASCADE,
  FOREIGN KEY (template_id) REFERENCES doc_templates(id) ON DELETE RESTRICT
);
CREATE INDEX teaching_doc_pages_doc_idx ON teaching_doc_pages (doc_id, sort_order);
CREATE TABLE teaching_doc_blocks (
  page_id TEXT NOT NULL,
  slot_id TEXT NOT NULL,
  body TEXT NOT NULL,
  PRIMARY KEY (page_id, slot_id),
  FOREIGN KEY (page_id) REFERENCES teaching_doc_pages(id) ON DELETE CASCADE
);
