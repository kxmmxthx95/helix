#!/usr/bin/env python3
"""Differential test of the ported validation triggers: Postgres (the original triggers) vs SQLite (the generated ones), on live data.

    python3 scripts/trigger-fuzz.py /path/to/shadow.sqlite [table ...]

For every table that has a generated validation trigger: take sample rows, and for each column try UPDATE/INSERT with values borrowed from
other rows (and NULL). Each attempt runs in a rolled-back sub-transaction on both sides, as three actors (nobody, a super_admin, a teacher:
the triggers read auth.uid()). Outcomes are classified (ok / raise:<message> / unique / fk / notnull / check / other) and must be equal.
Read-only for the live database (every attempt is rolled back); the SQLite file is modified inside rolled-back savepoints only.
"""
from __future__ import annotations

import importlib.util, json, re, sqlite3, subprocess, sys
from pathlib import Path

D1 = Path(__file__).resolve().parent.parent / "worker" / "d1"
manifest = json.loads((D1 / "columns.json").read_text())
spec = importlib.util.spec_from_file_location("pgdata", Path(__file__).resolve().parent / "pg-to-d1-data.py")
pgdata = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pgdata)  # only for conv(): the per-kind value conversion used by the data import

SAMPLE_ROWS, VALS_PER_COL = 8, 3


def q(sql, file=None):
    p = subprocess.run(["supabase", "db", "query", "--linked"] + (["-f", file] if file else [sql]), capture_output=True, text=True, stdin=subprocess.DEVNULL)
    t = p.stdout + p.stderr
    return t


class QueryFailed(Exception):
    pass


def rows(sql, tries=3):
    for i in range(tries):
        t = q(sql)
        try:
            return json.loads(t[t.index("{"): t.rindex("}") + 1])["rows"]
        except Exception:
            continue
    raise QueryFailed(t[:300])


def classify_pg(state: str, msg: str) -> str:
    c = _classify_pg(state, msg)
    return c if c.startswith("raise") else f"{c}|{msg[:90]}"


def _classify_pg(state: str, msg: str) -> str:
    return {"23505": "unique", "23503": "fk", "23502": "notnull", "23514": "check", "22P02": "type", "22007": "type", "22008": "type", "22001": "type", "22003": "type"}.get(state) or (f"raise:{msg}" if state == "P0001" else f"other:{state}")


def classify_lite(e: Exception) -> str:
    m = str(e)
    if "UNIQUE constraint" in m: return "unique|" + m
    if "FOREIGN KEY" in m: return "fk"
    if "NOT NULL constraint" in m: return "notnull|" + m
    if "CHECK constraint" in m: return "check|" + m
    if isinstance(e, sqlite3.IntegrityError) or "RAISE" in m or isinstance(e, sqlite3.DatabaseError):
        return f"raise:{m}"
    return f"other:{m}"


def norm(o: str) -> str:
    """Only accept-vs-reject matters: which rule rejects first (trigger order, NOT NULL before/after a trigger) and the message text differ legitimately."""
    return "ok" if o == "ok" else "reject"


tables = sorted(set(re.findall(r" ON (\w+) FOR EACH ROW", "".join((D1 / f).read_text() for f in ("triggers-validate.sql", "triggers-set.sql", "triggers-after.sql")))))
if len(sys.argv) > 2:
    tables = [t for t in tables if t in sys.argv[2:]]
db = sqlite3.connect(sys.argv[1], isolation_level=None)
db.execute("PRAGMA foreign_keys = ON")
# fresh triggers (the file may carry old copies)
for (n,) in db.execute("select name from sqlite_master where type='trigger'").fetchall():
    db.execute(f"drop trigger {n}")
db.execute("DROP TABLE IF EXISTS _ctx")
db.executescript((D1 / "triggers.sql").read_text())
db.executescript((D1 / "triggers-validate.sql").read_text())
db.executescript((D1 / "triggers-set.sql").read_text())
db.executescript((D1 / "triggers-after.sql").read_text())

