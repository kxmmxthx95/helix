# Supabase → Cloudflare

Why: Supabase plan cost, and login CPU (bcrypt in GoTrue under a class-sized burst on the free nano compute).
Target cost ≈ **$5/mo** (Workers Paid; Pages, R2 ≤10 GB, D1/DO/Cron included).
Rule: every phase ships alone and can be rolled back, except the DB cutover (phase 6).

## Current state (checked 2026-12-13)

The cutover **happened on 2026-11-30**. Everything below this box is the migration's design and measurement log, dated and left as written; where it says "todo", "not wired" or "Supabase", this box wins.

* D1 `helix` is the source of truth; auth, RPCs, edge-function equivalents and cron run on the Worker. Postgres is frozen (`scripts/pg-freeze.py`). Whether the Supabase project has been downgraded or deleted (phase 7) is not recorded here.
* Storage: every bucket is on R2 (`VITE_R2_BUCKETS` in `.github/workflows/deploy.yml`); permissions come from D1 (`STORAGE_AUTHZ=d1`); `SUPABASE_BUCKETS` was dropped. Nothing is read from Supabase Storage any more.
* `subject-documents` no longer exists: the teaching-documents feature was removed (0bc116e), so the "never moves to R2" decision below is moot.
* Schema changes are hand-written D1 migrations in `worker/d1/migrations`, applied manually (`cd worker && npx wrangler d1 migrations apply helix --remote`); `deploy.yml` does not apply them.
* Workers Paid is bought, so the 10 ms CPU cap in the free-plan notes below no longer applies. Nightly backups: `docs/BACKUP.md`.

## Measured baseline (2026-11-28, Supabase free plan)

- Postgres 93 MB; 599 users (593 students). Biggest: `audit_logs` 20 MB / 27.7k rows (no retention yet).
- Storage ≈ 488 MB, of which `subject-documents` 442 MB (142 files). **Historical (feature removed since, see Current state): `subject-documents` was never to move to R2.**
  It stays on Supabase Storage, so the Supabase project is kept (downgrade to Free; 442 MB fits the 1 GB limit) — phase 7 is "shrink", not "delete".
  Open constraint for phase 5/6: its storage policies (`subject-documents` rows in `storage.objects`) use Supabase Auth JWTs and Postgres
  RLS helpers. Once login/DB leave Supabase, those two hooks (`useDocuments`, `useDocTasks`) need either a Supabase session kept alive for
  them or a Worker that checks access itself and reads the files with the service key. Decide at phase 5; nothing to do before.
- DB queries are cheap; the CPU spike is `signInWithPassword` (bcrypt) × concurrent students.

## Phases

