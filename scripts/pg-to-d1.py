#!/usr/bin/env python3
"""Reads the live (linked) Supabase `public` schema and writes SQLite/D1 DDL.

    python3 scripts/pg-to-d1.py            # -> worker/d1/schema.sql  (+ prints a report of everything it could not translate)

Read-only against Postgres (pg_catalog queries through `supabase db query --linked`). Re-run any time the schema changes;
nothing here is hand-edited. Decisions (docs/cloudflare-migration.md, phase 4):
  uuid/text/enum/jsonb/arrays/timestamps -> TEXT (ISO-8601 UTC, JSON), boolean -> INTEGER 0/1, enum -> CHECK (... IN (...)),
  now()/gen_random_uuid() defaults -> SQLite expressions, auth.users -> our own `users`. numeric stays NUMERIC and is
  REPORTED: money must become integer satang when the card/POS/tuition code is ported (REAL drifts).
"""
import json, re, subprocess, sys
from collections import defaultdict
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "worker" / "d1" / "schema.sql"
report: list[str] = []

# Money is stored as INTEGER satang (baht x 100). Other numerics (scores, credits) are REAL: the API rounds to 2 dp on write.
MONEY = {"card_settings.pin_threshold", "card_slip_requests.amount", "card_slip_requests.approved_amount", "card_transactions.amount",
         "student_wallets.daily_limit", "tuition_invoices.amount", "tuition_payments.amount", "tuition_term_amounts.amount",
         "salary_grades.min_salary", "salary_grades.max_salary", "student_guardian_financials.monthly_income"}
is_money = lambda t, c: f"{t}.{c}" in MONEY


def q(sql: str):
    p = subprocess.run(["supabase", "db", "query", "--linked", sql], capture_output=True, text=True, stdin=subprocess.DEVNULL)
    t = p.stdout + p.stderr
    try:
        return json.loads(t[t.index("{"): t.rindex("}") + 1])["rows"]
    except Exception:
        sys.exit(f"query failed:\n{t[:800]}")


tables = [r["t"] for r in q("select c.relname t from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' order by 1")]
cols = q("""select c.relname t, a.attname col, format_type(a.atttypid,a.atttypmod) typ, t.typtype ttype, a.attnotnull nn,
  pg_get_expr(d.adbin,d.adrelid) def, a.attgenerated gen
  from pg_attribute a join pg_class c on c.oid=a.attrelid join pg_namespace n on n.oid=c.relnamespace join pg_type t on t.oid=a.atttypid
  left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
  where n.nspname='public' and c.relkind='r' and a.attnum>0 and not a.attisdropped order by c.relname, a.attnum""")
cons = q("""select c.relname t, con.conname name, con.contype ctype, pg_get_constraintdef(con.oid) def
  from pg_constraint con join pg_class c on c.oid=con.conrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' order by 1,2""")
idxs = q("select tablename t, indexname name, indexdef def from pg_indexes where schemaname='public' order by 1,2")
# array_agg comes back as the text literal "{a,b,c}" through this API
enums = {r["name"]: (r["vals"] if isinstance(r["vals"], list) else r["vals"].strip("{}").split(",")) for r in q("select t.typname name, array_agg(e.enumlabel order by e.enumsortorder) vals from pg_type t join pg_enum e on e.enumtypid=t.oid join pg_namespace n on n.oid=t.typnamespace where n.nspname='public' group by 1")}
views = {r["viewname"]: r["definition"] for r in q("select viewname, definition from pg_views where schemaname='public'")}

# Columns a Postgres BEFORE INSERT trigger fills in (SQLite checks NOT NULL before any trigger could): nullable in D1; the trigger in worker/d1/triggers-after.sql
# fills them and refuses the row when they stay empty.
TRIGGER_FILLED = {"duty_transfer_requests": {"assignment_id", "duty_point_id", "date"}}

NOW = "(strftime('%Y-%m-%dT%H:%M:%fZ','now'))"
UUID4 = "(lower(hex(randomblob(4))||'-'||hex(randomblob(2))||'-4'||substr(hex(randomblob(2)),2)||'-'||substr('89ab',1+(abs(random())%4),1)||substr(hex(randomblob(2)),2)||'-'||hex(randomblob(6))))"
CAST = re.compile(r"::(?:double precision|[a-z_]+(?: (?:with(?:out)? time zone|varying))?)(?:\(\d+(?:,\d+)?\))?(?:\[\])?")