actors = {"nobody": None}
actors["super_admin"] = rows("select profile_id id from profile_roles where role='super_admin' limit 1")[0]["id"]
actors["teacher"] = rows("select profile_id id from profile_roles where role='teacher' order by profile_id limit 1")[0]["id"]
actors["student"] = rows("select profile_id id from students where profile_id is not null order by profile_id limit 1")[0]["id"]

pk = {r["t"]: r["cols"].split(",") for r in rows("""select c.relname t, string_agg(a.attname, ',' order by array_position(i.indkey::int2[], a.attnum)) cols
  from pg_index i join pg_class c on c.oid=i.indrelid join pg_attribute a on a.attrelid=c.oid and a.attnum=any(i.indkey)
  where i.indisprimary and c.relnamespace='public'::regnamespace group by 1""")}
SKIP = {"created_at", "updated_at"}
manifest_cols = {t: [c["col"] for c in cols if not c.get("gen")] for t, cols in manifest.items()}
GENERATED = {t: {c["col"] for c in cols if c.get("gen")} for t, cols in manifest.items()}


def jq(v):  # json literal for a DO block
    return "$j$" + json.dumps(v, ensure_ascii=False) + "$j$"


def pg_batch(table, attempts, actor):
    """attempts: [(kind, patch(dict), pk_values(dict))] -> list of outcome strings, in order."""
    body = ["do $t$ declare res text; n int := 0; out text := ''; a record; begin", "  set local statement_timeout = '250s';"]
    if actor:
        body.append(f"  perform set_config('request.jwt.claims', json_build_object('sub', '{actor}', 'role', 'authenticated')::text, true); perform set_config('request.jwt.claim.sub', '{actor}', true);")
    for i, (kind, patch, keys) in enumerate(attempts):
        body.append("  begin")
        if kind == "update":
            sets = ", ".join(f'"{c}" = (jsonb_populate_record(null::public."{table}", {jq({c: v})}::jsonb))."{c}"' for c, v in patch.items())
            where = " and ".join(f"to_jsonb(t)->>'{c}' = '" + str(v).replace("'", "''") + "'" for c, v in keys.items())
            body.append(f'    update public."{table}" t set {sets} where {where};')
        else:
            ins = {c: v for c, v in patch.items() if c not in GENERATED.get(table, ())}
            cols_ = ", ".join(f'"{c}"' for c in manifest_cols[table])
            body.append(f'    insert into public."{table}" ({cols_}) select {cols_} from jsonb_populate_record(null::public."{table}", {jq(ins)}::jsonb);')
        body.append("    res := 'ok'; raise exception using errcode = 'XROLL';")
        body.append("  exception when sqlstate 'XROLL' then null;")
        body.append("    when others then res := sqlstate || '|' || sqlerrm; end;")
        body.append(f"  out := out || '{i}|' || coalesce(res, 'ok') || chr(10); res := null;")
    body.append("  raise exception E'RESULT\\n%', out; end $t$;")
    path = Path("/tmp/trigger-fuzz.sql")
    path.write_text("\n".join(body))
    t = q("", file=str(path))
    if "RESULT" not in t:
        raise QueryFailed("pg batch: " + t[:300])
    raw = t[t.index("RESULT") + 6:].replace("\\n", "\n").replace("\\", "")
    out = {}
    for line in raw.split("\n"):
        m = re.match(r"^(\d+)\|(.*)$", line)
        if m:
            out[int(m.group(1))] = m.group(2)
    res = []
    for i in range(len(attempts)):
        o = out.get(i, "?")
        res.append("ok" if o == "ok" else classify_pg(*o.split("|", 1)) if "|" in o else o)
    return res


def lite_value(table, col, v):
    kind = next(c["kind"] for c in manifest[table] if c["col"] == col)
    return pgdata.conv(kind, v)


def lite_row(table, row):
    return {c["col"]: lite_value(table, c["col"], row.get(c["col"])) for c in manifest[table] if not c.get("gen")}


