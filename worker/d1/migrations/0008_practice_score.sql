-- 0008 practice score mode (แบบฝึกหัด: โหมดเก็บคะแนน). Applied with: npx wrangler d1 migrations apply helix --remote (from worker/).
-- Additive: one new table + two nullable columns on practice_attempts. Take a D1 Time Travel bookmark first (npx wrangler d1 time-travel info helix).
-- A config = one practice set scored for one teaching assignment (room x subject): window, attempts per day, pass %, draw size. Its score_item is the gradebook column.
-- Scored attempts carry config_id + max_score (points of the drawn questions); every other attempt stays plain practice. Only RPCs touch the table (practice_score_*).

CREATE TABLE practice_score_configs (
  id TEXT NOT NULL DEFAULT (lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))),
  teaching_assignment_id TEXT NOT NULL,
  set_id TEXT NOT NULL,
  score_item_id TEXT NOT NULL,
  question_count INTEGER NOT NULL CHECK (question_count > 0),
  opens_at TEXT,
  closes_at TEXT,
  attempts_per_day INTEGER NOT NULL DEFAULT 1 CHECK (attempts_per_day > 0),
  pass_pct INTEGER NOT NULL DEFAULT 50 CHECK (pass_pct BETWEEN 0 AND 100),
  created_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (id),
  FOREIGN KEY (teaching_assignment_id) REFERENCES teaching_assignments(id) ON DELETE CASCADE,
  FOREIGN KEY (set_id) REFERENCES practice_sets(id) ON DELETE CASCADE,
  FOREIGN KEY (score_item_id) REFERENCES score_items(id) ON DELETE CASCADE,
  FOREIGN KEY (created_by) REFERENCES profiles(id) ON DELETE SET NULL,
  UNIQUE (teaching_assignment_id, set_id)
);
CREATE INDEX practice_score_configs_set_idx ON practice_score_configs (set_id);

ALTER TABLE practice_attempts ADD COLUMN config_id TEXT REFERENCES practice_score_configs(id) ON DELETE SET NULL;
ALTER TABLE practice_attempts ADD COLUMN max_score REAL;
CREATE INDEX practice_attempts_config_idx ON practice_attempts (config_id, student_id);
