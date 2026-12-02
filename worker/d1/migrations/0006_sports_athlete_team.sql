-- 0006 sports athlete teams (ทีม). Applied with: npx wrangler d1 migrations apply helix --remote (from worker/).
-- Adds team_no to sports_athletes and backfills it: per event and color, entries in the order they were made fill team 1, then team 2, ...
-- Athletes whose student has no color any more keep team_no 1 (the backfill has no color to order them by).
-- Take a D1 Time Travel bookmark first (npx wrangler d1 time-travel info helix).

ALTER TABLE sports_athletes ADD COLUMN team_no INTEGER NOT NULL DEFAULT 1 CHECK (team_no >= 1);
WITH ranked AS (
  SELECT a.id, (ROW_NUMBER() OVER (PARTITION BY a.event_id, m.color_id ORDER BY a.created_at, a.id) - 1) / COALESCE(e.team_size, 1) + 1 AS team
  FROM sports_athletes a
  JOIN sports_events e ON e.id = a.event_id
  JOIN sports_color_members m ON m.sports_day_id = e.sports_day_id AND m.student_id = a.student_id
)
UPDATE sports_athletes SET team_no = (SELECT team FROM ranked WHERE ranked.id = sports_athletes.id) WHERE id IN (SELECT id FROM ranked);

-- triggers (verbatim copy of triggers-sports.sql)
-- Sports day (กีฬาสี): hand-written, loaded after triggers-external.sql; migrations/0004_sports_day.sql carries it verbatim (a test checks it).
-- A student has one color per sports day. An athlete entry needs that color, a team no between 1 and the event's quota, and room in that team (team_size seats; 1 for an individual event).
-- A student who is already an athlete cannot change or leave color (their entries would then count against the wrong team).

DROP TRIGGER IF EXISTS vt_sports_member_check_ins;
CREATE TRIGGER vt_sports_member_check_ins BEFORE INSERT ON sports_color_members FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  SELECT RAISE(ABORT, 'color belongs to a different sports day') WHERE (SELECT sports_day_id FROM sports_colors WHERE id = NEW.color_id) IS NOT NEW.sports_day_id;
  SELECT RAISE(ABORT, 'student belongs to a different department than the sports day') WHERE (SELECT department_id FROM students WHERE id = NEW.student_id) IS NOT (SELECT department_id FROM sports_days WHERE id = NEW.sports_day_id);
END;
DROP TRIGGER IF EXISTS vt_sports_member_check_upd;
CREATE TRIGGER vt_sports_member_check_upd BEFORE UPDATE ON sports_color_members FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  SELECT RAISE(ABORT, 'color belongs to a different sports day') WHERE (SELECT sports_day_id FROM sports_colors WHERE id = NEW.color_id) IS NOT NEW.sports_day_id;
  SELECT RAISE(ABORT, 'student is already an athlete, remove the entries before changing color') WHERE OLD.color_id <> NEW.color_id AND EXISTS (SELECT 1 FROM sports_athletes a JOIN sports_events e ON e.id = a.event_id WHERE e.sports_day_id = OLD.sports_day_id AND a.student_id = OLD.student_id);
END;
DROP TRIGGER IF EXISTS vt_sports_member_check_del;
CREATE TRIGGER vt_sports_member_check_del BEFORE DELETE ON sports_color_members FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  SELECT RAISE(ABORT, 'student is an athlete in this sports day, remove the entries first') WHERE EXISTS (SELECT 1 FROM sports_athletes a JOIN sports_events e ON e.id = a.event_id WHERE e.sports_day_id = OLD.sports_day_id AND a.student_id = OLD.student_id);
END;
DROP TRIGGER IF EXISTS vt_sports_athlete_check_ins;
CREATE TRIGGER vt_sports_athlete_check_ins BEFORE INSERT ON sports_athletes FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  SELECT RAISE(ABORT, 'student has no color in this sports day') WHERE NOT EXISTS (SELECT 1 FROM sports_color_members m JOIN sports_events e ON e.sports_day_id = m.sports_day_id WHERE e.id = NEW.event_id AND m.student_id = NEW.student_id);
  SELECT RAISE(ABORT, 'student is already entered in this event') WHERE EXISTS (SELECT 1 FROM sports_athletes WHERE event_id = NEW.event_id AND student_id = NEW.student_id);
  SELECT RAISE(ABORT, 'team is beyond the event''s team count') WHERE NEW.team_no > (SELECT quota FROM sports_events WHERE id = NEW.event_id);
  SELECT RAISE(ABORT, 'team is full') WHERE (SELECT COUNT(*) FROM sports_athletes b JOIN sports_color_members n ON n.sports_day_id = (SELECT sports_day_id FROM sports_events WHERE id = NEW.event_id) AND n.student_id = b.student_id WHERE b.event_id = NEW.event_id AND b.id <> NEW.id AND n.color_id = (SELECT m2.color_id FROM sports_color_members m2 WHERE m2.sports_day_id = (SELECT sports_day_id FROM sports_events WHERE id = NEW.event_id) AND m2.student_id = NEW.student_id) AND b.team_no = NEW.team_no) >= (SELECT COALESCE(team_size, 1) FROM sports_events WHERE id = NEW.event_id);
END;
DROP TRIGGER IF EXISTS vt_sports_athlete_check_upd;
CREATE TRIGGER vt_sports_athlete_check_upd BEFORE UPDATE ON sports_athletes FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  SELECT RAISE(ABORT, 'an athlete entry cannot be moved, delete it and add a new one') WHERE OLD.event_id <> NEW.event_id OR OLD.student_id <> NEW.student_id;
  SELECT RAISE(ABORT, 'team is beyond the event''s team count') WHERE NEW.team_no <> OLD.team_no AND NEW.team_no > (SELECT quota FROM sports_events WHERE id = NEW.event_id);
  SELECT RAISE(ABORT, 'team is full') WHERE NEW.team_no <> OLD.team_no AND (SELECT COUNT(*) FROM sports_athletes b JOIN sports_color_members n ON n.sports_day_id = (SELECT sports_day_id FROM sports_events WHERE id = NEW.event_id) AND n.student_id = b.student_id WHERE b.event_id = NEW.event_id AND b.id <> NEW.id AND n.color_id = (SELECT m2.color_id FROM sports_color_members m2 WHERE m2.sports_day_id = (SELECT sports_day_id FROM sports_events WHERE id = NEW.event_id) AND m2.student_id = NEW.student_id) AND b.team_no = NEW.team_no) >= (SELECT COALESCE(team_size, 1) FROM sports_events WHERE id = NEW.event_id);
END;
DROP TRIGGER IF EXISTS vt_sports_event_check_upd;
CREATE TRIGGER vt_sports_event_check_upd BEFORE UPDATE ON sports_events FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  SELECT RAISE(ABORT, 'a team would be over the new size or beyond the new team count') WHERE EXISTS (SELECT 1 FROM sports_athletes a JOIN sports_color_members m ON m.sports_day_id = NEW.sports_day_id AND m.student_id = a.student_id WHERE a.event_id = NEW.id AND (a.team_no > NEW.quota OR (SELECT COUNT(*) FROM sports_athletes b JOIN sports_color_members n ON n.sports_day_id = NEW.sports_day_id AND n.student_id = b.student_id WHERE b.event_id = NEW.id AND n.color_id = m.color_id AND b.team_no = a.team_no) > COALESCE(NEW.team_size, 1)));
END;
