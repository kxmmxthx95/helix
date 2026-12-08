-- 0017 total score colors: school-wide colouring of the "รวม" column on the score sheet. Applied with: npx wrangler d1 migrations apply helix --remote (from worker/).
-- Additive: off by default (tc_on = 0), so nothing changes until staff turns it on. tc_hi/tc_lo are percents of the full total score; hi band >= tc_hi, mid >= tc_lo, else lo.
-- Written through the existing school_settings policy (super_admin / director / staff).

ALTER TABLE school_settings ADD COLUMN tc_on INTEGER NOT NULL DEFAULT 0 CHECK (tc_on IN (0,1));
ALTER TABLE school_settings ADD COLUMN tc_hi REAL NOT NULL DEFAULT 80 CHECK (tc_hi > 0 AND tc_hi <= 100);
ALTER TABLE school_settings ADD COLUMN tc_lo REAL NOT NULL DEFAULT 50 CHECK (tc_lo >= 0 AND tc_lo < tc_hi);
ALTER TABLE school_settings ADD COLUMN tc_hi_color TEXT NOT NULL DEFAULT 'green' CHECK (tc_hi_color IN ('green', 'yellow', 'orange', 'red', 'blue', 'gray'));
ALTER TABLE school_settings ADD COLUMN tc_mid_color TEXT NOT NULL DEFAULT 'yellow' CHECK (tc_mid_color IN ('green', 'yellow', 'orange', 'red', 'blue', 'gray'));
ALTER TABLE school_settings ADD COLUMN tc_lo_color TEXT NOT NULL DEFAULT 'red' CHECK (tc_lo_color IN ('green', 'yellow', 'orange', 'red', 'blue', 'gray'));
