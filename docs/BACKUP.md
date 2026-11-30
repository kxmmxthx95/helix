# Backup (Cloudflare D1)

Two layers:

1. **D1 Time Travel**: point-in-time restore of the live database, 30 days, built in. `npx wrangler d1 time-travel info helix` then `... restore helix --timestamp=<ISO time>`. First choice for "someone deleted something an hour ago".
2. **Nightly export** (`.github/workflows/backup.yml`, 02:17 Bangkok, or Actions → backup → Run workflow): the whole database (schema, 344 triggers, data), `age`-encrypted, in the R2 bucket `helix-backup`. It survives the loss of the Cloudflare database or account access.

| What | Where in the R2 bucket | Kept |
| --- | --- | --- |
| `db-YYYY-MM-DD.sql.age` | `d1/daily/`, `d1/weekly/` (Sundays), `d1/monthly/` (1st) | 14 days / 8 weeks / 12 months |

If a night fails, the workflow opens a GitHub issue (and a LINE push if the token still works).

Not covered: files in the R2 bucket `helix-files` (uploads since the cutover; there is no copy of them), and Worker secrets (`npx wrangler secret list` shows names only: keep the values in a password manager).

## Setup (done)

GitHub secrets `CLOUDFLARE_BACKUP_TOKEN` (its own token, permission Account → D1 → Edit only; the deploy token cannot export), `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_ACCOUNT_ID`, `R2_BUCKET`, `AGE_PUBLIC_KEY`, `LINE_CHANNEL_ACCESS_TOKEN`, `LINE_USER_ID`; variable `CLOUDFLARE_ACCOUNT_ID`. The `age` private key is `~/helix-backup.key`: keep a copy in a password manager, offline; without it the backups cannot be opened.

## Restore into a new database

```sh
rclone copyto r2:BUCKET/d1/daily/db-YYYY-MM-DD.sql.age db.sql.age   # rclone configured with the R2 keys
age -d -i ~/helix-backup.key -o db.sql db.sql.age
npx wrangler d1 create helix-restore
npx wrangler d1 execute helix-restore --remote --file db.sql -y
```
Then check it (`scripts/d1-verify.py` compares against a sqlite file; or compare a few row counts) before pointing the worker at it (`database_id` in `worker/wrangler.jsonc`). Try a restore into a scratch database once, and again after big schema changes.