| # | Work | Status |
|---|---|---|
| 0 | Inventory (below), wrangler config | done |
| 1 | Vercel → Cloudflare Workers static assets (`wrangler.jsonc`, `public/_headers`, `npm run deploy:cf`) | **deployed** at https://helix.adah.workers.dev; student login verified by hand there 2026-11-28 (single user; burst, POS offline and PWA update not tested). Vercel Git link removed 2026-12-09 (pushes no longer build or deploy there); https://hx-pmv.vercel.app still answers 200 until the project is deleted. Production URL: https://helix.adah.workers.dev (confirmed by the user 2026-12-09; no custom domain recorded) |
| 2 | Storage → R2. **Done:** every bucket is in `VITE_R2_BUCKETS` (deploy.yml). `exam-question-images` was the last to be backfilled: objects copied with `scripts/storage-to-r2.mjs` and the 68 questions' URLs rewritten by D1 migration 0025 (2026-12-12). The Supabase copies of `exam-question-images` were deleted 2026-12-13, so R2 is the only copy (rollback = copy back from R2) | done |
| 3 | ~~10 Edge Functions → Workers~~ **Folded into phase 4/5** (decided 2026-11-28): every function uses the service role, `auth.admin.*`, vault secrets or `pg_net` cron against Supabase, so porting them first means rewriting them again when auth/DB move; they save no money (invocations are inside the plan). `send-print-email` needs a new mail path anyway (nodemailer SMTP does not run on Workers) | merged |
| 4 | Shadow D1 + Worker API + `supabase`-shaped client; port RPC/trigger/policy per domain; parity tests on real data. **Done:** 4.1 schema (`scripts/pg-to-d1.py`), 4.2 data (`scripts/pg-to-d1-data.py`, verified), 4.3 read API (`POST /q`, `src/lib/db.ts`), **4.4a authorization generated for ALL tables:** `scripts/pg-policies-to-d1.py` turns the 260 live RLS policies (119 tables) into SQLite predicates by inlining the 51 SQL-language helper functions; `scripts/rls-diff.py` shows 3,670 / 3,670 identical evaluations vs Postgres (10 real users, every role present). The API no longer loads a per-request context (one D1 round trip fewer). **4.4b writes done (`POST /w`, `worker/src/api/write.ts`):** insert/update/delete/upsert with the generated policies applied to the complete new row, atomic batches, Postgres error codes; the two generic triggers are ported (`scripts/pg-triggers-to-d1.py`: `log_audit` as SQLite triggers on 59 tables, `touch_updated_at` in the API for 57). A table is writable only if listed in `worker/d1/writes.json` (empty): its other triggers must be ported first. **Embedded selects done:** `alias:rel!fk!inner(cols, nested(…))`, `rel(count)` and filters on embedded columns (`src/lib/db.ts` parses the select string, `worker/src/api/embed.ts` builds correlated JSON subqueries that apply the embedded table's own policy); `worker/src/e2e/embed-diff.test.ts` runs every embed in `src/` against PostgREST: 50 / 50 identical on live data (generated columns such as `days` are readable, never written). **Next:** the 104 remaining trigger functions (`worker/d1/triggers.json` "manual", 88 are < 300 characters), the 70 client RPCs (~1,640 lines of plpgsql in total), cron + edge functions, then switch the client (611 `.from()` sites) | done |
| 5 | Auth on the Worker. **Done, live since the 2026-11-30 cutover (text from before it:)** `worker/src/auth/` (`POST /auth/login|refresh|logout`, PBKDF2 hashes, lazy bcrypt import, HS256 access tokens with `sub`/`sid`, rotating refresh tokens with reuse detection, `sessions` table), login returns the post-login data (profile, roles, student, contact count) in the same response. 11 tests. 200-login burst: see below. **Needs Workers Paid** (free plan: 10 ms CPU → `Worker exceeded resource limits` on ~15% of requests). Remaining: client switch (`AuthProvider`), real hash import at cutover, port the 10 edge functions that call `auth.admin.*`, WAF rate-limit rule on `/auth/login` | done |
| 6 | **DB cutover** outside exam weeks: freeze writes → final sync → flip flag. Rollback = flip back + replay writes made since | **done 2026-11-30** (`docs/cutover-runbook.md`) |
| 7 | Supabase read-only 30 days → downgrade to Free or delete (`subject-documents` is gone, nothing needs the project but the frozen data) | not recorded here: check with the owner |

## Login burst measurement (2026-11-28, Supabase free plan, `scripts/login-burst.mjs`, throwaway user, deleted after)

| | result |
|---|---|
| round trip, no hashing (`/auth/v1/health`) | p50 115 ms |
| one login, sequential | p50 166 ms → ≈ 50 ms of server work (bcrypt) |
| 20 logins at once | min 244 / p50 1540 / max 1637 ms, all 200 |

The server finishes ~1 login per 73 ms regardless of how many arrive: **~13 logins/s**, a single-core queue. A class of 200 therefore takes **~15 s to drain** (the last student
waits ~15 s; 504s once the proxy times out). A random start delay only moves the queue: it would need a window ≥ 15 s to help, and costs every lone login. The 0–2 s
stagger added in 6658d98 was therefore **removed**; the existing retry-with-jitter stays. The fix is capacity: auth hashing that scales out (phase 5: PBKDF2 in Workers runs
in parallel isolates, ~50 ms each, no shared queue) or a bigger Supabase compute in the meantime. Still unchecked: the per-IP sign-in rate limit (Dashboard → Authentication →
Rate Limits; default 30 / 5 min / IP) — a whole school behind one NAT address may hit it before CPU. The 26-call test did not trigger it.

## Phase 1 deploy

Pages now delegates to Workers, so the SPA is a Worker with static assets (`not_found_handling: single-page-application`, headers from `dist/_headers`).

```sh
npm run deploy:cf   # build + wrangler deploy; ~12 min the first time (148 MB, 416 files), later runs upload only changed files
```

Before pointing the real domain at it: add the origin to Supabase → Auth → URL Configuration and to `ALLOWED_ORIGINS` in `worker/wrangler.jsonc`;
smoke-test login, a POS sale (offline outbox) and the PWA update prompt on the workers.dev URL.

## Phase 4.1 findings (schema → D1)

Mechanical, no blockers: types (uuid/enum/jsonb/arrays/timestamptz → TEXT, boolean → 0/1, enums → CHECK), `now()`/`gen_random_uuid()` defaults, 2 generated
columns, 37 partial/unique indexes, 124 CHECKs, 250 FKs. Regenerate with `python3 scripts/pg-to-d1.py` (read-only against Postgres).
**Decided 2026-11-28: money = INTEGER satang (baht × 100)** — 11 columns (`card_settings.pin_threshold`, `card_slip_requests.amount/approved_amount`, `card_transactions.amount`,
`student_wallets.daily_limit`, `tuition_*.amount`, `salary_grades.min/max_salary`, `student_guardian_financials.monthly_income`); CHECK constants are scaled too. The API converts at the edge
(`worker/d1/columns.json` marks them `money`). Scores/points/credits stay REAL; the API rounds to 2 dp on write. Still to port/decide: 4 `default auth.uid()` + `pos_products.code` sequence → set in the API; FTS index `students_search_idx`
→ `LIKE` or FTS5; view `resolved_grade_status` needs `computed_grade_status()` ported; `pos_products.code` regex check weakened to GLOB.

## Phase 2 rollout (done 2026-12-12; kept as the per-bucket procedure) (one bucket at a time; flag off = no behaviour change)

(As built 2026-11-28; since the cutover permissions come from D1, `STORAGE_AUTHZ=d1`, and the JWT is the Worker's own.) How it works: the browser calls the files-worker with its Supabase JWT; the worker asks `r2_authz(bucket, path, op)` on Supabase
(caller's JWT, so RLS applies; branches are the old storage policies, verified against them for 11 users × all 460 objects, read + write)
and then reads/writes R2. Private files are opened through `/sign` → HMAC link (like Supabase signed URLs). Public buckets are served unauthenticated.

1–3. Done 2026-11-28: R2 bucket `helix-files`, `0237_r2_authz.sql` pushed, secrets set, worker deployed.
   New app origin → add to `ALLOWED_ORIGINS` in `worker/wrangler.jsonc`, then `cd worker && npx wrangler deploy`.
4. Copy a bucket: `SUPABASE_URL=… SUPABASE_SERVICE_ROLE_KEY=… node scripts/storage-to-r2.mjs avatars`
5. Set `VITE_STORAGE_URL=<worker url>` and add the bucket to `VITE_R2_BUCKETS`, deploy the app. Smoke test upload / view / (private) signed open.
6. After old tabs have drained (PWA update prompt), run step 4 again for that bucket to pick up files uploaded to Supabase in the gap.
7. Rollback = remove the bucket from `VITE_R2_BUCKETS` (files uploaded to R2 meanwhile need copying back).

Suggested order: `banners`, `school-assets`, `exam-question-images`, `avatars`, `pos-products` (public) → then the private ones
(`leave-attachments`, `tuition-invoices`, `card-slips`, `assignment-*`, `employee-documents`). Not done: HTTP Range for large PDFs.

## Inventory

**Client usage:** 61 files import `lib/supabase`; `.from()` 611, `.rpc()` 74 (71 distinct), `.auth.*` 12, storage 45, realtime 1
(`useCardTopup` → `card_transactions`), `functions.invoke` 8. Query shapes: 49 embedded joins, 7 `.or`, 80 `.in`, 122 `.order`, 18 `.upsert`.

**DB:** 236 migrations, ~17.9k lines; 384 RLS policies (+83 on `storage.objects`), 418 functions (327 `security definer`), 238 triggers.
RLS is built from ~15 reused predicates — port these, then a per-table map:
`is_org_wide` (235 uses), `can_manage` (148), `can_write_exam_session` (54), `can_pos` (31), `can_manage_hr` (28), `can_manage_users`,
`can_manage_academic`, `can_write_teaching_assignment`, `can_write_exam_subject`, `can_read_exam_session`, `can_write_bank_row`,
`can_manage_hr_of`, `can_write_practice_subject`, `my_student_id`, … (full list: `grep -ohE "\b(is_org_wide|can_[a-z_]+|my_[a-z_]+)\(" supabase/migrations/*.sql | sort | uniq -c | sort -rn`).

**RPCs called from the client (71):**
- exam: `add_exam_session_room add_exam_special_seat approve_exam_takeover claim_exam_attempt decide_exam_topic_set exam_attempt_paper exam_review_key exam_room_conflict_seats exam_seating_status grant_exam_retake revoke_exam_topic_set_approval save_exam_answers save_exam_scan set_exam_attempt_manual_score set_exam_session_seats set_exam_special_seat submit_exam_attempt submit_exam_topic_set submit_no_exam_set unlock_exam_code verify_exam_code`
- practice: `practice_check save_practice_answer submit_practice_attempt`
- card / POS (money — port last, with Durable Object or single conditional statements): `card_* (26)`, `pos_* (9)`
- attendance / HR: `attendance_duties clear_staff_attendance_override my_attendance_covers set_staff_attendance_override staff_attendance_status handover_teaching_assignments`
- docs / plans / misc: `review_doc_file review_doc_task_file set_plan_link save_push_subscription set_line_notifications_enabled keep_other_sessions my_card_students`

**Edge Functions (10):** `delete-user generate-exam-question invite-user line-notify line-webhook pos-pin reset-password send-print-email sync-holidays update-user-phone`.
Secrets: `GMAIL_USER GMAIL_APP_PASSWORD GROQ_API_KEY LINE_CHANNEL_ACCESS_TOKEN LINE_CHANNEL_SECRET POS_PIN_SECRET VAPID_*`.
They use `auth.admin.{createUser,deleteUser,getUserById,updateUserById}` — these move with auth (phase 5). Deps: `web-push`, `nodemailer` (needs `nodejs_compat`, or swap for an HTTP mail API).

**Cron (pg_cron):** `exam-auto-submit` (every minute), `auto-clock-out` (*/5), `employee-end-dates` (17:05 UTC), `purge-cron-history`; plus the `net.http_post` jobs that call `line-notify`.

**Buckets in use (2026-12-13, all on R2; list = `BUCKETS` in `worker/src/lib.ts`):** `assignment-attachments assignment-submissions avatars banners card-slips employee-documents exam-question-images leave-attachments pos-products school-assets subject-covers teaching-doc-images tuition-invoices`.

## D1 constraints to design around

- No interactive transactions (only `db.batch`). The ~55 `FOR UPDATE` paths (POS wallet, exam submit, seat fill) become one conditional SQL statement, or run inside a Durable Object.
- ~100 bound parameters per query → chunk long `.in()` lists.
- Types: 27 enums, jsonb (265 mentions), arrays (62) → TEXT/JSON; `timestamptz` → ISO text.
- Free Workers CPU is 10 ms/request: password hashing needs Workers Paid (bought; no longer a constraint).

## Shadow D1 and first speed test (2026-11-28)

`helix-shadow` (D1, APAC, primary SIN; id in `worker/wrangler.jsonc`) holds a full copy of the live data (**real student personal data**; 128 tables, 97,293 rows, every table count verified).
Loaded with `python3 scripts/sqlite-to-d1-sql.py <sqlite> <dir>` + `wrangler d1 execute --remote --file` (no password hashes). It is a snapshot, not synced. `POST /q` on the files worker serves it
(same visibility rules as Supabase RLS for the 4 ported tables). Remove everything with `npx wrangler d1 delete helix-shadow` and unbind `DB`.

`scripts/api-bench.mjs` (throwaway user, shadow rows removed afterwards), sequential, 20 runs, from this machine (Bangkok edge; Supabase RTT ≈ 115 ms). PostgREST was called with the service role (RLS bypassed = best case for Supabase):

| case | worker + D1 p50 / p95 | PostgREST p50 / p95 |
|---|---|---|
| login bootstrap (4 queries in a row) | 571 / 816 ms | 432 / 567 ms |
| list 593 students | 182 / 406 ms | 188 / 311 ms |
| list 604 profile_roles | 147 / 249 ms | 131 / 280 ms |

Reading: single reads are on par; multi-query sequences lose because each request makes **two sequential D1 round trips of ~33 ms** (`ctx` = who is asking, then the query; Server-Timing `ctx;dur=34, query;dur=33`).
Smart Placement was enabled and made no visible difference yet (it needs a warm-up period; re-measure later). Cheap next steps: cache `ctx` per isolate (~15 s; a revoked role keeps access that long),
fold ctx into the query batch, D1 read replicas. D1 is not faster than Supabase for plain reads; the case for phase 5 is login CPU (parallel hashing), not query latency.

## Phase 5 measurement: 200 students log in at once (2026-11-28)

`scripts/auth-burst.mjs`: 200 synthetic users in the shadow D1 (bcrypt cost 10 = what GoTrue stores), all logging in simultaneously from this machine, twice.

| | Supabase Auth (measured earlier) | Worker + D1, free plan |
|---|---|---|
| 200 simultaneous first logins | ≈ 15 s to drain the queue (13 logins/s) | 1.4–2.7 s total, p50 0.7–1.5 s, **but 8–15% got 503 `Worker exceeded resource limits`** |
| steady state (PBKDF2) | same bcrypt every time | 0.7–1.4 s total, p50 0.6–0.8 s, 0–15% 503 |

Workers run each request in whichever isolate is free, so CPU work spreads out instead of queueing behind one core. The 503s are the free plan's 10 ms CPU cap (bcrypt ≈ 50 ms, PBKDF2 ≈ 8 ms + overhead);
the paid plan's 30 s cap removes that class of failure (not re-measured: the account is on free). So phase 5 is the real fix for login, and it costs the $5/mo Workers Paid plan.
Safety notes: the shadow D1 `users` rows carry **no password hashes** (real users cannot log in through the Worker); the burst used synthetic users and removed them. `AUTH_JWT_SECRET` is a Worker secret unrelated to Supabase's.

## Authorization is generated, not ported by hand (2026-11-28)

All 51 helper functions the policies call are plain SQL (no plpgsql), so `scripts/pg-policies-to-d1.py` can inline them as scalar subqueries. Two name-capture traps it handles (found by the diff, not by reading):
a helper body that reuses an alias of the calling policy (`ea.id = ea.id` became always-true), and a helper that reads the same table as the policy. Every table/alias inside an inlined body gets a unique name; the queried table is `__row`.
`JOIN LATERAL` (latest enrollment per student) becomes a `ROW_NUMBER()` derived table. Re-run both scripts after any policy change in Postgres; `rls-diff.py` must print `different: 0`.
Limits of the evidence: only roles that exist in the data are covered (super_admin, dept_head, dept_director, teacher, student, cashier; **no guardian/parent rows exist**, so parent paths are untested), and policies are compared on existing rows, not on hypothetical INSERTs.
Eight tables have no policy (`card_settings`, `clock_in_reminders`, `cover_digest_runs`, `line_notifications`, `password_reset_attempts`, `pos_terminal_pin_attempts`, `staff_attendance_overrides`, `student_pins`): Postgres denies them to clients, the API answers 403, they are reached only through RPCs/functions.

## Security hardening log

Row-level-security review done while porting policies (details of what each change covered are in the migration files):
`0239` students/contacts, `0240` students' own attendance/leave/behavior/cohort/score rows, `0241` + `0242` profile directory view and own-row `profiles` for students.
Method: measure what a real account of each role can read (rolled-back `DO` block with `set role authenticated` + JWT claims), change the policy, re-measure, apply, re-measure on the live database.
Open findings are tracked privately by the maintainer: this repository is public, so unfixed issues are not written down here.

### D1 shadow reloaded with the 4.4 schema (2026-11-29)
`helix-shadow` dropped and rebuilt: `worker/d1/schema.sql`, 97,302 data rows, then `triggers.sql`, `triggers-validate.sql`, `triggers-set.sql`, `triggers-after.sql` in that order
(310 triggers; all four files load on real D1, `triggers-after.sql` needs `_seq` which it creates). Smoke: a no-op UPDATE on 5 rows of each of 75 writable tables, as a super_admin, runs
without error on D1 (file ended with a forced error to roll everything back). Not deployed to the Worker; the app does not call `/w` yet.

### Write-policy parity (2026-11-29)
`scripts/write-parity-pg.py` + `worker/src/api/write-parity.test.ts`: per-row UPDATE/DELETE as 5 real roles (3 students, 1 teacher, 1 dept_head) under real Postgres RLS vs the API on a copy of the data, all rolled back.
367 comparisons equal. Closed as a result: `study_map_library` (no table grants in Postgres), `exam_attempt_answers`, `exam_question_choices`, `exam_questions` (policy too slow to compare; students write
these through RPCs during exams, so they reopen with the exam RPC port). Not covered: INSERT, second teacher, staff, director, guardians.

### 4.4c exam RPCs, first slice (2026-11-29)
`POST /rpc/<name>` (worker/src/rpc): exam_attempt_paper, verify_exam_code, unlock_exam_code, claim_exam_attempt, approve_exam_takeover, save_exam_answers, submit_exam_attempt (+ grading and gradebook sync).
Grading checked against Postgres `grade_exam_attempt` on 300 real submitted attempts (correctness, points, total all equal). Everything else is covered by unit tests only.
Known gap before cutover: submit writes `student_item_scores`, whose LINE-notification trigger (`enqueue_grade_notification`) is not ported yet.
Second slice: set_exam_attempt_manual_score, save_exam_scan, grant_exam_retake, exam_review_key (unit-tested only; their grading arithmetic reuses the statements verified above). Numeric error texts print the maximum with 2 decimals like Postgres `numeric(6,2)` sums.
Seating slice: exam_seating_status, exam_room_conflict_seats, add_exam_session_room, add_exam_special_seat, set_exam_special_seat, set_exam_session_seats. The two read-only ones are checked against Postgres on real data as 4 real users (164 calls: results and permission errors equal); the writers by unit tests only.
Approval slice: submit_exam_topic_set, submit_no_exam_set, decide_exam_topic_set, revoke_exam_topic_set_approval, keep_other_sessions; plus the triggers they depend on (notify_exam_topic_set_status, exam_topic_set_scope_changed) in triggers-after.sql. Unit-tested only (not compared with Postgres). All 22 exam RPCs are now ported.
Misc slice: staff attendance (status/override/clear), line-notification switch, push subscription, doc review (2), practice exam (check/answer/submit), attendance duties, my covers. The three read-only list RPCs (staff_attendance_status, attendance_duties, my_attendance_covers) match Postgres on real data as 5 real users (24 calls); `columns.test.ts` statically checks that RPC SQL writes only existing columns. Not yet ported from the non-money group: handover_teaching_assignments, set_plan_link (needs copy_plan_to_group).

### POS RPCs (money) (2026-11-29)
pos_sale, pos_sale_items, pos_topup_cash, pos_void, pos_lookup, pos_student_by_code, pos_student_topups, pos_student_recent, pos_my_today (worker/src/rpc/pos.ts) + the notify_card_topup trigger.
Money rules: baht in/out of the API, INTEGER satang in D1; the balance, daily-limit and client_tx_id checks are inside the INSERT/UPDATE that moves the money (a concurrent test of 3 x 40 on a balance of 100 yields exactly 2 sales).
Checked against Postgres on real data: a 16-step cashier sequence (lookup, sale, top-up, replayed top-up, bad amounts, over-balance, lists, void, void again) for 29 real students (card holders), each rolled back in Postgres:
every result, amount, balance and error message equal (`scripts/pos-parity-pg.py` + `src/rpc/pos-parity.test.ts`). Not covered by that comparison: PIN flow (no student has a PIN in the data), daily limits (none set), product baskets, other cashier accounts.
Still to port for cards: the other 26 card_* RPCs (parent/admin side), then `enqueue_*` notification triggers.

### Card RPCs (parent portal, issuing, finance, reports) (2026-11-29)
All 24 client-called card RPCs ported (worker/src/rpc/card.ts). Read-only ones (portal summary, PIN status, my QR / RFID status, history from the audit trail, live cards, settings, reports, sales and top-up lists with search,
my students) match Postgres on real data: 78 calls as the admin, a dept head and 4 real students, including permission errors. Writers (limit, freeze, PIN, issue / bind / revoke / lock, slip approve / reject,
void top-up, settings) are unit-tested only; money-moving statements guard themselves like pos.ts.
Open for the cutover: parents INSERT into `card_slip_requests` directly from the client (table closed to writes: needs its triggers and a policy check before opening); `card_refund_withdraw` is not called by the client and is not ported.
RPC modules import `NOW/fail/Raw` from `rpc/common.ts` (importing them from index.ts made constants built at module load see `undefined`).

### Plan link, handover, slot mirror triggers (2026-11-29)
set_plan_link (+ copy_plan_to_group), handover_teaching_assignments (worker/src/rpc/plan.ts) and the teaching-plan slot triggers (topic validity, mirror to linked classes, mirror clear: triggers-after.sql).
Postgres swallows errors per mate / per topic inside these triggers; SQLite cannot, so the mirror statements repeat the validity conditions in their WHERE clauses and skip what would have failed.
Checked against Postgres on the 8 real linked groups (6 scenarios each: as is, unlink + empty + relink from either end, delete a topic, delete a slot): resulting slots and copied/skipped counts equal.
The real groups' classes never share periods, so the positive copy path (copied > 0) is covered only by unit tests.

### 14 more tables opened for writes (106 total)

attendance_covers, duty_assignments, duty_transfer_requests, exam_sessions, exam_topic_set_topics, exam_topic_sets, leave_requests, score_items, student_item_scores, student_leave_requests, student_pass_fail_scores, student_premises_exit_requests, teaching_plan_slot_topics, teaching_plan_slots.
Checked against Postgres on real rows: trigger fuzz 13,384 attempts (only the known explicit-NULL `approval_status` insert on exam_topic_sets differs) and UPDATE/DELETE policy parity for 5 actors (1,358 rows, 55 tests equal). Tables with no real rows (duty_*, student_pass_fail_scores, exam_topic_set_topics) are covered by unit tests only.
`scripts/trigger-fuzz.py` now picks tables from the validate, set and after trigger files (it used to read only validate).

### RLS translator fix: now() and intervals; card_slip_requests opened (107 tables)

`pgsqlite.py` rendered `now()` as UTC-timestamp-text that sqlglot re-read as `CURRENT_TIMESTAMP AT TIME ZONE 'UTC'`, which the Bangkok rule then shifted by +7 hours, and `now() + '00:05:00'::interval` became string arithmetic. Both now build `strftime('%Y-%m-%dT%H:%M:%fZ','now'[, '+300 seconds'])` by hand (stored timestamps are UTC ISO text). Affected: exam attempt/answer window policies, the card slip insert policy, and the holder-seen helper. `policies.json` and `helpers.json` regenerated; `write.test.ts` covers the slip insert window. Genuine Bangkok-date uses (`AT TIME ZONE`) keep +7 hours.
`card_slip_requests` (parents insert directly; only audit/touch triggers) is open for writes.

### profile_directory view

Hand-ported (`scripts/pg-to-d1.py` emits the D1 view, which masks email/phone for rows whose owner is only a student; `scripts/pg-policies-to-d1.py` emits its select policy from the Postgres view's WHERE). Checked against Postgres as five real roles (student, teacher, dept_head, dept_director, super_admin): same row count and same hash over id, email, phone, first_name (13 / 185 / 185 / 185 / 599 rows).

### Client switch and resolved_grade_status

* `src/lib/db.ts` now has insert / update / upsert / delete (`/w`) and `rpc` (`/rpc/<name>`) next to select, with the supabase-js chaining (`.select().single()`, filters on writes). `src/lib/supabase.ts` returns a proxy when `VITE_DB_BACKEND=worker`: `from()` / `rpc()` go to the worker for what `src/lib/workerApi.json` lists (generated and kept in sync by `worker/src/api/client-api.test.ts`, `UPDATE_WORKER_API=1` rewrites it), everything else and auth / storage / functions / realtime stay on Supabase. Call sites do not change. The worker's database is a snapshot until cutover: for testing only.
* `python3 scripts/client-coverage.py` lists table operations and rpc calls in `src/` the worker cannot serve yet (all 74 rpc call sites are covered).
* Translator fix: `x::numeric / y` lost the cast, so SQLite did integer division. Casts to numeric/float now multiply by 1.0 (affected `computed_grade_status`: attendance rate 0.75 compared as 0).
* `resolved_grade_status` hand-ported (view with `computed_grade_status` written out, select policy = the caller must see the assignment, the student and the enrollment, as the underlying RLS does in Postgres). Same rows and hash as Postgres for student, teachers, dept_head, dept_director, super_admin.

### Money tables and exam views opened (113 write tables)

* Opened: salary_grades, tuition_invoices, tuition_payments, tuition_term_amounts, student_guardian_financials, study_map_library. Money columns go in/out as baht (rounded to satang). Checked against Postgres: trigger fuzz (tuition_invoices 1,024 attempts, 0 differences; the other tables have no rows) and UPDATE/DELETE policy parity for student, teacher, dept_head, super_admin (128 comparisons equal). There is no `staff` or `director` account in production to test with. tuition_payments and student_guardian_financials have 0 rows: unit tests only.
* `writes.json` now also carries Postgres grants the policies do not express: `updateColumns` (study_map_library: only `name`) and `denied` (operations without a table GRANT answer 403 like Postgres instead of "0 rows").
* `exam_questions_for_attempt` / `exam_question_choices_for_attempt`: the D1 views keep all columns, the API manifest exposes only the answer-free ones, and the select policy is the base table's. Same rows as the base tables for a student with exams (40 / 160), teachers (2,586 / 10,769) and super_admin (2,757 / 11,445).
* Still missing for the client: writes to exam_questions / exam_question_choices (question bank; the Postgres policy is too slow to compare in bulk).

### Exam bank writes opened (115 write tables)

`exam_questions` and `exam_question_choices` can now be written through the API. The earlier attempts timed out because the comparison scanned the table once per actor with the row-level policy; `write-parity-pg.py` has a `DIRECT=1` mode that takes 30 random keys (plus 25 in the actor's own subjects) as the owner and touches each row through its primary key. 680 comparisons (student, teacher, dept_head, super_admin; updates and deletes, allowed, hidden and foreign-key-blocked rows) equal. Every call site in `src/` is now served by the worker (`scripts/client-coverage.py`: 0 missing).

### Cron jobs and the notification sender (worker/src/cron)

Cron Triggers replace pg_cron: `* * * * *` exam auto-submit, `*/5 * * * *` auto clock-out + the line-notify drain (enqueue due assignments, attendance digests, cover digests, clock-in reminders, then send), `5 17 * * *` employee end dates (all UTC, as in Postgres). `scheduled()` in `src/index.ts` dispatches by the cron string; the triggers are commented out in `wrangler.jsonc` on purpose (the shadow D1 is a copy of production data: they would grade, close and notify on it). `holiday-sync-yearly` (an edge function) and `purge-cron-history` (pg_cron's own table) are not ported yet / not needed.
* Sender: LINE push + Web Push, one row = one claim (`UPDATE … RETURNING`), same error texts as the edge function. Web Push is WebCrypto (RFC 8291 aes128gcm + VAPID): checked by an independent node:crypto decryptor and by `http_ece` (the library behind `web-push`). Secrets to set: `LINE_CHANNEL_ACCESS_TOKEN`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`.
* Verified against Postgres on real rows with `scripts/cron-parity-pg.py` (the functions copied into pg_temp with `now()` as a parameter, replayed at chosen instants, rolled back): 52 cases equal (cover digests morning/evening on 8 leave days, clock-in reminders, due assignments, student and staff attendance digests per department and school-wide). Auto clock-out: 172 real auto-closed records reproduced exactly.
* Not covered by real data: the sender itself (LINE / push endpoints; unit-tested with fakes).

### User-administration functions (worker/src/fn)

`POST /fn/<name>` serves `invite-user`, `delete-user`, `update-user-phone` and `reset-password` (`FUNCTION_NAMES`; the client proxy sends `supabase.functions.invoke` for these names to the worker and gives errors the supabase-js shape: `error.context` is the Response, body `{ error }`). The account is a row of `users` (login) beside `profiles`; each invited person is ONE batch, so a failure no longer leaves an account without a profile. Deleting removes the `users` row and the profile cascades; a blocked delete explains what still points at the person. Self-service reset keeps the 5-tries-per-15-minutes rule, the strict-exam block (logged as `reset_blocked`) and the generic "ข้อมูลไม่ถูกต้อง" answer. Photos still go to the Supabase `avatars` bucket (service-role key as secret `SUPABASE_SERVICE_ROLE_KEY`, best effort as before). Unit-tested only: nothing to replay against Postgres here (these functions create and delete accounts). Remaining functions: `pos-pin`, `send-print-email`, `sync-holidays`, `generate-exam-question`, `line-webhook`.

### More functions: pos-pin, sync-holidays, generate-exam-question, line-webhook

* `pos-pin` (terminal PIN login; same actions and replies; wrong-try lock of 5 / 15 minutes; the session is a normal worker session). **The terminal accounts' passwords are HMAC(`POS_PIN_SECRET`, terminal:pin)**: after the account import the worker verifies the imported hash only if `POS_PIN_SECRET` is the same value as in Supabase (secrets cannot be read back from Supabase: if it is lost, every terminal needs "ตั้ง PIN" again).
* `sync-holidays` (button + yearly cron `0 3 2 1 *`; secret `GOOGLE_CALENDAR_API_KEY`, which today sits in Supabase Vault and has to be copied by hand).
* `generate-exam-question` (Groq; secret `GROQ_API_KEY`, same prompt and checks as before).
* `POST /line-webhook` (signature `LINE_CHANNEL_SECRET`; **the webhook URL must be changed in the LINE Developers console at cutover**); linking a code is one guarded update, so two messages cannot both claim it.
* `send-print-email`: Gmail SMTP from the worker (`src/fn/smtp.ts`: implicit TLS on 465 through `cloudflare:sockets`, AUTH PLAIN, MIME with attachment; secrets `GMAIL_USER`, `GMAIL_APP_PASSWORD`). Permission is the caller's own read of the print request (the select policies apply), files come from the Supabase `subject-documents` bucket; a file over 18 MB is not downloaded at all but sent as a 7-day link (size from `content-length`), over 30 MB is refused; every attempt is logged in `doc_print_emails`. Tested against a scripted SMTP server, and the produced message parses correctly with `mailparser` (subject, Thai sender name, recipients, a lone `.` line, the attachment's bytes and its Thai file name). **Not yet exercised against Gmail itself**: that needs the real app password, so the first real send has to be tried once by a person (button on รายการพิมพ์).

### Client login on the worker (phase 5, client side)

`VITE_AUTH_BACKEND=worker` (with `VITE_DB_BACKEND=worker` and `VITE_API_URL`; the build refuses the combination without them) replaces `supabase.auth` with `src/lib/workerAuth.ts`: `getSession`, `onAuthStateChange`, `signInWithPassword`, `signOut({ scope })`, `updateUser({ password })` and `setSession` (the POS PIN login) on `/auth/login` (now also takes an exact `email`), `/auth/refresh`, `/auth/logout` and the new `/auth/password` (errors `same_password` / `weak_password` like GoTrue). The session is in localStorage, refreshed two minutes before expiry one tab at a time (Web Locks, re-reading what another tab stored first), tabs follow each other through `storage` events, a revoked refresh token signs out and a server error or being offline does not. The 14 `supabase.auth` call sites in the app do not change. Covered by unit tests (`src/lib/workerAuth.test.ts`) and an end-to-end test of client + worker + generated schema (`worker/src/e2e/auth.test.ts`: sign in, own reads/writes with the token, refresh, change password, sign out of other sessions). Storage calls (`supabase.storage`) still carry no worker token: they need the storage gateway (next).

### Storage gateway (Supabase Auth no longer needed for files)

* The files worker (`/o/<bucket>/…`, `/sign`, `/remove`) now has two switches: `STORAGE_AUTHZ=d1` decides permissions in the worker from D1 (default: Supabase `r2_authz` with the caller's JWT, as before), and `SUPABASE_BUCKETS` (`*` or a list) keeps a bucket's bytes in Supabase Storage, reached with the service-role key (`src/storage/store.ts`; every other bucket is R2). `subject-documents` and `subject-covers` are now known buckets (limits and types as in `storage.buckets`).
* `src/storage/authz.ts` is `r2_authz` (11 buckets) plus the `storage.objects` policies of the two other buckets, reading every table through that table's own select policy, as the Postgres functions did under the caller's RLS. **3,075 checks (9 real users, 13 buckets, real object names and ids, read/write/delete) equal Postgres**; the first run found one real difference (a student could "read" a leave attachment in D1 only because the lookup in `student_leave_requests` skipped its select policy), now fixed (`scripts/storage-parity-pg.py` with `SHARD=i/n`, `STORAGE_PARITY=… SHADOW_DB=… vitest run src/storage/storage-parity.test.ts`).
* Client: `VITE_GATEWAY_BUCKETS="*"` (or a list) sends uploads, deletes and signed links of those buckets to the worker, public files are still read straight from Supabase; `storage.uploadWithProgress` replaces the hand-made XHR; the four hooks that called `supabase.storage` directly now use `storage.from`.
* End to end test with a fake Supabase Storage (`src/storage/gateway.test.ts`): own/others' avatars, replace rules, type limits, signed private download, delete, 401 before storage is touched.
* Not tested against the real Supabase Storage REST API (only a fake of it): first real upload and download after deploy must be tried by hand.
