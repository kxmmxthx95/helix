-- Question images move from Supabase Storage to R2 (served by the files worker).
-- Apply ONLY after `node scripts/storage-to-r2.mjs exam-question-images` has copied every object into R2,
-- otherwise these questions show broken pictures.
UPDATE exam_questions
SET prompt_json = replace(prompt_json,
  'https://hncabywwkvdekongabln.supabase.co/storage/v1/object/public/exam-question-images/',
  'https://helix-files.adah.workers.dev/o/exam-question-images/')
WHERE prompt_json LIKE '%supabase.co/storage%'; -- short pattern: D1 rejects long LIKE patterns ("too complex")
