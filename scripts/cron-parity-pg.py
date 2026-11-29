#!/usr/bin/env python3
"""The enqueue_* cron functions under real Postgres on real rows, at chosen instants, rolled back: which notifications each queues.

    python3 scripts/cron-parity-pg.py out.json      # then: CRON_PARITY=out.json SHADOW_DB=<sqlite> npx vitest run src/cron/cron-parity.test.ts

The functions are copied into pg_temp with `now()` replaced by a parameter, so any instant can be replayed. Each case = SQL that runs on both sides
(settings / reset of the "already sent" marks), the function, an instant. Read-only for the live database (every case is rolled back).
"""
import json, re, subprocess, sys
from pathlib import Path

FNS = ["enqueue_due_assignment_notifications", "enqueue_clock_in_reminders", "enqueue_attendance_digests", "enqueue_cover_digests"]


def q(sql=None, file=None):
    p = subprocess.run(["supabase", "db", "query", "--linked"] + (["-f", file] if file else [sql]), capture_output=True, text=True, stdin=subprocess.DEVNULL)
    return p.stdout + p.stderr


def rows(sql):
    t = q(sql)
    return json.loads(t[t.index("{"): t.rindex("}") + 1])["rows"]


defs = {}
for f in FNS:
    d = rows(f"select pg_get_functiondef(p.oid) d from pg_proc p where p.proname='{f}' and p.pronamespace='public'::regnamespace")[0]["d"]
    d = re.sub(r"CREATE OR REPLACE FUNCTION public\.(\w+)\(\)", r"CREATE OR REPLACE FUNCTION pg_temp.\1(ts timestamptz)", d)
    d = d.replace("now()", "ts")
    assert "now()" not in d and "pg_temp" in d, f
    defs[f] = d
DDL = "\n".join(defs.values())

cases = []
weekdays = [r["d"] for r in rows("select d::date::text d from generate_series('2026-11-02'::date, '2026-11-27'::date, '1 day') d where extract(isodow from d) between 1 and 5 order by 1")]
leave_days = [r["d"] for r in rows("select distinct d::date::text d from leave_requests lr, generate_series(lr.start_date, lr.end_date, '1 day') d where lr.status='approved' and extract(isodow from d) between 1 and 5 and d between '2026-10-01' and '2026-12-31' order by 1 limit 400")]
bkk = lambda day, hhmm: f"{day}T{hhmm}:00+07:00"

for day in leave_days[::max(1, len(leave_days) // 8)][:8]:
    cases.append({"name": f"cover morning {day}", "fn": "enqueue_cover_digests", "ts": bkk(day, "07:00"), "setup": ["delete from cover_digest_runs"]})
    cases.append({"name": f"cover evening before {day}", "fn": "enqueue_cover_digests", "ts": bkk(day, "17:00"), "setup": ["delete from cover_digest_runs"]})
for day in weekdays[::3]:
    cases.append({"name": f"clock-in {day} 07:40", "fn": "enqueue_clock_in_reminders", "ts": bkk(day, "07:40"), "setup": ["delete from clock_in_reminders"]})
    cases.append({"name": f"clock-in {day} 07:20", "fn": "enqueue_clock_in_reminders", "ts": bkk(day, "07:20"), "setup": ["delete from clock_in_reminders"]})
for ts in ("2026-11-10T00:00:00Z", "2026-11-26T12:00:00Z"):
    cases.append({"name": f"due assignments {ts}", "fn": "enqueue_due_assignment_notifications", "ts": ts, "setup": ["update score_items set notified_at = null where description is not null"]})
DIGEST = ["update department_settings set attendance_digest_time='15:00:00', attendance_digest_last_sent=null, staff_attendance_digest_time='15:00:00', staff_attendance_digest_last_sent=null",
          "update school_settings set attendance_digest_time='15:30:00', attendance_digest_last_sent=null, staff_attendance_digest_time='15:30:00', staff_attendance_digest_last_sent=null"]
for day in weekdays[::2]:
    cases.append({"name": f"digests {day} 16:00", "fn": "enqueue_attendance_digests", "ts": bkk(day, "16:00"), "setup": DIGEST})
    cases.append({"name": f"digests {day} 15:10", "fn": "enqueue_attendance_digests", "ts": bkk(day, "15:10"), "setup": DIGEST})

out = []
for i, c in enumerate(cases):
    body = ["do $t$ declare res text; begin", "  set local statement_timeout = '120s';"]
    body += [f"  execute $d${DDL}$d$;"] if False else []
    p = Path("/tmp/cron-parity.sql")
    sql = ["do $t$ declare res text; begin", "  set local statement_timeout = '120s';"]
    for d in defs.values():
        sql.append(f"  execute $d${d}$d$;")
    sql += [f"  execute $s${s}$s$;" for s in c["setup"]]
    sql += ["  delete from line_notifications;", f"  perform pg_temp.{c['fn']}('{c['ts']}'::timestamptz);",
            "  select coalesce(string_agg(profile_id::text || '|' || message, E'\\n' order by profile_id::text, message), '') into res from line_notifications;",
            "  raise exception E'RESULT\\n%\\nEND', res; end $t$;"]
    p.write_text("\n".join(sql))
    t = q(file=str(p))
    if "RESULT" not in t:
        print(f"{c['name']}: FAILED {t[:200]}", flush=True)
        continue
    raw = t[t.index("RESULT") + 6:].split("\\nEND")[0].replace("\\n", "\n").strip("\n")
    msgs = [m.rstrip("\\").strip() for m in raw.split("\n") if m.strip("\\ ")]  # the error text is JSON-escaped: drop stray backslashes
    out.append({**c, "msgs": msgs})
    print(f"{c['name']}: {len(msgs)} notifications", flush=True)
Path(sys.argv[1]).write_text(json.dumps(out, ensure_ascii=False))
print("DONE", len(out), "cases")