def expr(e: str) -> str:
    """Postgres boolean/scalar expression -> SQLite (the subset the schema actually uses)."""
    e = re.sub(r"(\w+) = ANY \(ARRAY\[(.*?)\]\)", r"\1 IN (\2)", e)
    e = CAST.sub("", e).replace("public.", "")
    e = e.replace("char_length(", "length(").replace("btrim(", "trim(")
    e = re.sub(r"cardinality\(([^()]*)\)", r"json_array_length(\1)", e)
    e = re.sub(r"array_length\(([^(),]*), 1\)", r"json_array_length(\1)", e)
    # `col ~ '^LIT[0-9]{n,}$'` -> GLOB (can't say "digits only after n"; slightly weaker than the Postgres check)
    def rx(m):
        report.append(f"regex check weakened to GLOB: {m.group(0)}")
        return f"{m.group(1)} GLOB '{m.group(2)}" + "[0-9]" * int(m.group(3)) + "*'"
    e = re.sub(r"(\w+) ~ '\^([^\[\]$]*)\[0-9\]\{(\d+),\}\$'", rx, e)
    return e


def sqltype(c):
    t, base = c["typ"], re.sub(r"\(.*\)", "", c["typ"])
    if t.endswith("[]") or base in ("jsonb", "json"): return "TEXT"
    if c["ttype"] == "e" or base in ("uuid", "text", "character varying", "citext", "date", "time without time zone", "timestamp with time zone", "timestamp without time zone"): return "TEXT"
    if base in ("integer", "smallint", "bigint", "boolean"): return "INTEGER"
    if base == "double precision": return "REAL"
    if base == "numeric": return "INTEGER" if is_money(c["t"], c["col"]) else "REAL"
    report.append(f"unmapped type {c['t']}.{c['col']}: {t}")
    return "TEXT"


def default(c):
    d, base = c["def"], re.sub(r"\(.*\)", "", c["typ"])
    if d is None: return ""
    if d == "now()": return f" DEFAULT {NOW}"
    if d == "CURRENT_DATE": return " DEFAULT (date('now'))"
    if d == "gen_random_uuid()": return f" DEFAULT {UUID4}"
    if d in ("true", "false"): return f" DEFAULT {1 if d == 'true' else 0}"
    if "nextval(" in d or "auth.uid()" in d:
        report.append(f"default set app-side: {c['t']}.{c['col']} = {d}")
        return ""
    if re.fullmatch(r"-?\d+(\.\d+)?", d): return f" DEFAULT {round(float(d) * 100) if is_money(c['t'], c['col']) else d}"
    m = re.fullmatch(r"'(.*)'::(?:[a-z_ ]+)(\[\])?", d)
    if m:
        v = m.group(1)
        if m.group(2) or c["typ"].endswith("[]"): return " DEFAULT '[]'" if v == "{}" else f" DEFAULT '{v}'"
        return f" DEFAULT '{v}'"
    report.append(f"default NOT translated: {c['t']}.{c['col']} = {d}")
    return ""


def kind(c):
    t, base = c["typ"], re.sub(r"\(.*\)", "", c["typ"])
    if t.endswith("[]") or base in ("jsonb", "json"): return "json"
    if base == "boolean": return "bool"
    if base == "timestamp with time zone": return "ts"
    if base == "numeric": return "money" if is_money(c["t"], c["col"]) else "real"
    if base == "double precision": return "real"
    if base in ("integer", "smallint", "bigint"): return "int"
    return "date" if base == "date" else "time" if base.startswith("time without") else "text"


def scale_money(t, e):
    """CHECK constants compared against a satang column are baht in Postgres: x100."""
    for col in (c["col"] for c in by_table[t] if is_money(t, c["col"])):
        e = re.sub(rf"\b({col})\s*(>=|<=|>|<|=|<>)\s*\(?(-?\d+(?:\.\d+)?)\)?",
                   lambda m: f"{m.group(1)} {m.group(2)} {round(float(m.group(3)) * 100)}", e)
    return e


