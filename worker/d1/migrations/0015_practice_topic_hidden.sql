-- 0015 teacher hides a single topic (หัวข้อ) from the student แบบฝึกหัด page, per room. Applied with: npx wrangler d1 migrations apply helix --remote (from worker/).
-- Additive: one new table, no data touched. A row = that topic is hidden for that room; no row = shown. Only RPCs touch it (practice_topic_*).
-- Same shape as practice_lesson_hidden (0014): keyed by room so subjects linked by รวมแผน in the same room share one switch.

CREATE TABLE practice_topic_hidden (
  classroom_id TEXT NOT NULL,
  topic_id TEXT NOT NULL,
  hidden_by TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (classroom_id, topic_id),
  FOREIGN KEY (classroom_id) REFERENCES classrooms(id) ON DELETE CASCADE,
  FOREIGN KEY (topic_id) REFERENCES plan_topics(id) ON DELETE CASCADE,
  FOREIGN KEY (hidden_by) REFERENCES profiles(id) ON DELETE SET NULL
);
CREATE INDEX practice_topic_hidden_topic_idx ON practice_topic_hidden (topic_id);
