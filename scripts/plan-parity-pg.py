#!/usr/bin/env python3
"""Plan-link parity, Postgres side: for each real linked group, run set_plan_link / slot edits (rolled back) and record the resulting slots of the group.

    python3 scripts/plan-parity-pg.py out.json   # then: PLAN_PARITY=out.json SHADOW_DB=<sqlite> npx vitest run src/rpc/plan-parity.test.ts
Scenarios per group: A re-link as is; B unlink + empty the mates' slots + link again (copies the plan); C1 delete one topic of the first assignment's plan (mirror);
C2 delete its first slot (mirror clear).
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

groups = rows("select plan_group_id g, teacher_id t, array_agg(id order by id) ids from teaching_assignments where plan_group_id is not null group by 1,2 order by 1")
STATE = lambda ids: ("(select coalesce(jsonb_agg(x order by x->>'ta', x->>'date', x->>'period'), '[]'::jsonb) from (select jsonb_build_object('ta', sl.teaching_assignment_id, 'date', sl.slot_date, 'period', sl.period_no, "
                     "'done', sl.completed_at is not null, 'topics', coalesce((select jsonb_agg(st.topic_id order by st.topic_id) from teaching_plan_slot_topics st where st.slot_id = sl.id), '[]'::jsonb)) x "
                     f"from teaching_plan_slots sl where sl.teaching_assignment_id = any (array[{','.join(repr(i) for i in ids)}]::uuid[])) s)")
body = ["do $t$ declare out text := ''; r jsonb; begin", "  set local statement_timeout = '250s';"]
for gi, g in enumerate(groups):
    ids, t = g["ids"], g["t"]
    claims = json.dumps({"sub": t, "role": "authenticated"})
    login = f"perform set_config('request.jwt.claims', '{claims}', true); perform set_config('request.jwt.claim.sub', '{t}', true);"
    a0, others = ids[0], ids[1:]
    oarr = "array[" + ",".join(repr(i) for i in others) + "]::uuid[]"
    def step(name, sql):
        return [f"    begin {sql}", f"      out := out || '{gi}|{name}|ok|' || jsonb_build_object('res', r, 'state', {STATE(ids)})::text || chr(10);",
                f"      raise exception using errcode = 'XROLL';", "    exception when sqlstate 'XROLL' then null;",
                f"      when others then out := out || '{gi}|{name}|err|' || sqlerrm || chr(10); end;"]
    body += step("initial", "r := 'null'::jsonb;")
    body += step("A", f"{login} set local role authenticated; select coalesce(jsonb_agg(to_jsonb(x)), '[]') into r from set_plan_link('{a0}', {oarr}) x; reset role;")
    body += step("B", f"update teaching_assignments set plan_group_id = null where id = any (array[{','.join(repr(i) for i in ids)}]::uuid[]); delete from teaching_plan_slots where teaching_assignment_id = any ({oarr}); {login} set local role authenticated; select coalesce(jsonb_agg(to_jsonb(x)), '[]') into r from set_plan_link('{a0}', {oarr}) x; reset role;")
    last, rest = ids[-1], ids[:-1]
    rarr = "array[" + ",".join(repr(i) for i in rest) + "]::uuid[]"
    body += step("D", f"update teaching_assignments set plan_group_id = null where id = any (array[{','.join(repr(i) for i in ids)}]::uuid[]); delete from teaching_plan_slots where teaching_assignment_id = any ({rarr}); {login} set local role authenticated; select coalesce(jsonb_agg(to_jsonb(x)), '[]') into r from set_plan_link('{last}', {rarr}) x; reset role;")
    body += step("C1", f"delete from teaching_plan_slot_topics where (slot_id, topic_id) = (select st.slot_id, st.topic_id from teaching_plan_slot_topics st join teaching_plan_slots sl on sl.id = st.slot_id where sl.teaching_assignment_id = '{a0}' and sl.completed_at is null order by sl.slot_date, sl.period_no, st.position, st.topic_id limit 1); r := 'null'::jsonb;")
    body += step("C2", f"delete from teaching_plan_slots where id = (select id from teaching_plan_slots where teaching_assignment_id = '{a0}' and completed_at is null order by slot_date, period_no limit 1); r := 'null'::jsonb;")
body += ["  raise exception E'RESULT\\n%', out; end $t$;"]
Path("/tmp/plan-parity.sql").write_text("\n".join(body))
for _ in range(3):
    p = subprocess.run(["supabase", "db", "query", "--linked", "-f", "/tmp/plan-parity.sql"], capture_output=True, text=True, stdin=subprocess.DEVNULL)
    t = p.stdout + p.stderr
    if "RESULT" in t: break
else: sys.exit("failed: " + t[:500])
outer = json.loads(t[t.index("{"): t.rindex("}") + 1])["error"]["message"]
inner = json.loads(outer[outer.index("{"):])["message"]
raw = inner[inner.index("RESULT") + 6:]
steps = []
for line in raw.split("\n"):
    m = re.match(r"^(\d+)\|(\w+)\|(ok|err)\|(.*)$", line)
    if m: steps.append({"g": int(m[1]), "name": m[2], "ok": m[3] == "ok", "v": json.loads(m[4]) if m[3] == "ok" else m[4]})
Path(sys.argv[1]).write_text(json.dumps({"groups": groups, "steps": steps}))
print(len(groups), "groups,", len(steps), "steps,", sum(1 for s in steps if not s["ok"]), "errors")