def default_sql(c):
    """The column default as a SQLite expression for the API's INSERT candidate row (`__UID__` = the caller; sequences are left to the API)."""
    if c["def"] == "auth.uid()":
        return "__UID__"
    d = default(c)
    return d[len(" DEFAULT "):] if d.startswith(" DEFAULT ") else ""


by_table = defaultdict(list)
for c in cols: by_table[c["t"]].append(c)
cons_by = defaultdict(list)
for k in cons: cons_by[k["t"]].append(k)
backed = {k["name"] for k in cons if k["ctype"] in ("p", "u")}  # indexes created by a constraint

ddl = ["-- GENERATED by scripts/pg-to-d1.py from the live Supabase schema. Do not edit; re-run the script.",
       "-- Our own auth table (phase 5 fills it from auth.users). profiles.id references it.",
       f"CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, password_hash TEXT, banned_until TEXT, last_sign_in_at TEXT, created_at TEXT NOT NULL DEFAULT {NOW});",
       "-- Login sessions (phase 5). refresh_hash = sha256 of the opaque refresh token; prev_* keeps the last one for a short reuse window.",
       f"CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, refresh_hash TEXT NOT NULL UNIQUE, prev_refresh_hash TEXT, rotated_at TEXT, created_at TEXT NOT NULL DEFAULT {NOW}, last_used_at TEXT, revoked_at TEXT, user_agent TEXT);",
       "CREATE INDEX sessions_user_idx ON sessions (user_id);", ""]
money = []
manifest = {}
for t in tables:
    # generated columns are readable (they appear in `*` and in audit JSON) but never written: flagged "gen"
    manifest[t] = [{"col": c["col"], "kind": kind(c), **({"gen": True} if c["gen"] else {}), **({"default": d} if (not c["gen"] and (d := default_sql(c))) else {})} for c in by_table[t]]
    lines, pk = [], next((k for k in cons_by[t] if k["ctype"] == "p"), None)
    pk_cols = re.findall(r"\((.*)\)", pk["def"])[0].split(", ") if pk else []
    for c in by_table[t]:
        ty = sqltype(c)
        if kind(c) == "money": money.append(f"{t}.{c['col']}")
        if c["gen"]:
            m = re.fullmatch(r"\(\((\w+) - (\w+)\) \+ 1\)", c["def"])
            if m: lines.append(f"  {c['col']} INTEGER GENERATED ALWAYS AS (CAST(julianday({m.group(1)}) - julianday({m.group(2)}) + 1 AS INTEGER)) VIRTUAL")
            else:
                report.append(f"generated column NOT translated: {t}.{c['col']} = {c['def']}")
            continue
        if pk_cols == [c["col"]] and ty == "INTEGER" and c["def"] and "nextval" in c["def"]:
            lines.append(f"  {c['col']} INTEGER PRIMARY KEY AUTOINCREMENT"); pk_cols = []; continue
        s = f"  {c['col']} {ty}" + ("" if not c["nn"] or c["col"] in TRIGGER_FILLED.get(c["t"], ()) else " NOT NULL") + default(c)
        if c["typ"] == "boolean": s += f" CHECK ({c['col']} IN (0,1))"
        if c["ttype"] == "e": s += f" CHECK ({c['col']} IN ({', '.join(repr(v) for v in enums[c['typ']])}))"
        lines.append(s)
    if pk_cols: lines.append(f"  PRIMARY KEY ({', '.join(pk_cols)})")
    for k in cons_by[t]:
        d = k["def"]
        if k["ctype"] == "u":
            if "NULLS NOT DISTINCT" in d: report.append(f"UNIQUE NULLS NOT DISTINCT lost: {t}.{k['name']}")
            cols_ = re.search(r"\(.*\)", d).group(0)
            lines.append(f"  UNIQUE {cols_}")
        elif k["ctype"] == "f":
            d = re.sub(r" (NOT VALID|DEFERRABLE.*|MATCH \w+)", "", d.replace("public.", "").replace("auth.users", "users"))
            lines.append(f"  {d}")
        elif k["ctype"] == "c":
            if t == "exam_sessions" and "closes_at" in d:
                # Postgres sets closes_at in a BEFORE trigger before CHECKs run; SQLite checks first, so the rule lives in
                # worker/d1/triggers-set.sql (st_exam_sessions_window_*), evaluated on the value the trigger will set.
                continue
            lines.append(f"  CHECK {scale_money(t, expr(d[len('CHECK '):]))}")
        elif k["ctype"] != "p":
            report.append(f"constraint skipped ({k['ctype']}): {t}.{k['name']} {d[:80]}")
    ddl.append(f"CREATE TABLE {t} (\n" + ",\n".join(lines) + "\n);")

