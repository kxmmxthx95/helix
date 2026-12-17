-- 0028 career guidance: which test a result belongs to. Existing rows are the Holland RIASEC inventory.
-- Applied with: npx wrangler d1 migrations apply helix --remote (from worker/). Additive: one column with a default, nothing existing is rewritten.
-- Apply BEFORE the Worker that reads the column is deployed.

ALTER TABLE guidance_results ADD COLUMN test TEXT NOT NULL DEFAULT 'riasec';
