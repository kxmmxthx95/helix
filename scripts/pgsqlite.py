#!/usr/bin/env python3
"""Shared core of the Postgres -> SQLite translators (policies, trigger bodies): helper-function inlining, scope-safe renaming,
Postgres-isms. Importing it reads the SQL-language functions from the linked project (read-only)."""
from __future__ import annotations

import json, re, subprocess, sys
from collections import defaultdict
from pathlib import Path

import sqlglot
from sqlglot import exp

problems: list[str] = []


def q(sql):
    p = subprocess.run(["supabase", "db", "query", "--linked", sql], capture_output=True, text=True, stdin=subprocess.DEVNULL)
    t = p.stdout + p.stderr
    try:
        return json.loads(t[t.index("{"): t.rindex("}") + 1])["rows"]
    except Exception:
        sys.exit(f"query failed:\n{t[:600]}")


functions = q("""select p.proname n, l.lanname lang, pg_get_function_arguments(p.oid) args, pg_get_function_result(p.oid) res, p.prosrc src
  from pg_proc p join pg_language l on l.oid=p.prolang where p.pronamespace='public'::regnamespace and p.prokind='f'""")
fn = {f["n"]: f for f in functions if f["lang"] == "sql"}
fn_other = {f["n"] for f in functions if f["lang"] != "sql"}

TZ_BKK = "date('now','+7 hours')"
BUILTIN = {"coalesce", "exists", "lower", "upper", "length", "trim", "date", "strftime", "datetime", "abs", "min", "max", "count", "sum", "nullif", "json_each", "json_array_length", "substr", "ifnull", "julianday", "cast", "like", "glob", "typeof", "round", "replace", "instr", "random", "date_trunc", "extract", "row_number"}


def pre(text: str) -> str:
    """Text-level swaps for things the parser would treat as ordinary names."""
    text = re.sub(r"auth\.jwt\(\)\s*->>\s*'session_id'", "__SID__", text)
    text = re.sub(r"auth\.uid\(\)", "__UID__", text)
    # JOIN LATERAL (a student's newest classroom enrollment) has no SQLite form: same row via a correlated LIMIT 1 on the (student_id, ..., created_at DESC) index.
    # Not a ROW_NUMBER() derived table: SQLite re-runs that over every enrollment for every policy row it checks.
    text = re.sub(
        r"join\s+lateral\s*\(\s*select\s+classroom_id(?:\s*,\s*academic_year)?\s+from\s+student_classroom_enrollments\s+sce\s+where\s+sce\.student_id\s*=\s*(\w+)\.id\s+order\s+by\s+sce\.created_at\s+desc\s+limit\s+1\s*\)\s*cur\s+on\s+true",
        r"join student_classroom_enrollments cur on cur.id = (select sce.id from student_classroom_enrollments sce where sce.student_id = \1.id order by sce.created_at desc limit 1)",
        text,
        flags=re.I,
    )
    return text


def parse_expr(text: str) -> exp.Expression:
    return sqlglot.parse_one(f"SELECT 1 WHERE {pre(text)}", read="postgres").args["where"].this


def params_of(f) -> list[str]:
    out = []
    for a in [x.strip() for x in f["args"].split(",") if x.strip()]:
        out.append(re.sub(r"^(IN |OUT |INOUT |VARIADIC )", "", a).split()[0])
    return out


_uid = [0]
OUTER = "__row"  # alias of the queried table in the API (worker/src/api/compile.ts)


def _sources(select: exp.Select):
    f = select.args.get("from_") or select.args.get("from")
    out = [f.this] if f is not None and f.this is not None else []
    out += [j.this for j in (select.args.get("joins") or []) if j.this is not None]
    return out


def rename(node: exp.Expression, env: dict, fresh: bool) -> None:
    """Scope-aware walk. fresh=True gives every table/derived table in the tree a unique alias (so an inlined helper body can never
    capture a name from the policy that calls it); fresh=False only remaps references to the outer table (env) and leaves shadowed names alone."""
    if isinstance(node, exp.Select):
        env = dict(env)
        for src in _sources(node):
            old = src.alias_or_name if isinstance(src, exp.Table) else (src.alias if isinstance(src, exp.Subquery) else "")
            if not old:
                continue
            if fresh:
                _uid[0] += 1
                new = f"{old}__h{_uid[0]}"
                src.set("alias", exp.TableAlias(this=exp.to_identifier(new)))
                env[old] = new
            else:
                env.pop(old, None)
    if isinstance(node, exp.Column) and node.table and node.table in env:
        node.set("table", exp.to_identifier(env[node.table]))
    for child in list(node.iter_expressions()):
        rename(child, env, fresh)


