-- 0021 page templates become school-wide: drop doc_templates.learning_area_id, names unique across the school.
-- Applied with: npx wrangler d1 migrations apply helix --remote (from worker/).
-- SQLite cannot drop a column that sits in a UNIQUE / FOREIGN KEY, so both tables are rebuilt with their ids kept
-- (documents point at templates by id, and document content at slot ids). Names that now collide are numbered "name (2)".
-- Safe only while no teaching_doc_pages row exists for a template being dropped: DROP TABLE on the parent is blocked by the RESTRICT foreign key otherwise (none at the time of writing).

CREATE TABLE doc_templates_keep AS
  SELECT id, name, sort_order, created_at, row_number() OVER (PARTITION BY name ORDER BY sort_order, created_at, id) AS n FROM doc_templates;
CREATE TABLE doc_template_slots_keep AS SELECT * FROM doc_template_slots;

DROP TABLE doc_template_slots;
DROP TABLE doc_templates;

CREATE TABLE doc_templates (
  id TEXT NOT NULL DEFAULT (lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))),
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (id),
  UNIQUE (name),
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

INSERT INTO doc_templates (id, name, sort_order, created_at)
  SELECT id, CASE WHEN n > 1 THEN name || ' (' || n || ')' ELSE name END, sort_order, created_at FROM doc_templates_keep;
INSERT INTO doc_template_slots (id, template_id, kind, col, row, w, h, created_at)
  SELECT id, template_id, kind, col, row, w, h, created_at FROM doc_template_slots_keep;

DROP TABLE doc_template_slots_keep;
DROP TABLE doc_templates_keep;

CREATE INDEX doc_templates_order_idx ON doc_templates (sort_order);
CREATE INDEX doc_template_slots_template_idx ON doc_template_slots (template_id);
