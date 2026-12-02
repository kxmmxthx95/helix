-- Sports day (กีฬาสี): hand-written, loaded after triggers-external.sql; migrations/0004_sports_day.sql carries it verbatim (a test checks it).
-- A student has one color per sports day; an athlete entry needs that color and must fit the event's per-color quota (quota x team_size for a team event).
-- A student who is already an athlete cannot change color (their entries would then count against the wrong color).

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
DROP TRIGGER IF EXISTS vt_sports_athlete_check_ins;
CREATE TRIGGER vt_sports_athlete_check_ins BEFORE INSERT ON sports_athletes FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  SELECT RAISE(ABORT, 'student is already entered in this event') WHERE EXISTS (SELECT 1 FROM sports_athletes WHERE event_id = NEW.event_id AND student_id = NEW.student_id);
  SELECT RAISE(ABORT, 'student has no color in this sports day') WHERE NOT EXISTS (SELECT 1 FROM sports_color_members m JOIN sports_events e ON e.sports_day_id = m.sports_day_id WHERE e.id = NEW.event_id AND m.student_id = NEW.student_id);
  SELECT RAISE(ABORT, 'color quota reached for this event') WHERE (SELECT COUNT(*) FROM sports_athletes a JOIN sports_events e ON e.id = a.event_id JOIN sports_color_members m ON m.sports_day_id = e.sports_day_id AND m.student_id = a.student_id WHERE a.event_id = NEW.event_id AND m.color_id = (SELECT m2.color_id FROM sports_color_members m2 WHERE m2.sports_day_id = e.sports_day_id AND m2.student_id = NEW.student_id)) >= (SELECT quota * COALESCE(team_size, 1) FROM sports_events WHERE id = NEW.event_id);
END;
DROP TRIGGER IF EXISTS vt_sports_athlete_check_upd;
CREATE TRIGGER vt_sports_athlete_check_upd BEFORE UPDATE ON sports_athletes FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  SELECT RAISE(ABORT, 'an athlete entry cannot be moved, delete it and add a new one') WHERE OLD.event_id <> NEW.event_id OR OLD.student_id <> NEW.student_id;
END;
DROP TRIGGER IF EXISTS vt_sports_event_check_upd;
CREATE TRIGGER vt_sports_event_check_upd BEFORE UPDATE ON sports_events FOR EACH ROW WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0 BEGIN
  SELECT RAISE(ABORT, 'quota is below the athletes already entered') WHERE EXISTS (SELECT 1 FROM sports_athletes a JOIN sports_color_members m ON m.sports_day_id = NEW.sports_day_id AND m.student_id = a.student_id WHERE a.event_id = NEW.id GROUP BY m.color_id HAVING COUNT(*) > NEW.quota * COALESCE(NEW.team_size, 1));
END;
