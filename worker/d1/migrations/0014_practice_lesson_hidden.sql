-- 0014 teacher hides a lesson card from the student แบบฝึกหัด page (per room). Applied with: npx wrangler d1 migrations apply helix --remote (from worker/).
-- Additive: one new table, no data touched. A row = that lesson is hidden for that room; no row = shown (the default). Only RPCs touch it (practice_lesson_*).
-- Keyed by room, not by teaching assignment, so subjects linked by รวมแผน in the same room share one switch.

CREATE TABLE practice_lesson_hidden (
  classroom_id TEXT NOT NULL,
  lesson_id TEXT NOT NULL,
  hidden_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (classroom_id, lesson_id),
  FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE,
  FOREIGN KEY (lesson_id) REFERENCES plan_lessons(id) ON DELETE CASCADE,
  FOREIGN KEY (hidden_by) REFERENCES profiles(id) ON DELETE SET NULL
);
CREATE INDEX practice_lesson_hidden_lesson_idx ON practice_lesson_hidden (lesson_id);
