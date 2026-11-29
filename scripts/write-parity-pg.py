#!/usr/bin/env python3
"""Write-policy parity, Postgres side: what each real role may UPDATE / DELETE, per table, per row (all rolled back).

    python3 scripts/write-parity-pg.py out.json        # then: WRITE_PARITY=out.json SHADOW_DB=<sqlite> npx vitest run src/api/write-parity.test.ts

For every writable table (worker/d1/writes.json) and actor (students, teachers, dept_head, staff, all real): take up to 12 rows the actor can SELECT and 8 they cannot,
run a no-op UPDATE (col = col) and a DELETE on each row as `authenticated` with the actor's JWT claims, each in its own rolled-back sub-transaction.
Result per row: rows affected (0 = hidden/filtered by RLS) or E:<sqlstate>.
"""
import json, os, re, subprocess, sys
from pathlib import Path

D1 = Path(__file__).resolve().parent.parent / "worker" / "d1"
man = json.loads((D1 / "columns.json").read_text())
tables = json.loads((D1 / "writes.json").read_text())["tables"]
if os.environ.get("TABLES"):  # TABLES=a,b: only these (the slow ones); also drops ORDER BY so the sample stops early instead of evaluating RLS on every row
    tables = [t for t in tables if t in os.environ["TABLES"].split(",")]
FAST = bool(os.environ.get("TABLES"))
DIRECT = bool(os.environ.get("DIRECT"))
_mine = "select subject_id from teaching_assignments where teacher_id = '__UID__'"
DIRECT_EXTRA = {"exam_questions": f"select id::text from exam_questions where subject_id in ({_mine}) order by md5(id::text) limit 25",
                "exam_question_choices": f"select c.id::text from exam_question_choices c join exam_questions q on q.id = c.question_id where q.subject_id in ({_mine}) order by md5(c.id::text) limit 25"}
out_path = sys.argv[1]


class QueryFailed(Exception): pass


def sql(q, file=None, tries=3, fatal=True):
    for _ in range(tries):
        p = subprocess.run(["supabase", "db", "query", "--linked"] + (["-f", file] if file else [q]), capture_output=True, text=True, stdin=subprocess.DEVNULL)
        t = p.stdout + p.stderr
        if file:
            if "RESULT" in t: return t
        else:
            try: return json.loads(t[t.index("{"): t.rindex("}") + 1])["rows"]
            except Exception: pass
    if not fatal: raise QueryFailed(t[:200])
    sys.exit("query failed: " + t[:300])


pk = {r["t"]: r["cols"].split(",") for r in sql("""select c.relname t, string_agg(a.attname, ',' order by array_position(i.indkey::int2[], a.attnum)) cols
  from pg_index i join pg_class c on c.oid=i.indrelid join pg_attribute a on a.attrelid=c.oid and a.attnum=any(i.indkey)
  where i.indisprimary and c.relnamespace='public'::regnamespace group by 1""")}

actors = []
actors += [("student", r["id"]) for r in sql("select profile_id id from students where profile_id is not null order by profile_id limit 3")]
actors += [("teacher", r["id"]) for r in sql("select ta.teacher_id id from teaching_assignments ta where ta.teacher_id is not null group by 1 order by count(*) desc limit " + ("2" if os.environ.get("FULL") else "1"))]
for role in (("dept_head", "staff", "director", "super_admin") if os.environ.get("FULL") else ("dept_head",)):
    actors += [(role, r["id"]) for r in sql(f"select profile_id id from profile_roles where role='{role}' order by profile_id limit 1")]

if os.environ.get("ONLY"):  # ONLY=uidprefix,uidprefix: run just these actors (several processes in parallel, each with its own out file)
    actors = [a for a in actors if any(a[1].startswith(p) for p in os.environ["ONLY"].split(","))]
print("actors:", [(r, u[:8]) for r, u in actors], flush=True)
plan = []  # (table, keycol, setcol)
for t in tables:
    k = (pk.get(t) or ["id"])[0]
    sc = next((c["col"] for c in man[t] if c["kind"] == "text" and not c.get("gen") and c["col"] != k), None)
    plan.append((t, k, sc))

res, skipped = [], []