def scope_for(n: exp.Expression, default: str) -> str | None:
    """Table (or alias) that a bare column in `n` belongs to: the nearest enclosing SELECT's only FROM table, else the policy table."""
    a = n.parent
    while a is not None:
        if isinstance(a, exp.Select) and a.args.get("from_") or isinstance(a, exp.Select) and a.args.get("from"):
            tabs = list(a.find_all(exp.Table))
            direct = [t for t in tabs if t.parent is a.args.get("from_") or t.parent is a.args.get("from") or isinstance(t.parent, exp.From)]
            if a.args.get("joins") or len(direct) != 1:
                return None
            return direct[0].alias_or_name
        a = a.parent
    return default


def qualify(arg: exp.Expression, scope: str | None, who: str) -> exp.Expression:
    def inside_select(c):  # a bare column of a subquery inside the argument belongs to that subquery's own FROM
        p = c.parent
        while p is not None:
            if isinstance(p, exp.Select):
                return True
            p = p.parent
        return False

    def f(c):
        if isinstance(c, exp.Column) and not c.table and c.name not in ("__UID__", "__SID__") and not inside_select(c):
            if scope:
                return exp.column(c.name, table=scope)
            problems.append(f"bare column '{c.name}' passed to {who}() with no single table in scope")
        return c
    return arg.transform(f)


def inline(node: exp.Expression, default_scope: str, depth=0) -> exp.Expression:
    """Replace calls of SQL-language helpers by scalar subqueries built from their bodies."""
    if depth > 12:
        problems.append("inline depth exceeded (recursive helper?)")
        return node

    def rewrite(n):
        # `FROM set_returning_helper(args) alias` -> a derived table built from the helper's body (columns named as in RETURNS TABLE)
        if isinstance(n, exp.Table) and isinstance(n.this, exp.Anonymous) and n.this.name.lower() in fn and fn[n.this.name.lower()]["res"].lower().startswith("table"):
            name = n.this.name.lower()
            f = fn[name]
            cols = [c.strip().split()[0] for c in re.search(r"\((.*)\)", f["res"], re.S).group(1).split(",")]
            body = sqlglot.parse_one(pre(f["src"]).strip().rstrip(";"), read="postgres")
            rename(body, {}, fresh=True)
            sc = scope_for(n, default_scope)
            args = [qualify(inline(a, default_scope, depth + 1), sc, name) for a in n.this.expressions]
            mapping = {nm: a for nm, a in zip(params_of(f), args)}
            body = body.transform(lambda c: mapping[c.name].copy() if isinstance(c, exp.Column) and not c.table and c.name in mapping else c)
            first = body
            while isinstance(first, exp.Union):
                first = first.this
            first.set("expressions", [exp.alias_(e.copy(), cols[i]) for i, e in enumerate(first.expressions)])
            return exp.Subquery(this=inline(body, default_scope, depth + 1), alias=n.args.get("alias"))
        if isinstance(n, (exp.Anonymous, exp.Func)):
            name = (n.name or "").lower() if isinstance(n, exp.Anonymous) else n.sql_name().lower()
            args = list(n.expressions) if isinstance(n, exp.Anonymous) else [a for a in n.args.values() if isinstance(a, exp.Expression)]
            if isinstance(n, exp.Anonymous) and name in fn:
                f = fn[name]
                if f["res"].lower().startswith(("table", "setof")):
                    problems.append(f"set-returning helper not inlined: {name}")
                    return n
                body = sqlglot.parse_one(pre(f["src"]).strip().rstrip(";"), read="postgres")
                rename(body, {}, fresh=True)
                names = params_of(f)
                sc = scope_for(n, default_scope)
                args = [qualify(inline(a, default_scope, depth + 1), sc, name) for a in args]
                mapping = {nm: a for nm, a in zip(names, args)}

                def sub(c):
                    if isinstance(c, exp.Column) and not c.table and c.name in mapping:
                        return mapping[c.name].copy()
                    if isinstance(c, exp.Parameter) and c.name.isdigit() and int(c.name) <= len(args):  # $1
                        return args[int(c.name) - 1].copy()
                    return c
                body = body.transform(sub)
                return exp.Subquery(this=inline(body, default_scope, depth + 1))
            if isinstance(n, exp.Anonymous) and name in fn_other:
                problems.append(f"plpgsql helper (cannot inline): {name}")
        return n

    return node.transform(rewrite)


