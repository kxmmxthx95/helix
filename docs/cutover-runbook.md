# Cutover runbook: Supabase → Cloudflare

Everything below has been rehearsed in pieces (parity tests against the live Postgres, end-to-end tests, a rolled-back dry run of the freeze). **Nothing here has been run for real.**
Do it on a weekend or school holiday, never in an exam week, with the person who decides rollback on hand. Plan 3 hours; the school is offline for about 1.

## 0. Before the day (days ahead; none of it affects users)

| # | What | How to know it is done |
|---|---|---|
| 0.1 | Upgrade to **Workers Paid** ($5/month) | dashboard shows Paid; then run `node scripts/auth-burst.mjs` against the deployed worker: 200 logins, no `Worker exceeded resource limits` |
| 0.2 | Create the production D1 database: `npx wrangler d1 create helix` (put its id in `worker/wrangler.jsonc`, binding `DB`) | `npx wrangler d1 list` |
| 0.3 | Secrets, one by one with `npx wrangler secret put NAME` (values you hold or must copy from Supabase / the providers): `AUTH_JWT_SECRET` (new, 32+ random bytes), `SIGNING_SECRET` (new), `SUPABASE_SERVICE_ROLE_KEY`, `POS_PIN_SECRET` (**the same value as in Supabase**; if lost every POS terminal needs "ตั้ง PIN" again), `LINE_CHANNEL_ACCESS_TOKEN`, `LINE_CHANNEL_SECRET`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `GROQ_API_KEY`, `GOOGLE_CALENDAR_API_KEY` (copy from Supabase Vault `google_calendar_api_key`), `GMAIL_USER`, `GMAIL_APP_PASSWORD` | `npx wrangler secret list` shows all 13 |
| 0.3b | Worker variables in `wrangler.jsonc` `vars`: `STORAGE_AUTHZ=d1`, `SUPABASE_BUCKETS=*`, `ALLOWED_ORIGINS=<the production origin>` | |
| 0.4 | Rehearsal on a throwaway D1 (`npx wrangler d1 create helix-rehearsal`): run steps 3 to 5 below against it, with the worker deployed under another name, and time each step. A person logs in as a student, a teacher and an admin and uses the main screens | the timings go in the table at the bottom |
| 0.5 | Announce the downtime window to staff and parents | |
| 0.6 | Decide where the site lives: the app is a static build; the Worker `helix` (`wrangler.jsonc` at the repo root, `npm run deploy:cf`) is ready. Moving the domain's DNS is a separate step (step 7) | |

## 1. Freeze (T-0; downtime starts)

1. Check nothing is mid-exam: `select count(*) from exam_attempts where status = 'in_progress'` must be 0.
2. `python3 scripts/pg-freeze.py dry-run` (shows the freeze and the unfreeze inside a rolled-back transaction), then
   `python3 scripts/pg-freeze.py freeze freeze-state.json`. From now on nothing can read or write schema `public` through the Data API, and the pg_cron jobs are paused. Keep `freeze-state.json`.
3. Pause LINE: remove the webhook URL in the LINE Developers console (it is set again in step 7).

## 2. Final copy

```
WITH_PASSWORDS=1 python3 scripts/pg-to-d1-data.py /safe/place/helix.sqlite     # needs the supabase CLI linked; prints the row-count / money / FK / integrity checks and how many hashes were copied
```
The file holds real personal data and password hashes: keep it off shared drives and out of git (`*.sqlite` is ignored). Stop if any check fails.

## 3. Load D1

```
cd worker
npx wrangler d1 execute helix --remote --file d1/schema.sql -y
python3 ../scripts/sqlite-to-d1-sql.py /safe/place/helix.sqlite /safe/place/d1-import
for f in /safe/place/d1-import/*.sql; do npx wrangler d1 execute helix --remote --file "$f" -y; done
for f in triggers.sql triggers-validate.sql triggers-set.sql triggers-after.sql; do npx wrangler d1 execute helix --remote --file d1/$f -y; done   # AFTER the data, or the audit triggers would log every imported row
python3 ../scripts/d1-verify.py /safe/place/helix.sqlite helix        # must exit 0: same row counts, 344 triggers and 4 views, same number of users with a hash
```

## 4. Deploy the worker and smoke test it (still frozen, nobody is looking)

```
npx wrangler deploy
```
Then with a real account whose password you know (an admin): `POST /auth/login`, then in the app built with the three switches (below) pointed at the worker: log in, open a student, a class, the exam bank, the POS screen, the card portal; upload and open one file; press "ส่งอีเมล" once on รายการพิมพ์; press the LINE-linking code flow once.
Check the cron triggers list in the dashboard and **enable them now** by uncommenting `triggers.crons` in `wrangler.jsonc` and deploying again (they were off on purpose: on a copy of production data they would grade, close and notify).

## 5. Build and publish the app

Build the client with:
```
VITE_API_URL=https://<worker>  VITE_STORAGE_URL=https://<worker>
VITE_DB_BACKEND=worker  VITE_AUTH_BACKEND=worker  VITE_GATEWAY_BUCKETS=*
VITE_SUPABASE_URL=… VITE_SUPABASE_ANON_KEY=…   # still needed: public files are read from Supabase Storage
npm run deploy:cf
```
(The previous Vercel deployment stays untouched: it is the rollback.)

## 6. LINE

Set the webhook URL in the LINE Developers console to `https://<worker>/line-webhook` and press Verify.

## 7. Open

Point the domain at the Cloudflare site (or announce the new address). Watch `npx wrangler tail` for 401/403/500 spikes during the first logins. First 30 minutes: a teacher, a student, the POS, a parent.

