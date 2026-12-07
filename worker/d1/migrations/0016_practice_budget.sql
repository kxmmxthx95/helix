-- 0016 practice budget: the share of the collect score that แบบฝึกหัด fills. Applied with: npx wrangler d1 migrations apply helix --remote (from worker/).
-- Additive: one nullable column. NULL = the old behaviour (one gradebook column per topic, weighted by its own max score). When set, the gradebook averages the
-- shown topics' shares and multiplies by this budget (computed on read, nothing is rewritten). Written only through practice_budget_set (checks the collect share).

ALTER TABLE teaching_assignments ADD COLUMN practice_budget REAL CHECK (practice_budget IS NULL OR practice_budget > 0);
