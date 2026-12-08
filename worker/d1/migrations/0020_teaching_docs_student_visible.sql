-- 0020 teaching documents (phase 3): students may read a document unless a teacher switched it off. Applied with: npx wrangler d1 migrations apply helix --remote (from worker/).
-- Additive: one column on teaching_docs, default 1 (shown), so every existing document stays as it is. Student read access itself lives in the API read policies (policies.json), not in the database.

ALTER TABLE teaching_docs ADD COLUMN student_visible INTEGER NOT NULL DEFAULT 1 CHECK (student_visible IN (0, 1));