def lite_attempt(table, kind, patch, keys, actor):
    db.execute("SAVEPOINT f")
    try:
        db.execute("UPDATE _ctx SET uid = ?", (actor,))
        if kind == "update":
            sets = ", ".join(f'"{c}" = ?' for c in patch)
            where = " AND ".join(f'CAST("{c}" AS TEXT) = ?' for c in keys)
            db.execute(f'UPDATE "{table}" SET {sets} WHERE {where}', [lite_value(table, c, v) for c, v in patch.items()] + [str(v) for v in keys.values()])
        else:
            r = lite_row(table, patch)
            db.execute(f'INSERT INTO "{table}" ({", ".join(chr(34) + c + chr(34) for c in r)}) VALUES ({", ".join("?" * len(r))})', list(r.values()))
        return "ok"
    except Exception as e:
        return classify_lite(e)
    finally:
        db.execute("ROLLBACK TO f")
        db.execute("RELEASE f")


bad, total, per_table = [], 0, {}
def run_table(table):
    global total
    cols = [c["col"] for c in manifest[table] if not c.get("gen")]
    keys_cols = pk.get(table) or ["id"]
    sample = [r["j"] for r in rows(f"select to_jsonb(t) j from public.\"{table}\" t order by {', '.join(chr(34) + c + chr(34) for c in keys_cols)} limit 60")]
    if not sample:
        return
    step = max(1, len(sample) // SAMPLE_ROWS)
    chosen = sample[::step][:SAMPLE_ROWS]
    attempts = []
    for r in chosen:
        keys = {c: r[c] for c in keys_cols}
        for c in cols:
            if c in keys_cols or c in SKIP:
                continue
            pool = []
            for o in sample:
                v = o.get(c)
                if v != r.get(c) and v not in pool:
                    pool.append(v)
                if len(pool) >= VALS_PER_COL:
                    break
            for v in pool + ([None] if r.get(c) is not None else []):
                attempts.append(("update", {c: v}, keys))
                if "id" in cols and "id" in keys_cols and len(keys_cols) == 1:
                    attempts.append(("insert", {**r, c: v, "id": "00000000-0000-4000-8000-%012d" % (len(attempts) + 1)}, keys))
    per_table[table] = 0
    for actor_name, actor in actors.items():
        pg = pg_batch(table, attempts, actor)
        for (kind, patch, keys), want in zip(attempts, pg):
            got = lite_attempt(table, kind, patch, keys, actor)
            total += 1
            per_table[table] += 1
            if norm(want) != norm(got) and not (want in ("fk", "unique", "type", "check", "notnull") and got in ("fk", "unique", "type", "check", "notnull", "ok", "raise") and not want.startswith("raise") and False):
                bad.append((table, actor_name, kind, list(patch)[-1] if kind == "update" else list(patch)[0], want, got))
    mine = [b for b in bad if b[0] == table]
    print(f"{table}: {per_table[table]} attempts, {len(mine)} differences", flush=True)
    for t_, a_, k_, c_, w_, g_ in {(b[0], b[2], b[3], norm(b[4]), norm(b[5])): b for b in mine}.values():
        print(f"    {t_}.{c_} [{k_}] postgres={w_!r:.90} sqlite={g_!r:.90} (actor {a_})", flush=True)

skipped = []
for table in tables:
    try:
        run_table(table)
    except QueryFailed as e:
        skipped.append(table)
        print(f"{table}: SKIPPED ({str(e)[:120]})", flush=True)

print(f"\n{total} attempts, {len(bad)} differences; skipped tables: {skipped or 'none'}")
by = {}
for t, a, k, c, w, g in bad:
    by.setdefault((t, k, c, norm(w), norm(g)), []).append(a)
for (t, k, c, w, g), acts in sorted(by.items()):
    print(f"  {t}.{c} [{k}] postgres={w!r:.70} sqlite={g!r:.70}  actors={sorted(set(acts))}")
sys.exit(1 if bad else 0)
