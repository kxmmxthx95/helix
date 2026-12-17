-- 0027 career guidance (Holland RIASEC): one row per time a student finishes the 48-question inventory.
-- Applied with: npx wrangler d1 migrations apply helix --remote (from worker/). Additive: one new table, nothing existing is touched.
-- Written only through the guidance_submit RPC (it checks the 48 answers and computes the scores; the client never sends scores).
-- Raw answers are kept so the scoring can be corrected and recomputed later.

CREATE TABLE guidance_results (
  id TEXT NOT NULL DEFAULT (lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))),
  student_id TEXT NOT NULL,
  answers TEXT NOT NULL,
  score_r INTEGER NOT NULL,
  score_i INTEGER NOT NULL,
  score_a INTEGER NOT NULL,
  score_s INTEGER NOT NULL,
  score_e INTEGER NOT NULL,
  score_c INTEGER NOT NULL,
  code TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (id),
  FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
);
CREATE INDEX guidance_results_student_idx ON guidance_results (student_id, created_at);