ddl.append("")
for i in idxs:
    if i["name"] in backed: continue
    m = re.fullmatch(r"CREATE (UNIQUE )?INDEX (\w+) ON public\.(\w+) USING btree \((.*?)\)(?: WHERE (.*))?", i["def"])
    if not m:
        report.append(f"index NOT translated: {i['name']} ({i['def'][i['def'].index('USING'):][:90]})")
        continue
    uq, name, t, cs, where = m.groups()
    ddl.append(f"CREATE {uq or ''}INDEX {name} ON {t} ({expr(cs)})" + (f" WHERE {expr(where)}" if where else "") + ";")

ddl.append("")
import sqlite3

probe = sqlite3.connect(":memory:")
probe.executescript("\n".join(l for l in ddl if l.startswith("CREATE TABLE")) )
for v, d in views.items():
    body = expr(d.strip().rstrip(";"))
    try:  # a view is emitted only if SQLite really accepts it (LATERAL, security-definer helpers etc. are not translatable)
        probe.execute(f"CREATE VIEW {v} AS {body}")
    except sqlite3.Error as e:
        report.append(f"view NOT translated (needs a hand port): {v} ({e})")
        continue
    ddl.append(f"CREATE VIEW {v} AS {body};")

# resolved_grade_status: computed_grade_status() is a SQL function, so it is written out here (the generic view translation leaves the call in, which SQLite cannot run).
# `enrollment_id` is extra on purpose: it is not in the manifest (so the API never returns it) but lets the select policy check that the enrollment row is visible too.
ddl[:] = [l for l in ddl if not l.startswith("CREATE VIEW resolved_grade_status ")]
cgs = lambda ta, st: (
    "(SELECT CASE WHEN m.marked >= 5 AND m.rate < 0.8 THEN 'มส' "
    f"WHEN EXISTS (SELECT 1 FROM score_items si WHERE si.teaching_assignment_id = {ta} AND si.kind = 'collect' "
    "AND julianday(si.publish_at) <= julianday('now') "
    f"AND NOT EXISTS (SELECT 1 FROM assignment_submissions sub WHERE sub.score_item_id = si.id AND sub.student_id = {st}) "
    f"AND NOT EXISTS (SELECT 1 FROM student_item_scores sis WHERE sis.score_item_id = si.id AND sis.student_id = {st})) THEN 'ร' END "
    "FROM (SELECT COUNT(*) AS marked, CASE WHEN COUNT(*) = 0 THEN NULL ELSE 1.0 * SUM(par.status IN ('present', 'late', 'leave')) / COUNT(*) END AS rate "
    f"FROM period_attendance_records par JOIN schedule_entries se ON se.id = par.schedule_entry_id WHERE se.teaching_assignment_id = {ta} AND par.student_id = {st}) m)")
ddl.append("CREATE VIEW resolved_grade_status AS SELECT ta.id AS teaching_assignment_id, s.id AS student_id, "
           f"COALESCE(gs.status, {cgs('ta.id', 's.id')}) AS status, (gs.status IS NOT NULL) AS is_manual, sce.id AS enrollment_id "
           "FROM teaching_assignments ta JOIN student_classroom_enrollments sce ON sce.classroom_id = ta.classroom_id AND sce.academic_year = ta.academic_year "
           "JOIN students s ON s.id = sce.student_id LEFT JOIN student_grade_status gs ON gs.teaching_assignment_id = ta.id AND gs.student_id = s.id "
           f"WHERE COALESCE(gs.status, {cgs('ta.id', 's.id')}) IS NOT NULL;")
