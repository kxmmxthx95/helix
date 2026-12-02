-- 0005 sports_colors hex CHECK. D1 limits a GLOB/LIKE pattern to 50 bytes; the 0004 pattern was 67, so every color insert failed
-- ("LIKE or GLOB pattern too complex"). SQLite cannot alter a CHECK, so the table is recreated; it is empty (no insert ever succeeded).
-- Apply with: npx wrangler d1 migrations apply helix --remote (from worker/).

DROP TABLE sports_colors;
CREATE TABLE sports_colors (
  id TEXT NOT NULL DEFAULT (lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6)))),
  sports_day_id TEXT NOT NULL,
  name TEXT NOT NULL,
  hex TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  PRIMARY KEY (id),
  FOREIGN KEY (sports_day_id) REFERENCES sports_days(id) ON DELETE CASCADE,
  UNIQUE (sports_day_id, name),
  CHECK ((length(trim(name)) > 0)),
  CHECK ((length(hex) = 7 AND substr(hex, 1, 1) = '#' AND substr(hex, 2) NOT GLOB '*[^0-9a-fA-F]*'))
);
