ALTER TABLE doc_template_slots ADD COLUMN starter_text TEXT
  CHECK (starter_text IS NULL OR (kind = 'content' AND length(starter_text) <= 2000));
