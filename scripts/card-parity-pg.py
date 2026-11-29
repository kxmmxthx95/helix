#!/usr/bin/env python3
"""Card RPC parity, Postgres side (read-only calls on real data, as real users): reports, lists, portal views, history. Output = seating-parity format.

    python3 scripts/card-parity-pg.py out.json   # then: SEATING_PARITY=out.json SHADOW_DB=<sqlite> npx vitest run src/rpc/seating-parity.test.ts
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
        if "P0001:" in t: raise Denied(t.split("P0001: ")[1].split("\\n")[0].rstrip('\\"'))
    sys.exit("query failed: " + t[:300])

def call(uid, fn, args_sql, args):
    claims = json.dumps({"sub": uid, "role": "authenticated"})
    head = f"begin; set local role authenticated; select set_config('request.jwt.claims', '{claims}', true), set_config('request.jwt.claim.sub', '{uid}', true);"
    q = (f"{head} select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) r from {fn}({args_sql}) t; rollback;" if fn in LISTS
         else f"{head} select {fn}({args_sql}) r; rollback;")
    try:
        return {"uid": uid, "rpc": fn, "args": args, "result": rows(q)[-1]["r"]}
    except Denied as e:
        return {"uid": uid, "rpc": fn, "args": args, "error": str(e)}

LISTS = {"my_card_students", "card_live_cards", "card_live_status", "card_history"}
admin = rows("select profile_id id from profile_roles where role='super_admin' limit 1")[0]["id"]
heads = [r["id"] for r in rows("select profile_id id from profile_roles where role in ('dept_director','dept_head') order by profile_id limit 2")]
students = rows("select s.id, s.profile_id pid from students s where s.profile_id is not null order by md5(s.id::text) limit 4")
carded = [r["student_id"] for r in rows("select distinct student_id from student_cards limit 6")]
out = []
rng = [("2026-01-01", "2026-12-31"), ("2026-11-01", "2026-11-30"), ("2026-12-01", "2026-11-01")]
for a, b in rng:
    for fn in ("card_report", "card_sales_list", "card_topup_list"):
        for uid in [admin] + heads[:1]:
            sql_args = f"'{a}'::date, '{b}'::date"
            out.append(call(uid, fn, sql_args, {"p_from": a, "p_to": b}))
for uid in [admin]:
    for q in ("16370", "นาย", None):
        for fn in ("card_sales_list", "card_topup_list"):
            out.append(call(uid, fn, f"'2026-01-01'::date, '2026-12-31'::date, {('$q$'+q+'$q$') if q else 'null'}", {"p_from": "2026-01-01", "p_to": "2026-12-31", "p_q": q}))
    for s in carded:
        for fn in ("card_portal_summary", "card_pin_status", "card_my_qr", "card_rfid_status", "card_history"):
            out.append(call(uid, fn, f"'{s}'::uuid", {"p_student_id": s}))
    for fn in ("card_live_cards", "card_live_status", "my_card_students", "card_settings_get"):
        out.append(call(uid, fn, "", {}))
for r in students:
    for fn in ("card_portal_summary", "card_my_qr", "card_history", "card_pin_status"):
        out.append(call(r["pid"], fn, f"'{r['id']}'::uuid", {"p_student_id": r["id"]}))
    out.append(call(r["pid"], "my_card_students", "", {}))
print(len(out), "calls;", sum(1 for o in out if "error" in o), "denied;", sum(1 for o in out if o.get("result")), "non-empty")
Path(sys.argv[1]).write_text(json.dumps(out))