manifest["resolved_grade_status"] = [{"col": "teaching_assignment_id", "kind": "text"}, {"col": "student_id", "kind": "text"}, {"col": "status", "kind": "text"}, {"col": "is_manual", "kind": "bool"}]

# exam_*_for_attempt: the same rows minus the answer columns (the plain views already translate; only the API manifest is missing)
for v, base in (("exam_questions_for_attempt", "exam_questions"), ("exam_question_choices_for_attempt", "exam_question_choices")):
    cols = re.search(r"CREATE VIEW " + v + r" AS SELECT (.*?)\s+FROM ", "\n".join(ddl), re.S)
    names = [c.strip().strip('"') for c in cols[1].split(",")]
    manifest[v] = [c for c in manifest[base] if c["col"] in names]
    # the D1 view keeps every column of the table: the select policy (the table's) reads columns the view hides. The API only exposes the manifest columns, so the answers stay inside.
    ddl[:] = [l for l in ddl if not l.startswith(f"CREATE VIEW {v} ")]
    ddl.append(f"CREATE VIEW {v} AS SELECT * FROM {base};")

# profile_directory (LATERAL + auth.uid() inside the view) is hand-ported: the view only masks email/phone for non-staff rows; which rows a caller
# may see is the policy that pg-policies-to-d1.py emits for it.
if "profile_directory" not in {m.group(1) for l in ddl if (m := re.match(r"CREATE VIEW (\w+) ", l))}:
    pd_cols = ["id", "department_id", "prefix", "first_name", "last_name", "avatar_path", "updated_at", "is_active", "teacher_code", "learning_area_id", "email", "phone"]
    staff = "EXISTS (SELECT 1 FROM profile_roles r WHERE r.profile_id = p.id AND r.role <> 'student')"
    sel = ", ".join(f"CASE WHEN {staff} THEN p.{c} END AS {c}" if c in ("email", "phone") else f"p.{c}" for c in pd_cols)
    ddl.append(f"CREATE VIEW profile_directory AS SELECT {sel} FROM profiles p;")
    manifest["profile_directory"] = [c for c in manifest["profiles"] if c["col"] in pd_cols]
    manifest["profile_directory"].sort(key=lambda c: pd_cols.index(c["col"]))

OUT.parent.mkdir(parents=True, exist_ok=True)
# pos_products.code is 'P-' || lpad(nextval(seq)) in Postgres; the API has no sequences, so the candidate row computes the next number itself
# (UNIQUE(code) makes two concurrent adds collide instead of sharing a code).
for col in manifest["pos_products"]:
    if col["col"] == "code": col["default"] = "'P-' || printf('%06d', COALESCE((SELECT MAX(CAST(substr(code, 3) AS INTEGER)) FROM pos_products), 0) + 1)"
(OUT.parent / "columns.json").write_text(json.dumps(manifest, indent=1) + "\n")
# Foreign keys, for resolving embedded selects (`rel(cols)`, `rel!fk_column(cols)`) in the API.
relations = []
for k in cons:
    if k["ctype"] != "f":
        continue
    m = re.fullmatch(r"FOREIGN KEY \((.*?)\) REFERENCES (?:public\.)?(?:auth\.)?(\w+)\((.*?)\)(?: .*)?", k["def"], re.S)
    if m:
        relations.append({"name": k["name"], "table": k["t"], "cols": [c.strip() for c in m.group(1).split(",")],
                          "ref": "users" if "auth.users" in k["def"] else m.group(2), "refCols": [c.strip() for c in m.group(3).split(",")]})
(OUT.parent / "relations.json").write_text(json.dumps(relations, indent=1) + "\n")
OUT.write_text("\n".join(ddl) + "\n")
print(f"wrote {OUT.relative_to(Path.cwd()) if OUT.is_relative_to(Path.cwd()) else OUT}: {len(tables)} tables, {sum(1 for l in ddl if l.startswith('CREATE') and 'INDEX' in l)} indexes")
print(f"money columns as integer satang ({len(money)}): " + "; ".join(money))
print("\n".join(["NOT TRANSLATED / DECISIONS NEEDED:"] + [f"  - {r}" for r in report]))
