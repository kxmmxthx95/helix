#!/usr/bin/env python3
"""Read-only RPC parity, Postgres side: staff_attendance_status, attendance_duties, my_attendance_covers as real users (same output format as seating-parity-pg.py).

    python3 scripts/read-rpc-parity-pg.py out.json   # then: SEATING_PARITY=out.json SHADOW_DB=<sqlite> npx vitest run src/rpc/seating-parity.test.ts   (the test is generic)
"""
import json, subprocess, sys
from pathlib import Path

def rows(q):
    for _ in range(3):
        p = subprocess.run(["supabase", "db", "query", "--linked", q], capture_output=True, text=True, stdin=subprocess.DEVNULL)
        t = p.stdout + p.stderr
        try: return json.loads(t[t.index("{"): t.rindex("}") + 1])["rows"]
        except Exception: pass
    sys.exit("query failed: " + t[:300])

def as_user(uid, sql):
    claims = json.dumps({"sub": uid, "role": "authenticated"})
    r = rows(f"""begin; set local role authenticated; select set_config('request.jwt.claims', '{claims}', true), set_config('request.jwt.claim.sub', '{uid}', true);
      select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) r from ({sql}) t; rollback;""")
    return r[-1]["r"]

admin = rows("select profile_id id from profile_roles where role='super_admin' limit 1")[0]["id"]
heads = [r["id"] for r in rows("select profile_id id from profile_roles where role in ('dept_head','director') order by profile_id limit 2")]
teachers = [r["id"] for r in rows("select teacher_id id from teaching_assignments where teacher_id is not null group by 1 order by count(*) desc limit 3")]
days = [r["d"] for r in rows("select d::date::text d from generate_series(current_date - 30, current_date + 7, interval '1 day') d where extract(isodow from d) in (1,3,5) order by 1")]
out = []
for uid in [admin] + heads + teachers[:1]:
    for a, b in (("2026-11-01", "2026-11-30"), ("2026-11-23", "2026-12-06")):
        out.append({"uid": uid, "rpc": "staff_attendance_status", "args": {"p_start": a, "p_end": b}, "result": as_user(uid, f"select * from staff_attendance_status('{a}','{b}')")})
    print("staff", uid[:8], flush=True)
for uid in teachers:
    for d in days[::4]:
        out.append({"uid": uid, "rpc": "attendance_duties", "args": {"p_profile": uid, "p_date": d}, "result": as_user(uid, f"select * from attendance_duties('{uid}','{d}')")})
covers = [r["id"] for r in rows("select distinct cover_staff_id id from attendance_covers where cover_staff_id is not null limit 4")]
for uid in covers:
    out.append({"uid": uid, "rpc": "my_attendance_covers", "args": {"p_from": "2026-01-01", "p_to": "2027-12-31"}, "result": as_user(uid, "select * from my_attendance_covers('2026-01-01','2027-12-31')")})
print(len(out), "calls;", sum(1 for o in out if o["result"]), "non-empty")
Path(sys.argv[1]).write_text(json.dumps(out))