## 8. Rollback

* **Within the first hours** (little was written on D1): point the domain back at Vercel, `python3 scripts/pg-freeze.py unfreeze freeze-state.json`, restore the LINE webhook URL to the Supabase function. What users did on D1 meanwhile is lost unless exported: staff changes are in D1's `audit_logs` (who, what, old and new values); exam answers, attendance and POS sales are not. Export what you need first with `npx wrangler d1 export helix --remote --output=d1-after.sql`.
* **Later**: there is no automatic way back; fix forward. That is why Supabase stays frozen but intact for at least 30 days (phase 7), and the first working day after the cutover is spent with the school watching.
* Never unfreeze Supabase while the app still writes to D1: two databases would drift.

## 9. After

Keep Supabase frozen 30 days, then phase 7 (downgrade to Free, kept for `subject-documents`; re-enable `usage` only for what the worker needs: it uses the service-role key, which the freeze does not touch). Remove the Vercel project after the school has run a full week on Cloudflare.

## Known gaps the person running this should know

* Data import time on real D1 for ~97k rows has been measured once (the shadow loads); the rehearsal in 0.4 gives the real number.
* The first real LINE push, web push and Gmail send have only been tested against fakes.
* Passwords: students' hashes are bcrypt from GoTrue; the first login of each user costs ~50 ms of CPU (bcrypt) and stores a PBKDF2 hash. 200 students logging in at the same minute is what the burst test in 0.1 checks.
* A WAF rate-limit rule on `/auth/login` and `/fn/reset-password` is recommended before opening (Cloudflare dashboard, Security rules): 10 requests/minute per IP.

## Rehearsal timings

Measured 2026-11-30 on a throwaway D1 (`helix-rehearsal`, Singapore) from a laptop in Thailand, against the live Supabase (not frozen, so two tables drifted by 2 rows during the copy, which a frozen cutover will not see):

| Step | Time |
|---|---|
| export from Postgres (`pg-to-d1-data.py`, 127 tables, 96,764 rows, 599 bcrypt hashes, all checks passed apart from the live drift) | 5 min 30 s |
| schema | 8 s |
| chunk the SQL (9 files, 35 MB) | 1 s |
| data load | 67 s |
| triggers (344) | 19 s |
| d1-verify | 2 s after the fix below (all 129 tables, 344 triggers, 4 views, 599 hashes equal) |
| **Total, frozen part (export to verify)** | **about 7 min** |

What the rehearsal found (all fixed, in the repo):

* `pg-to-d1-data.py` counted the 4 views as tables and died reading them; and the Supabase CLI sometimes adds text after its JSON: now it reads the first JSON object and retries.
* `d1-verify.py` sent one compound SELECT of 129 terms: D1 allows fewer than 10 (now 5 per call).
* **D1 caps an expression tree at depth 100** (local SQLite 1000, so no test noticed). 8 exam-bank / practice policies were over it and `/q` answered 500 for them on D1 (`Expression tree is too large`). `pgsqlite.py` now flattens `(SELECT <expr>)` wrappers and `scripts/policy-depth.py` fails if any table's combined policy exceeds depth 80: run it after every `pg-policies-to-d1.py`.
* **The data load writes about 100k rows (more with indexes): the free plan allows 100,000 row writes per day** and then every write, logins included, fails with "exceeded D1's free tier daily row write limit" until 00:00 UTC. The rehearsal hit it. Upgrade to Workers Paid (step 0.1) **before** the load, never after.

After the fixes: a token for an admin, a teacher and a student each read all 123 tables and views through `/q` with no error and nothing over 1.5 s; password login from an imported bcrypt hash works (and rewrites it to PBKDF2).

### Second rehearsal (2026-11-30, Workers Paid, fresh D1, current code)

| Step | Time |
|---|---|
| export (129 tables, 105,213 rows) | 5 min 21 s |
| schema | 7 s |
| data load (10 files) | 3 min 42 s |
| triggers (344) | 24 s |
| d1-verify (all rows, triggers, views, 599 hashes equal) | 31 s |
| **Total, frozen part** | **about 10 min** (plan the freeze for 15) |

The load is slower than the first run's 67 s because that run stopped when the free plan's write limit hit; 3 min 42 s is the real figure.

* `node scripts/auth-burst.mjs 200` (set `API_URL`, `D1_NAME`, `WRANGLER_CONFIG` to aim at the rehearsal): 200 simultaneous logins all answered 200. First login of each user (bcrypt verify and rehash): 4.5 s total, p50 1.5 s, p95 4.5 s. After that (PBKDF2): 1.3 s total for all 200. Supabase Auth took about 15 s for the same crowd.
* Admin, teacher and student tokens each read all 123 tables and views through `/q` with no error and nothing over 1.5 s, on the flattened policies.

## Deploys from GitHub

`.github/workflows/deploy.yml` runs on every push to `main`: tests, then `wrangler deploy` of the API worker, then the app build and `wrangler deploy` of the `helix` worker. Needed once:

* secret `CLOUDFLARE_API_TOKEN`: dashboard → My Profile → API Tokens → Create Token → template "Edit Cloudflare Workers" (account resources: this account). `gh secret set CLOUDFLARE_API_TOKEN`.
* variables `CLOUDFLARE_ACCOUNT_ID`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_VAPID_PUBLIC_KEY`, `VITE_LINE_OA_URL` and secret `VITE_GOOGLE_MAPS_API_KEY` (all already set; the first two Supabase ones are only there because the build still imports supabase-js).

The Vercel project still builds on every push too; turn its Git integration off (Vercel → project → Settings → Git) when the rollback window is over.
