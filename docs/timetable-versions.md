# Timetable versions

Why: the timetable used to be one weekly template per department, so changing it mid-term rewrote history (plan slots, attendance, covers). D1 is the source of truth since the 2026-11-30 cutover; Postgres is frozen, so schema changes are hand-written in `worker/d1/` (the generated files are no longer regenerated).

## Model
* `schedule_entries` row = a **slot** (assignment + day + period). It never changes identity, so `period_attendance_records` and `attendance_covers` keep pointing at it.
* `timetable_versions` (per department): `draft` (no date, in force nowhere) or `active` with `effective_from`. The version in force on a date is the latest active one that has started; the base version "ตารางเดิม" starts at `0001-01-01`. Views `timetable_version_spans` / `timetable_entry_spans` give each version's `[valid_from, valid_until)`; `src/lib/timetableVersion.ts` is the same rule for the browser.
* `timetable_version_entries (version_id, entry_id, room_id)`: the slots a version uses, with that version's room. `period_definitions.version_id`: each version has its own period grid.
* Clash, period-type, room and term-lock checks run inside one version (`worker/d1/triggers-timetable.sql`). Triggers and queries that ask "what is scheduled on date D" use the spans (plan slots, daily-leave sync, event replacement, cover duties, `copy_plan_to_group`).
* Edits go through RPCs (`worker/src/rpc/timetable.ts`): `place_timetable_slot`, `move_timetable_slot`, `remove_timetable_slot`, `set_timetable_slot_room`. A slot in no version is deleted unless attendance or a cover points at it.

## Applying `0001_timetable_versions.sql` to production
`schedule_entries` is not rebuilt: `period_attendance_records` references it `ON DELETE RESTRICT` and D1 cannot switch foreign keys off.
1. Rehearse on a copy of production (export → local D1/sqlite): row counts and hashes of `schedule_entries`, `period_attendance_records`, `attendance_covers`, `period_definitions` equal before and after; every `period_definitions` row has a version; one membership row per slot. (The same rehearsal passed on synthetic data on 2026-12-01; run it on real data before the real run.)
2. Back up (nightly export or `wrangler d1 export`) and note the D1 Time Travel bookmark.
3. `npx wrangler d1 migrations apply helix --remote` from `worker/`, immediately followed by the worker and app deploy: the previous app writes `period_definitions` without `version_id` and `schedule_entries` without a version, which the new triggers refuse.
4. `schedule_entries.room_id` is a leftover (the version row is the source of truth); drop it in a later migration once nothing reads it (SQLite cannot drop a column that has a foreign key, so it needs a rebuild: not urgent).

## Not built yet
* Draft → "start from D" activation (shift untaught plan slots to the new timetable, cancel pending covers, notify, undo until D) and the screens for it.
* A guard that stops editing an *active* version's past: today the editor changes the version in force, as before.
