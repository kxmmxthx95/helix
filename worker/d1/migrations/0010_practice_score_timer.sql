-- 0010 practice score timer: an optional time limit per scored set. Applied with: npx wrangler d1 migrations apply helix --remote (from worker/).
-- Additive: three nullable columns. Take a D1 Time Travel bookmark first (npx wrangler d1 time-travel info helix).
-- configs.duration_minutes = the teacher's limit (NULL = untimed); attempts.expires_at = start + limit, capped at the window close, frozen when the attempt starts
-- (a later edit of the limit only affects new attempts); presets.duration_minutes = the limit as one of a preset's optional values.

ALTER TABLE practice_score_configs ADD COLUMN duration_minutes INTEGER CHECK (duration_minutes IS NULL OR duration_minutes > 0);
ALTER TABLE practice_attempts ADD COLUMN expires_at TEXT;
ALTER TABLE practice_score_presets ADD COLUMN duration_minutes INTEGER CHECK (duration_minutes IS NULL OR duration_minutes > 0);
CREATE INDEX practice_attempts_expiry_idx ON practice_attempts (expires_at) WHERE status = 'in_progress' AND expires_at IS NOT NULL;
