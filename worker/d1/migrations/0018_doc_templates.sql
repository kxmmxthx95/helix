-- 0018 teaching-document templates (phase 1): per learning-area page templates on a 12x16 grid + one school-wide style row.
-- Applied with: npx wrangler d1 migrations apply helix --remote (from worker/). Additive: three new tables, no existing data touched.
-- Slots: kind 'content' (rich text) or 'image'; col/row/w/h are grid cells, bounds enforced here, overlap is checked by the editor.

CREATE TABLE doc_style (
  id INTEGER NOT NULL DEFAULT 1,
  font TEXT NOT NULL DEFAULT 'Sarabun' CHECK (font IN ('Sarabun', 'Noto Sans Thai', 'Noto Serif Thai')),
  accent TEXT NOT NULL DEFAULT '#1d4ed8' CHECK ((length(accent) = 7 AND substr(accent, 1, 1) = '#' AND substr(accent, 2) NOT GLOB '*[^0-9a-fA-F]*')),
  header_note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (id),
  CHECK ((id = 1))
);
INSERT INTO doc_style (id) VALUES (1);
CREATE TABLE doc_templates (
  id TEXT NOT NULL DEFAULT (lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))),
  learning_area_id TEXT NOT NULL,
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (id),
  FOREIGN KEY (learning_area_id) REFERENCES learning_areas(id) ON DELETE CASCADE,
  UNIQUE (learning_area_id, name),
  CHECK ((length(trim(name)) > 0))
);
CREATE TABLE doc_template_slots (
  id TEXT NOT NULL DEFAULT (lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))),
  template_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('content', 'image')),
  col INTEGER NOT NULL CHECK (col >= 0),
  row INTEGER NOT NULL CHECK (row >= 0),
  w INTEGER NOT NULL CHECK (w >= 1),
  h INTEGER NOT NULL CHECK (h >= 1),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (id),
  FOREIGN KEY (template_id) REFERENCES doc_templates(id) ON DELETE CASCADE,
  CHECK ((col + w <= 12)),
  CHECK ((row + h <= 16))
);
CREATE INDEX doc_templates_area_idx ON doc_templates (learning_area_id, sort_order);
CREATE INDEX doc_template_slots_template_idx ON doc_template_slots (template_id);