_COLS = json.loads((Path(__file__).resolve().parent.parent / "worker" / "d1" / "columns.json").read_text())
DATE_COLS = {c["col"] for cols in _COLS.values() for c in cols if c["kind"] == "date"}


TS_FMT = "%Y-%m-%dT%H:%M:%fZ"


def _interval_mod(n):
    """SQLite modifier ('300 seconds', '3 minutes') for an interval operand, or None."""
    n = _strip_parens(n)
    if isinstance(n, exp.Cast) and n.to.sql().upper() == "INTERVAL" and isinstance(n.this, exp.Literal):
        txt = n.this.name
    elif isinstance(n, exp.Interval) and isinstance(n.this, exp.Literal) and n.args.get("unit"):
        txt = f"{n.this.name} {n.args['unit'].name}"
    else:
        return None
    if m := re.fullmatch(r"(\d+):(\d\d):(\d\d)", txt.strip()):
        return f"{int(m[1]) * 3600 + int(m[2]) * 60 + int(m[3])} seconds"
    if m := re.fullmatch(r"(\d+)\s*(second|minute|hour|day)s?", txt.strip(), re.I):
        return f"{m[1]} {m[2].lower()}s"
    return None


def _is_date(n) -> bool:
    n = _strip_parens(n)
    if isinstance(n, exp.Column):
        return n.name in DATE_COLS
    return isinstance(n, exp.Anonymous) and n.name.lower() == "date" or isinstance(n, exp.CurrentDate)


def _strip_parens(n):
    while isinstance(n, exp.Paren):
        n = n.this
    return n


def to_sqlite(node: exp.Expression) -> exp.Expression:
    def t(n):
        # x = ANY(ARRAY[..]) -> IN (..);  x <> ALL(ARRAY[..]) -> NOT IN (..)   (sqlglot parses ANY as Any but ALL as a plain function)
        if isinstance(n, exp.EQ) and isinstance(n.right, exp.Any) and isinstance(n.right.this, (exp.Array, exp.Tuple)):
            return exp.In(this=n.left, expressions=list(n.right.this.expressions))
        if isinstance(n, exp.NEQ) and isinstance(n.right, exp.Anonymous) and n.right.name.upper() == "ALL" and n.right.expressions and isinstance(n.right.expressions[0], exp.Array):
            return exp.Not(this=exp.In(this=n.left, expressions=list(n.right.expressions[0].expressions)))
        # now() AT TIME ZONE 'Asia/Bangkok'  (optionally ::date)
        if isinstance(n, exp.AtTimeZone):
            return sqlglot.parse_one("datetime('now','+7 hours')", read="sqlite")
        if isinstance(n, exp.Cast):
            to = n.to.sql().upper()
            inner = _strip_parens(n.this)
            if to == "DATE":
                if isinstance(inner, exp.AtTimeZone):
                    return sqlglot.parse_one("date('now','+7 hours')", read="sqlite")
                return exp.Anonymous(this="date", expressions=[inner])
            if to.split("(")[0] in ("NUMERIC", "DECIMAL", "FLOAT", "DOUBLE", "DOUBLE PRECISION", "REAL") and not isinstance(inner, exp.Literal):
                return exp.Paren(this=exp.Mul(this=n.this, expression=exp.Literal.number("1.0")))  # keeps `count(*)::numeric / count(*)` a real division
            return n.this  # uuid/text/enum/int/numeric casts: SQLite is dynamically typed
        if isinstance(n, exp.CurrentTimestamp) or (isinstance(n, exp.Anonymous) and n.name.lower() == "now"):
            # built by hand: sqlglot re-reads strftime(..,'now') as CURRENT_TIMESTAMP AT TIME ZONE 'UTC', which the rule above turned into +7 hours
            return exp.Anonymous(this="strftime", expressions=[exp.Literal.string(TS_FMT), exp.Literal.string("now")])
        if isinstance(n, exp.CurrentDate):
            return exp.Anonymous(this="date", expressions=[exp.Literal.string("now")])
        # timestamp +/- interval ('00:05:00'::interval, interval '3 minutes'): stored timestamps are 'YYYY-MM-DDTHH:MM:SS.fffZ' text, so the result must be in that format too
        if isinstance(n, (exp.Add, exp.Sub)) and not _is_date(n.this) and (mod := _interval_mod(n.expression)):
            return exp.Anonymous(this="strftime", expressions=[exp.Literal.string(TS_FMT), n.this, exp.Literal.string(("+" if isinstance(n, exp.Add) else "-") + mod)])
        # date - date is a number of days in Postgres; dates are text here
        if isinstance(n, exp.Sub) and _is_date(n.this) and _is_date(n.expression):
            return sqlglot.parse_one(f"CAST(julianday({n.this.sql(dialect='sqlite')}) - julianday({n.expression.sql(dialect='sqlite')}) AS INTEGER)", read="sqlite")
        if isinstance(n, (exp.Add, exp.Sub)) and _is_date(n.this) and isinstance(_strip_parens(n.expression), exp.Literal) and not _strip_parens(n.expression).is_string:
            sign = "+" if isinstance(n, exp.Add) else "-"
            return sqlglot.parse_one(f"date({n.this.sql(dialect='sqlite')}, '{sign}{_strip_parens(n.expression).name} days')", read="sqlite")
        if isinstance(n, exp.Extract):
            unit, src = str(n.this.name).upper(), n.expression
            if unit == "ISODOW":
                return sqlglot.parse_one(f"((CAST(strftime('%w', {src.sql(dialect='sqlite')}) AS INTEGER) + 6) % 7 + 1)", read="sqlite")
            if unit == "DOW":
                return sqlglot.parse_one(f"CAST(strftime('%w', {src.sql(dialect='sqlite')}) AS INTEGER)", read="sqlite")
            if unit == "YEAR":
                return sqlglot.parse_one(f"CAST(strftime('%Y', {src.sql(dialect='sqlite')}) AS INTEGER)", read="sqlite")
            problems.append(f"EXTRACT({unit}) not translated")
        return n
    return node.transform(t)


