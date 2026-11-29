#!/usr/bin/env python3
"""Seating RPC parity, Postgres side (read-only RPCs on real data): exam_seating_status and exam_room_conflict_seats as real users.

    python3 scripts/seating-parity-pg.py out.json   # then: SEATING_PARITY=out.json SHADOW_DB=<sqlite> npx vitest run src/rpc/seating-parity.test.ts
"""
import json, subprocess, sys
from pathlib import Path

class Denied(Exception): pass

def rows(q):
    for _ in range(3):
        p = subprocess.run(["supabase", "db", "query", "--linked", q], capture_output=True, text=True, stdin=subprocess.DEVNULL)
        t = p.stdout + p.stderr
        try: return json.loads(t[t.index("{"): t.rindex("}") + 1])["rows"]
        except Exception: pass
        if "P0001:" in t:  # a `raise exception` of the function: that is an answer
            raise Denied(t.split("P0001: ")[1].split("\\n")[0])
    sys.exit("query failed: " + t[:300])

sessions = [r["id"] for r in rows("select id from exam_sessions order by id")]
users = [r["id"] for r in rows("select profile_id id from profile_roles where role='super_admin' limit 1")] \
      + [r["id"] for r in rows("select teacher_id id from exam_sessions group by 1 order by count(*) desc limit 3")]
out = []
for uid in users:
    claims = json.dumps({"sub": uid, "role": "authenticated"})
    def as_user(sql):  # one statement as that user (set role + claims for the transaction)
        return rows(f"""begin; set local role authenticated; select set_config('request.jwt.claims', '{claims}', true), set_config('request.jwt.claim.sub', '{uid}', true);
          select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) r from ({sql}) t; rollback;""")
    arr = "array[" + ",".join(f"'{s}'::uuid" for s in sessions) + "]"
    res = as_user(f"select * from exam_seating_status({arr})")
    out.append({"uid": uid, "rpc": "exam_seating_status", "args": {"p_sessions": sessions}, "result": res[-1]["r"] if res else None})
    pairs = rows("select sr.session_id s, sr.room_id r from exam_session_rooms sr where sr.room_id is not null order by 1,2 limit 40")
    for p in pairs:
        try:
            res = as_user(f"select * from exam_room_conflict_seats('{p['s']}', '{p['r']}')")
            out.append({"uid": uid, "rpc": "exam_room_conflict_seats", "args": {"p_session": p["s"], "p_room": p["r"]}, "result": res[-1]["r"] if res else None})
        except Denied as e:
            out.append({"uid": uid, "rpc": "exam_room_conflict_seats", "args": {"p_session": p["s"], "p_room": p["r"]}, "error": str(e)})
    print(uid[:8], len(out), flush=True)
Path(sys.argv[1]).write_text(json.dumps(out))
