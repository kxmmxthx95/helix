-- 0013 practice set draw: the teacher can make ฝึก (unscored practice) draw N random questions per try instead of all of them.
-- Applied with: npx wrangler d1 migrations apply helix --remote (from worker/). Additive: one nullable column.
-- Take a D1 Time Travel bookmark first (npx wrangler d1 time-travel info helix).
-- NULL = every question (as before). A value >= the question count also means every question. Scored mode keeps its own draw size in practice_score_configs.

ALTER TABLE practice_sets ADD COLUMN practice_draw_count INTEGER CHECK (practice_draw_count IS NULL OR practice_draw_count > 0);