def settle(node: exp.Expression) -> exp.Expression:
    for _ in range(6):
        nxt = to_sqlite(node)
        if nxt.sql() == node.sql():
            break
        node = nxt
    return node


def flatten(node: exp.Expression) -> exp.Expression:
    """`(SELECT <expr>)` with nothing else (what inlining a scalar helper leaves) -> `(<expr>)`. SQLite counts nested subqueries in an expression's depth and D1 caps it at 100:
    without this the exam-bank policies overflowed it (scripts/policy-depth.py guards it)."""
    def f(n):
        if isinstance(n, exp.Subquery) and isinstance(n.this, exp.Select) and not n.args.get("alias"):
            sel = n.this
            if len(sel.expressions) == 1 and not any(v for k, v in sel.args.items() if k != "expressions"):
                e = sel.expressions[0]
                return e if isinstance(e, (exp.Exists, exp.Paren, exp.Column, exp.Literal)) else exp.Paren(this=e)
        return n
    for _ in range(30):  # transform() does not revisit the children of a node it replaced: repeat until nothing changes
        nxt = node.transform(f)
        if nxt.sql() == node.sql():
            break
        node = nxt
    return node


def render(node: exp.Expression) -> str:
    return node.sql(dialect="sqlite")


def translate(text: str, ctx: str, table: str):
    try:
        parsed = parse_expr(text)
        rename(parsed, {table: OUTER}, fresh=False)
        e = flatten(settle(inline(parsed, OUTER)))
        s = render(e)
    except Exception as ex:  # parser limits: report, never guess
        problems.append(f"{ctx}: {type(ex).__name__}: {str(ex)[:120]}")
        return None
    for call in set(re.findall(r"\b([A-Za-z_][A-Za-z0-9_]*)\(", s)):
        if call.lower() not in BUILTIN and call.lower() not in ("in", "and", "or", "not", "select", "from", "where", "on", "as", "when", "then", "else", "case", "is"):
            problems.append(f"{ctx}: unknown function {call}() in output")
    if re.search(r"::|\bANY\(|\bARRAY\b|\bILIKE\b|\bAT TIME ZONE\b|->>|\binterval\b", s, re.I):
        problems.append(f"{ctx}: postgres syntax left over: {s[:140]}")
    return s


