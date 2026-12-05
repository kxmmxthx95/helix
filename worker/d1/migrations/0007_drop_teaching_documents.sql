-- 0007 drop the teaching-documents feature (เอกสารการสอน: documents, review, document tasks, print queue, links from ผังการเรียน).
-- Applied with: npx wrangler d1 migrations apply helix --remote (from worker/).
-- DESTRUCTIVE and not reversible except by D1 Time Travel: every row of the tables below is deleted. Take a bookmark first (npx wrangler d1 time-travel info helix).
-- Triggers and indexes on these tables go with them. The files in the Supabase 'subject-documents' bucket are NOT touched; delete the bucket separately if the files are not wanted.
-- Children first: plan_*_files, print and task rows, then doc_files, then doc_topics, then doc_lessons.

DROP TABLE plan_lesson_files;
DROP TABLE plan_topic_files;
DROP TABLE doc_print_emails;
DROP TABLE doc_print_requests;
DROP TABLE doc_task_files;
DROP TABLE doc_tasks;
DROP TABLE doc_targets;
DROP TABLE doc_files;
DROP TABLE doc_topics;
DROP TABLE doc_lessons;
