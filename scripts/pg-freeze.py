#!/usr/bin/env python3
"""Freeze / unfreeze the live Supabase database for the cutover (docs/cutover-runbook.md).

    python3 scripts/pg-freeze.py status
    python3 scripts/pg-freeze.py dry-run             # does everything inside a transaction that is rolled back, and reports what it would have done
    python3 scripts/pg-freeze.py freeze  state.json  # takes API roles off schema public and pauses the pg_cron jobs; state.json remembers which jobs were active
    python3 scripts/pg-freeze.py unfreeze state.json

Frozen = nobody but the owner and service_role can use schema public (USAGE is taken from PUBLIC, anon and authenticated), so no request through the Data API (reads or writes, tables or RPCs) gets in, whatever the app does;
postgres, service_role, auth (logins) and storage are untouched. Fully reversible: unfreeze gives the usage back and re-activates exactly the jobs that were active.
"""
import json, subprocess, sys
from pathlib import Path


def q(sql):
    p = subprocess.run(["supabase", "db", "query", "--linked", sql], capture_output=True, text=True, stdin=subprocess.DEVNULL)
    t = p.stdout + p.stderr
    try:
        return json.JSONDecoder().raw_decode(t[t.index("{"):])[0]["rows"]  # the CLI may print a second JSON (an error) after the result
    except Exception:
        raise SystemExit("query failed:\n" + t[:600])


STATE = "select (select nspacl::text ~ '(^|[{,])=U/' from pg_namespace where nspname='public') public_usage, (has_schema_privilege('anon','public','usage')) anon_usage, (has_schema_privilege('authenticated','public','usage')) auth_usage, (select coalesce(json_agg(jobname order by jobname) filter (where active), '[]'::json) from cron.job) active_jobs"
# cron.job cannot be updated directly by the API's database user: cron.alter_job is the supported way
FREEZE = "revoke usage on schema public from public, anon, authenticated; select cron.alter_job(jobid, active := false) from cron.job where active;"

cmd = sys.argv[1] if len(sys.argv) > 1 else "status"
if cmd == "status":
    print(json.dumps(q(STATE)[0], indent=1))
elif cmd == "dry-run":
    # one DO block: freeze, read the state, unfreeze (the same statements the real commands send), read the state, raise both as an error so nothing is kept
    import re
    before = q(STATE)[0]
    jobs = ", ".join("'" + j + "'" for j in before["active_jobs"])
    do = lambda sql: sql.replace("select cron.alter_job", "perform cron.alter_job")
    unfreeze = "grant usage on schema public to public, anon, authenticated; select cron.alter_job(jobid, active := true) from cron.job where jobname in (" + jobs + ");"
    p = subprocess.run(["supabase", "db", "query", "--linked", "do $t$ declare a json; b json; begin " + do(FREEZE) + " select row_to_json(x) into a from (" + STATE + ") x; " + do(unfreeze) + " select row_to_json(x) into b from (" + STATE + ") x; raise exception 'DRYRUN % | %', a, b; end $t$;"], capture_output=True, text=True, stdin=subprocess.DEVNULL)
    m = re.search(r"DRYRUN (\{.*?\}) \| (\{.*?\})", (p.stdout + p.stderr).replace("\\", ""))
    print("frozen (rolled back):  ", m[1] if m else (p.stdout + p.stderr)[:400])
    print("unfrozen (rolled back):", m[2] if m else "")
    after = q(STATE)[0]
    print("live database untouched:", "yes" if after == before else f"NO: {after}")
elif cmd == "freeze":
    before = q(STATE)[0]
    if not before["auth_usage"] and not before["anon_usage"] and not before["public_usage"]:
        raise SystemExit("already frozen")
    Path(sys.argv[2]).write_text(json.dumps(before))
    q(FREEZE + " select 1 as ok")
    print("frozen:", json.dumps(q(STATE)[0]))
elif cmd == "unfreeze":
    before = json.loads(Path(sys.argv[2]).read_text())
    jobs = ", ".join("'" + j.replace("'", "''") + "'" for j in before["active_jobs"]) or "''"
    q(("grant usage on schema public to public; " if before["public_usage"] else "") + ("grant usage on schema public to anon; " if before["anon_usage"] else "") + ("grant usage on schema public to authenticated; " if before["auth_usage"] else "") + f"select cron.alter_job(jobid, active := true) from cron.job where jobname in ({jobs}); select 1 as ok")
    print("unfrozen:", json.dumps(q(STATE)[0]))
else:
    raise SystemExit(__doc__)
