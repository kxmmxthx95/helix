#!/usr/bin/env python3
"""Notification-trigger parity, Postgres side: representative events on REAL rows (rolled back) and the line_notifications rows each one queues.

    python3 scripts/notify-parity-pg.py out.json   # then: NOTIFY_PARITY=out.json SHADOW_DB=<sqlite> npx vitest run src/rpc/notify-parity.test.ts
Each scenario is a list of SQL statements valid in both Postgres and SQLite (literal ids, text literals), run as the database owner (no JWT).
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

def one(q):
    r = rows(q); return r[0] if r else None

sc = []  # (name, [statements])
def add(name, *stmts): sc.append((name, list(stmts)))

# --- staff leave: a new request, then each status change on a legal real row
lr = one("select profile_id, leave_type_id, reason from leave_requests order by id limit 1")
if lr:
    add("leave_insert", f"insert into leave_requests (profile_id, leave_type_id, start_date, end_date, reason, status) values ('{lr['profile_id']}', '{lr['leave_type_id']}', '2030-01-07', '2030-01-09', 'ธุระ', 'pending')")
    # a fresh pending request of the same person, then decided / cancelled by itself (legal transitions on a row that is ours to create)
    for st in ("approved", "rejected", "cancelled"):
        add(f"leave_new_then_{st}", f"insert into leave_requests (id, profile_id, leave_type_id, start_date, end_date, reason, status) values ('00000000-0000-4000-8000-0000000000{ {'approved':'01','rejected':'02','cancelled':'03'}[st] }', '{lr['profile_id']}', '{lr['leave_type_id']}', '2030-01-14', '2030-01-14', 'ธุระ', 'pending')",
            f"update leave_requests set status = '{st}' where id = '00000000-0000-4000-8000-0000000000{ {'approved':'01','rejected':'02','cancelled':'03'}[st] }'")
# --- student leave
sl = one("select student_id, submitted_by, leave_type_id from student_leave_requests order by id limit 1")
if sl:
    lt = f"'{sl['leave_type_id']}'" if sl["leave_type_id"] else "null"
    ins = lambda i, d1, d2: f"insert into student_leave_requests (id, student_id, submitted_by, leave_type_id, start_date, end_date, reason, status) values ('00000000-0000-4000-8000-0000000001{i}', '{sl['student_id']}', '{sl['submitted_by']}', {lt}, '{d1}', '{d2}', 'ไม่สบาย', 'pending')"
    add("student_leave_insert", ins("00", "2030-02-04", "2030-02-05"))
    add("student_leave_insert_one_day", ins("01", "2030-02-06", "2030-02-06"))
    for i, st in enumerate(("approved", "rejected", "cancelled")):
        add(f"student_leave_new_then_{st}", ins(f"1{i}", "2030-02-11", "2030-02-12"), f"update student_leave_requests set status = '{st}' where id = '00000000-0000-4000-8000-0000000001{f'1{i}'}'")
# --- student exit requests
ex = one("select student_id, submitted_by from student_premises_exit_requests order by id limit 1")
if ex:
    mk = lambda i, nr: f"insert into student_premises_exit_requests (id, student_id, submitted_by, date, reason, exit_time, no_return, status) values ('00000000-0000-4000-8000-0000000002{i}', '{ex['student_id']}', '{ex['submitted_by']}', '2030-03-04', 'ไปพบแพทย์', '2030-03-04T05:30:00+00:00', {nr}, 'pending')"
    add("exit_insert_no_return", mk("00", "true")); add("exit_insert_return", mk("01", "false"))
    for i, st in enumerate(("approved", "rejected")):
        add(f"exit_new_then_{st}", mk(f"1{i}", "false"), f"update student_premises_exit_requests set status = '{st}' where id = '00000000-0000-4000-8000-0000000002{f'1{i}'}'")
# --- attendance covers on a real approved/pending leave, dates inside the leave
cl = one("select lr.id, lr.start_date, lr.profile_id from leave_requests lr where exists (select 1 from attendance_covers c where c.leave_request_id = lr.id) order by lr.id limit 1")
cv = one(f"select classroom_id, schedule_entry_id, cover_staff_id, proposed_by, date from attendance_covers where leave_request_id = '{cl['id']}' order by id limit 1") if cl else None
if cl and cv:
    base = f"insert into attendance_covers (id, leave_request_id, date, %s, cover_staff_id, proposed_by, status) values ('00000000-0000-4000-8000-0000000003%s', '{cl['id']}', '{cl['start_date']}', %s, '{cv['cover_staff_id']}', '{cv['proposed_by']}', 'pending')"
    if cv["classroom_id"]:
        add("cover_insert_homeroom", base % ("classroom_id", "00", f"'{cv['classroom_id']}'"))
        add("cover_homeroom_declined", base % ("classroom_id", "01", f"'{cv['classroom_id']}'"), "update attendance_covers set status = 'declined' where id = '00000000-0000-4000-8000-000000000301'")
        add("cover_homeroom_confirmed", base % ("classroom_id", "02", f"'{cv['classroom_id']}'"), "update attendance_covers set status = 'confirmed' where id = '00000000-0000-4000-8000-000000000302'")
    if cv["schedule_entry_id"]:
        add("cover_insert_period", base % ("schedule_entry_id", "10", f"'{cv['schedule_entry_id']}'"))
        add("cover_period_confirmed", base % ("schedule_entry_id", "11", f"'{cv['schedule_entry_id']}'"), "update attendance_covers set status = 'confirmed' where id = '00000000-0000-4000-8000-000000000311'")
# --- scores: a new score, a changed score
s = one("select score_item_id, student_id, score from student_item_scores order by id limit 1")
si2 = one("select id from score_items order by id desc limit 1")
st2 = one("select id from students where profile_id is not null and status = 'studying' order by id limit 1")
if s: add("score_update", f"update student_item_scores set score = score where score_item_id = '{s['score_item_id']}' and student_id = '{s['student_id']}'")
if si2 and st2: add("score_insert", f"insert into student_item_scores (score_item_id, student_id, score) values ('{si2['id']}', '{st2['id']}', 1) on conflict (score_item_id, student_id) do update set score = 1")
# --- an assignment gets a description and publish time: everyone in the class is told once
a = one("select id from score_items order by id limit 1")
if a: add("assignment_published", f"update score_items set description = 'ทดสอบ', due_date = '2030-04-01', publish_at = '2020-01-01T00:00:00+00:00', notified_at = null where id = '{a['id']}'")
b = one("select id from score_items order by id limit 1 offset 1")
if b: add("assignment_published_nodue", f"update score_items set description = 'ทดสอบ', due_date = null, publish_at = '2020-01-01T00:00:00+00:00', notified_at = null where id = '{b['id']}'")

body = ["do $t$ declare out text := ''; before uuid[]; res jsonb; begin", "  set local statement_timeout = '250s';"]
for i, (name, stmts) in enumerate(sc):
    body += ["  begin", "    select coalesce(array_agg(id), '{}') into before from line_notifications;", "    begin"]
    body += [f"      {s};" for s in stmts]
    body += ["      select coalesce(jsonb_agg(jsonb_build_object('p', profile_id, 'm', message, 'i', score_item_id) order by profile_id, message), '[]') into res from line_notifications where id <> all (before);",
             f"      out := out || '{i}|{name}|ok|' || res::text || chr(10);", "    exception when others then",
             f"      out := out || '{i}|{name}|err|' || sqlerrm || chr(10); end;", "    raise exception using errcode = 'XROLL';", "  exception when sqlstate 'XROLL' then null; end;"]
body += ["  raise exception E'RESULT\\n%', out; end $t$;"]
Path("/tmp/notify-parity.sql").write_text("\n".join(body))
for _ in range(3):
    p = subprocess.run(["supabase", "db", "query", "--linked", "-f", "/tmp/notify-parity.sql"], capture_output=True, text=True, stdin=subprocess.DEVNULL)
    t = p.stdout + p.stderr
    if "RESULT" in t: break
else: sys.exit("failed: " + t[:600])
outer = json.loads(t[t.index("{"): t.rindex("}") + 1])["error"]["message"]
inner = json.loads(outer[outer.index("{"):])["message"]
raw = inner[inner.index("RESULT") + 6:]
out = []
for line in raw.split("\n"):
    m = re.match(r"^(\d+)\|(\w+)\|(ok|err)\|(.*)$", line)
    if m: out.append({"name": m[2], "stmts": sc[int(m[1])][1], "ok": m[3] == "ok", "v": json.loads(m[4]) if m[3] == "ok" else m[4]})
Path(sys.argv[1]).write_text(json.dumps(out))
for o in out: print(o["name"], "ok" if o["ok"] else "ERR " + str(o["v"])[:80], len(o["v"]) if o["ok"] else "")
