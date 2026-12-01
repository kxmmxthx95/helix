# Timetable versions

Why: the timetable used to be one weekly template per department, so changing it mid-term rewrote history (plan slots, attendance, covers). D1 is the source of truth since the 2026-11-30 cutover; Postgres is frozen, so schema changes are hand-written in `worker/d1/` (the generated files are no longer regenerated).

## Model
* `schedule_entries` row = a **slot** (assignment + day + period). It never changes identity, so `period_attendance_records` and `attendance_covers` keep pointing at it.
* `timetable_versions` (per department): `draft` (no date, in force nowhere) or `active` with `effective_from`. The version in force on a date is the latest active one that has started; the base version "ตารางเดิม" starts at `0001-01-01`. Views `timetable_version_spans` / `timetable_entry_spans` give each version's `[valid_from, valid_until)`; `src/lib/timetableVersion.ts` is the same rule for the browser.
* `timetable_version_entries (version_id, entry_id, room_id)`: the slots a version uses, with that version's room. `period_definitions.version_id`: each version has its own period grid.
* Clash, period-type, room and term-lock checks run inside one version (`worker/d1/triggers-timetable.sql`). Triggers and queries that ask "what is scheduled on date D" use the spans (plan slots, daily-leave sync, event replacement, cover duties, `copy_plan_to_group`).
* Edits go through RPCs (`worker/src/rpc/timetable.ts`): `place_timetable_slot`, `move_timetable_slot`, `remove_timetable_slot`, `set_timetable_slot_room`. A slot in no version is deleted unless attendance or a cover points at it.

## Switching to a new timetable from a date (`worker/src/rpc/timetable-activation.ts`, migration `0002_timetable_activation.sql`)
A manager builds a draft version (slots via the RPCs above), then:
* `preview_timetable_activation(p_version_id, p_effective_from)` returns what would change, changing nothing;
* `activate_timetable(...)` does it in one batch: untaught plan slots from D move to the new timetable's periods of the same assignment, in order (topics and notes with them; periods taken by a taught slot or a noted slot are skipped; holidays and replacing events have no period); topics with no period left are dropped; pending period covers from D whose slot is not in the new timetable are cancelled (confirmed ones are only counted in the preview); every teacher is queued a LINE message (affected ones with their counts); the draft becomes active from D. D must be tomorrow or later (Thailand time) and after the running timetable's start. Assignments whose term is locked or has no dates are skipped and counted.
* `undo_timetable_activation(p_version_id)` until D: slots return to their cells, dropped topics are re-created, cancelled covers go back to pending, the version is a draft again, teachers are told. It refuses when a moved slot was taught or edited, or a new plan slot sits on an old cell.
What moved is kept in `timetable_activation_moves / _dropped / _covers` (children of `timetable_activations`). The plan-mirroring triggers stand down during both calls (`_ctx.fixing`, raised again before each statement because the ported "set" triggers switch it off): each assignment moves by its own grid.

## The screen (Timetable page → "สลับตารางสอน")
`src/components/TimetableVersionsSheet.tsx`: the running timetable, ones set to start (undo), drafts (open, start from a date after a preview, delete), earlier ones (view). "สร้างร่างจากตารางที่ใช้อยู่" = `create_timetable_draft` (copy of the grid and of the slots of terms not locked). Opening a version pins the editor to it (`PinnedVersionContext` in `src/hooks/useTimetableVersions.ts`; every schedule / period hook and mutation falls back to it, so the editor's call sites did not change). A draft is edited freely; one set to start or already replaced is read-only in the UI and refused by the RPCs; the running one keeps its history (a slot with attendance, a pending/confirmed cover or a taught plan slot cannot be moved or removed: the RPCs say to make a draft instead).

## Applying the migrations to production
`0001_timetable_versions.sql` then `0002_timetable_activation.sql` (apply together, they only add tables and triggers).
`schedule_entries` is not rebuilt: `period_attendance_records` references it `ON DELETE RESTRICT` and D1 cannot switch foreign keys off.
1. Rehearsed on 2026-12-01 on the nightly backup of 2026-11-30 (restored into a local sqlite: 599 users, 208 slots, 13,516 period attendance records, 74 covers, 40 period rows, 3 departments): both migrations apply in about 13 ms inside one transaction with foreign keys on, no foreign-key violation, the old data of all 131 existing tables is byte-identical (hash per table), tables / indexes / triggers / views equal a fresh build of the repo files (trigger text identical, so the live triggers have not drifted from the repo), every one of the 208 real slots passes the new clash / period / room rules when re-inserted, and for every real teacher the new read returns exactly the slots and rooms the old read did (199 slots). Draft → start tomorrow → undo → delete restores the plan slots, topics and cover statuses exactly. Repeat it before the real run if a day or more has passed: decrypt a fresh backup (`age -d -i <key>`), load it into sqlite with `PRAGMA foreign_keys=OFF`, apply the two files, run `REAL_DB=<file> npx vitest run worker/src/e2e/timetable-real.test.ts` (opt-in, never commit the data).
2. Back up (nightly export or `wrangler d1 export`) and note the D1 Time Travel bookmark.
3. `npx wrangler d1 migrations apply helix --remote` from `worker/` (applies both), immediately followed by the worker and app deploy: the previous app writes `period_definitions` without `version_id` and `schedule_entries` without a version, which the new triggers refuse.
4. `schedule_entries.room_id` is a leftover (the version row is the source of truth); drop it in a later migration once nothing reads it (SQLite cannot drop a column that has a foreign key, so it needs a rebuild: not urgent).

## Not built yet
* Direct writes to `period_definitions` of a started timetable are not refused by the database (the screen hides them; slot edits are guarded by the RPCs).
* Not tried in a browser against real data yet (the migrations are not applied anywhere).
