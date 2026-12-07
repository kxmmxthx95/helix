-- 0009 practice score presets: a teacher's own saved starting values for the "ตั้งเก็บคะแนน" form. Applied with: npx wrangler d1 migrations apply helix --remote (from worker/).
-- Additive: one new table. Take a D1 Time Travel bookmark first (npx wrangler d1 time-travel info helix).
-- A column left NULL is not part of the preset (applying it keeps the form's own value). Only RPCs touch the table (practice_score_preset_*), always scoped to owner_id.

CREATE TABLE practice_score_presets (
  id TEXT NOT NULL DEFAULT (lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))),
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL CHECK (length(trim(name)) > 0),
  question_count INTEGER CHECK (question_count IS NULL OR question_count > 0),
  max_score REAL CHECK (max_score IS NULL OR max_score > 0),
  attempts_per_day INTEGER CHECK (attempts_per_day IS NULL OR attempts_per_day > 0),
  pass_pct INTEGER CHECK (pass_pct IS NULL OR pass_pct BETWEEN 0 AND 100),
  opens_at TEXT,
  closes_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (id),
  FOREIGN KEY (owner_id) REFERENCES profiles(id) ON DELETE CASCADE,
  UNIQUE (owner_id, name)
);
