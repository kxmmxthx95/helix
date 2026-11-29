#!/usr/bin/env python3
"""POS money parity, Postgres side: a fixed sequence of cashier calls per real student/card, each student in a rolled-back sub-transaction.

    python3 scripts/pos-parity-pg.py out.json    # then: POS_PARITY=out.json SHADOW_DB=<sqlite> npx vitest run src/rpc/pos-parity.test.ts

Sequence per student (as the first super_admin, who may use the POS): lookup, sale (no money yet), cash top-up, the same top-up replayed, sale, bad amounts,
sale over the balance, recent / top-up lists, my-today, void the sale, then the balance. Results are JSON, errors are the message text.
"""
import json, re, subprocess, sys
from pathlib import Path

def rows(q):
    for _ in range(3):
        p = subprocess.run(["supabase", "db", "query", "--linked", q], capture_output=True, text=True, stdin=subprocess.DEVNULL)
        t = p.stdout + p.stderr
        try: return json.loads(t[t.index("{"): t.rindex("}") + 1])["rows"]
        except Exception: pass
    sys.exit("query failed: " + t[:300])

admin = rows("select profile_id id from profile_roles where role='super_admin' limit 1")[0]["id"]
term = (rows("select id from pos_terminals where active order by id limit 1") or [{"id": None}])[0]["id"]
cards = rows("select card_uid, student_id from student_cards where status = 'active' order by md5(card_uid) limit 30")
claims = json.dumps({"sub": admin, "role": "authenticated"})
T = f"'{term}'::uuid" if term else "null"
body = ["do $t$ declare out text := ''; r jsonb; txid text; begin", "  set local statement_timeout = '200s';",
        f"  perform set_config('request.jwt.claims', '{claims}', true); perform set_config('request.jwt.claim.sub', '{admin}', true); set local role authenticated;"]
def step(i, name, expr):
    return [f"    begin r := {expr}; out := out || '{i}|{name}|ok|' || coalesce(r::text, 'null') || chr(10);",
            f"    exception when others then out := out || '{i}|{name}|err|' || sqlerrm || chr(10); end;"]
for i, c in enumerate(cards):
    u, s = c["card_uid"], c["student_id"]
    tx = "00000000-0000-4000-8000-%012d" % (i + 1)
    body += ["  begin", "    txid := null;"]
    body += step(i, "lookup", f"pos_lookup('{u}')")
    body += step(i, "sale_no_money", f"pos_sale('{u}', 10, {T})")
    body += step(i, "topup", f"pos_topup_cash('{u}', null, 100, {T}, '{tx}')")
    body += step(i, "topup_replay", f"pos_topup_cash('{u}', null, 100, {T}, '{tx}')")
    body += step(i, "topup_replay_other_amount", f"pos_topup_cash('{u}', null, 120, {T}, '{tx}')")
    body += step(i, "sale", f"pos_sale('{u}', 30.5, {T})")
    body += ["    txid := r->>'tx_id';"]
    body += step(i, "sale_bad_amount", f"pos_sale('{u}', 10.005, {T})")
    body += step(i, "sale_too_big", f"pos_sale('{u}', 501, {T})")
    body += step(i, "topup_small", f"pos_topup_cash('{u}', null, 19, {T})")
    body += step(i, "sale_over_balance", f"pos_sale('{u}', 250, {T})")
    body += step(i, "recent", f"pos_student_recent('{s}')")
    body += step(i, "topups", f"pos_student_topups('{s}')")
    body += step(i, "my_today", "pos_my_today()")
    body += step(i, "void", "pos_void(txid::uuid, ' wrong item ')")
    body += step(i, "void_again", "pos_void(txid::uuid, 'again')")
    body += step(i, "lookup_after", f"pos_lookup('{u}')")
    body += ["    raise exception using errcode = 'XROLL';", "  exception when sqlstate 'XROLL' then null; end;"]
body += ["  reset role;", "  raise exception E'RESULT\\n%', out; end $t$;"]
Path("/tmp/pos-parity.sql").write_text("\n".join(body))
for _ in range(3):
    p = subprocess.run(["supabase", "db", "query", "--linked", "-f", "/tmp/pos-parity.sql"], capture_output=True, text=True, stdin=subprocess.DEVNULL)
    t = p.stdout + p.stderr
    if "RESULT" in t: break
else: sys.exit("failed: " + t[:400])
outer = json.loads(t[t.index("{"): t.rindex("}") + 1])["error"]["message"]
inner = json.loads(outer[outer.index("{"):])["message"]
raw = inner[inner.index("RESULT") + 6:]
out = []
for line in raw.split("\n"):
    m = re.match(r"^(\d+)\|(\w+)\|(ok|err)\|(.*)$", line)
    if m: out.append({"i": int(m[1]), "step": m[2], "ok": m[3] == "ok", "v": json.loads(m[4]) if m[3] == "ok" else m[4]})
Path(sys.argv[1]).write_text(json.dumps({"admin": admin, "terminal": term, "cards": cards, "steps": out}))
print(len(cards), "students,", len(out), "steps,", sum(1 for o in out if not o["ok"]), "errors")