def run_chunk(role, uid, chunk):
    body = ["do $t$ declare out text := ''; vis text[]; oth text[]; k text; n int; begin", "  set local statement_timeout = '100s';",
            f"  perform set_config('request.jwt.claims', json_build_object('sub', '{uid}', 'role', 'authenticated')::text, true); perform set_config('request.jwt.claim.sub', '{uid}', true);"]
    for t, kc, sc in chunk:
        if DIRECT:  # no per-actor visibility scan (its RLS is evaluated on every row: minutes on the exam bank): random keys read as the owner, plus the ones this actor's subjects reach
            extra = ""
            if t in DIRECT_EXTRA:
                extra = " union all (" + DIRECT_EXTRA[t].replace("__UID__", uid) + ")"
            body += ["  begin", "    reset role;", "    vis := '{}';",
                     f"    select coalesce(array_agg(kk), '{{}}') into oth from ((select {kc}::text kk from public.\"{t}\" order by md5({kc}::text) limit 30){extra}) s;",
                     "    set local role authenticated;",
                     "  exception when others then vis := '{}'; oth := '{}'; reset role; end;",
                     "  foreach k in array vis || oth loop"]
        else:
          body += ["  begin", "    set local role authenticated;",
                   f"    execute format('select coalesce(array_agg(k), ''{{}}'') from (select %I::text k from public.%I ' || case when {FAST} then '' else 'order by 1 ' end || 'limit 12) s', '{kc}', '{t}') into vis;",
                   "    reset role;",
                   f"    execute format('select coalesce(array_agg(k), ''{{}}'') from (select %I::text k from public.%I where %I::text <> all($1) ' || case when {FAST} then '' else 'order by md5(%I::text) ' end || 'limit 8) s', '{kc}', '{t}', '{kc}', '{kc}') into oth using vis;",
                   "    set local role authenticated;",
                   "  exception when others then vis := '{}'; oth := '{}'; reset role; end;",
                   "  foreach k in array vis || oth loop"]
        for op in (["u"] if sc else []) + ["d"]:
            where = f'\"{kc}\" = k::uuid' if DIRECT else f'\"{kc}\"::text = k'  # DIRECT: the key can use the index (the RLS qual is then checked on that row only, not on the whole table)
            stmt = (f"update public.\"{t}\" set \"{sc}\" = \"{sc}\" where {where}" if op == "u" else f"delete from public.\"{t}\" where {where}")
            body += ["    begin", f"      {stmt};", "      get diagnostics n = row_count;",
                     f"      out := out || '{t}|{op}|' || k || '|' || n || chr(10);",
                     "      raise exception using errcode = 'XROLL';",
                     "    exception when sqlstate 'XROLL' then null;",
                     f"      when others then out := out || '{t}|{op}|' || k || '|E:' || sqlstate || chr(10); end;"]
        body += ["  end loop;"]
    body += ["  reset role;", "  raise exception E'RESULT\\n%', out; end $t$;"]
    p = Path(out_path + ".sql"); p.write_text("\n".join(body))
    try:
        t_ = sql("", file=str(p), tries=1, fatal=False)
    except QueryFailed:
        if len(chunk) == 1:
            skipped.append((role, uid, chunk[0][0])); print(f"  SKIPPED {chunk[0][0]} for {role} (timeout)", flush=True); return
        h = len(chunk) // 2
        run_chunk(role, uid, chunk[:h]); run_chunk(role, uid, chunk[h:]); return
    raw = t_[t_.index("RESULT") + 6:].replace("\\n", "\n").replace("\\", "")
    n0 = len(res)
    for line in raw.split("\n"):
        m = re.match(r"^(\w+)\|([ud])\|(.*)\|(E:\w+|\d+)$", line)
        if m: res.append({"role": role, "uid": uid, "table": m[1], "op": m[2], "key": m[3], "pg": m[4]})
    print(f"{role} {uid[:8]} {chunk[0][0]}..{chunk[-1][0]}: {len(res) - n0} results", flush=True)


CHUNK = 12
ck = Path(out_path + ".partial")  # checkpoint: one JSON line per finished actor, so a crash does not lose hours of work
done = set()
if ck.exists():
    for line in ck.read_text().splitlines():
        d = json.loads(line); done.add(d["uid"]); res += d["rows"]; skipped += [tuple(x) for x in d["skipped"]]
for role, uid in actors:
    if uid in done:
        print(f"{role} {uid[:8]}: resumed from checkpoint", flush=True); continue
    r0, s0 = len(res), len(skipped)
    for ci in range(0, len(plan), CHUNK):
        run_chunk(role, uid, plan[ci:ci + CHUNK])
    with ck.open("a") as f: f.write(json.dumps({"uid": uid, "rows": res[r0:], "skipped": skipped[s0:]}) + "\n")
Path(out_path).write_text(json.dumps({"keycols": {t: kc for t, kc, _ in plan}, "setcols": {t: sc for t, _, sc in plan}, "skipped": skipped, "rows": res}))
print("skipped:", skipped or "none")
