#!/usr/bin/env python3
"""Translates Postgres BEFORE triggers that only validate (plpgsql `if … then raise exception … end if`) into SQLite triggers.

    python3 scripts/pg-validation-triggers-to-d1.py     # -> worker/d1/triggers-validate.sql + a report of what could not be translated

Supported plpgsql subset: `declare` with initialisers, `select … into`, `:=`, `if/elsif/else`, `raise exception 'msg'`, `return new|old`, FOUND,
tg_op (folded per event), `current_setting('app.x', true)` (read from `_ctx.settings`), auth.uid() (from `_ctx.uid`), SQL helper functions
(inlined as in the policies), `daterange(a,b,'[]') && daterange(c,d,'[]')`. Every `raise` becomes `SELECT RAISE(ABORT, 'msg') WHERE <path condition>`
(SQLite cannot format arguments into the message: `%` placeholders are dropped). Anything else (loops, PERFORM, record variables,
writes) is reported and left for a hand port. Load the output AFTER the data import, like triggers.sql. Verify with scripts/trigger-fuzz.py.
Read-only against Postgres.
"""
from __future__ import annotations

import json, re, sqlite3, sys
from pathlib import Path

from pgsqlite import exp, fn, functions, inline, pre, problems, q, settle, sqlglot
from sqlglot.optimizer.simplify import simplify

D1 = Path(__file__).resolve().parent.parent / "worker" / "d1"
manifest = json.loads((D1 / "columns.json").read_text())
FUNCS = {f["n"]: f for f in functions}


class Unsupported(Exception):
    pass


# ---------------------------------------------------------------- plpgsql lexer / parser
TOKEN = re.compile(r"""\s+|--[^\n]*|/\*.*?\*/|'(?:[^']|'')*'|[A-Za-z_][A-Za-z_0-9.]*|\d+(?:\.\d+)?|:=|<>|<=|>=|!=|\|\||::|&&|[^\sA-Za-z_0-9]""", re.S)


def lex(src: str):
    out = []
    for m in TOKEN.finditer(src):
        t = m.group(0)
        if t.isspace() or t.startswith("--") or t.startswith("/*"):
            continue
        out.append((t, m.start(), m.end()))
    return out


class P:
    def __init__(self, src):
        self.src, self.t, self.i = src, lex(src), 0

    def peek(self, k=0):
        return self.t[self.i + k][0].lower() if self.i + k < len(self.t) else None

    def next(self):
        tok = self.t[self.i]
        self.i += 1
        return tok

    def take_until(self, stop: set[str]):
        """Text up to (not including) a top-level stop keyword/symbol."""
        depth, start, first = 0, None, self.i
        while self.i < len(self.t):
            w = self.t[self.i][0].lower()
            if depth == 0 and w in stop:
                break
            if w == "(":
                depth += 1
            elif w == ")":
                depth -= 1
            self.i += 1
        if self.i >= len(self.t):
            raise Unsupported(f"unterminated statement near '{self.src[self.t[first][1]:][:40]}'")
        return self.src[self.t[first][1]:self.t[self.i - 1][2]] if self.i > first else ""

    def stmts(self, stop: set[str]):
        out = []
        while self.peek() is not None and self.peek() not in stop:
            out.append(self.stmt())
        return out

    def stmt(self):
        w = self.peek()
        if w == "if":
            return self.if_()
        if w == "raise":
            self.next()
            level = self.next()[0].lower()
            if level != "exception":
                self.take_until({";"}); self.next()
                return ("noop",)
            m = self.next()
            if not m[0].startswith("'"):
                raise Unsupported("raise exception using …")
            self.take_until({";"}); self.next()
            return ("raise", m[0][1:-1].replace("''", "'"))
        if w == "return":
            self.next(); self.take_until({";"}); self.next()
            return ("return",)
        if w == "null":
            self.next(); self.next()
            return ("noop",)
        if w == "select":
            self.next()
            body = self.take_until({";"}); self.next()
            return ("select", body)
        if w in ("perform", "for", "loop", "while", "case", "foreach", "execute", "insert", "update", "delete", "declare", "begin", "open", "fetch", "get", "with"):
            raise Unsupported(f"{w}")
        if self.peek(1) == ":=":
            var = self.next()[0].lower(); self.next()
            body = self.take_until({";"}); self.next()
            return ("assign", var, body)
        raise Unsupported(f"statement starting with '{w}'")

    def if_(self):
        self.next()  # if
        branches, other = [], None
        cond = self.take_until({"then"}); self.next()
        body = self.stmts({"elsif", "else", "end"})
        branches.append((cond, body))
        while self.peek() == "elsif":
            self.next()
            cond = self.take_until({"then"}); self.next()
            branches.append((cond, self.stmts({"elsif", "else", "end"})))
        if self.peek() == "else":
            self.next()
            other = self.stmts({"end"})
        self.next(); self.next(); self.next()  # end if ;
        return ("if", branches, other)


def parse_function(src: str):
    p = P(src)
    decls: list[tuple[str, str | None]] = []
    if p.peek() == "declare":
        p.next()
        while p.peek() != "begin":
            name = p.next()[0].lower()
            text = p.take_until({";"}); p.next()
            init = re.split(r":=|\bdefault\b", text, maxsplit=1, flags=re.I)
            decls.append((name, init[1].strip() if len(init) > 1 else None))
            if "%rowtype" in text.lower():
                decls[-1] = (name, "__RECORD__")
            elif re.match(r"^[a-z_]+$", text.strip()) and decls[-1][1] is None and text.strip().lower() not in ("int", "integer", "text", "uuid", "boolean", "bigint", "date", "timestamp", "numeric", "smallint", "timestamptz"):
                decls[-1] = (name, "__RECORD__")  # a table row type, e.g. `rec schedule_entries`
    if p.peek() != "begin":
        raise Unsupported("no begin")
    p.next()
    body = p.stmts({"end"})
    return decls, body


# ---------------------------------------------------------------- translation
def parse_cond(text: str) -> exp.Expression:
    text = pre(text)
    text = re.sub(r"daterange\(\s*([\w.]+)\s*,\s*([\w.]+)\s*,\s*'\[\]'\s*\)\s*&&\s*daterange\(\s*([\w.]+)\s*,\s*([\w.]+)\s*,\s*'\[\]'\s*\)", r"(\1 <= \4 AND \3 <= \2)", text, flags=re.I)
    text = re.sub(r"current_setting\(\s*'([\w.]+)'\s*(?:,\s*true\s*)?\)", lambda m: "__SETTING_" + m.group(1).replace(".", "QQDOTQQ") + "__", text, flags=re.I)
    # (a, b) IS DISTINCT FROM (c, d)  ->  a IS NOT c OR b IS NOT d   (and the NOT form)
    def rowcmp(m):
        a, b = [x.strip() for x in m.group(1).split(",")], [x.strip() for x in m.group(3).split(",")]
        if len(a) != len(b):
            return m.group(0)
        op = " OR " if "not" not in m.group(2).lower() else " AND "
        cmp_ = " IS NOT " if "not" not in m.group(2).lower() else " IS "
        return "(" + op.join(f"{x}{cmp_}{y}" for x, y in zip(a, b)) + ")"
    text = re.sub(r"\(([\w.]+(?:\s*,\s*[\w.]+)+)\)\s+(is\s+(?:not\s+)?distinct\s+from)\s+\(([\w.]+(?:\s*,\s*[\w.]+)+)\)", rowcmp, text, flags=re.I)
    text = re.sub(r"starts_with\(\s*([^,()]+?)\s*,\s*([^()]+?)\s*\)", r"(substr(\1, 1, length(\2)) = \2)", text, flags=re.I)
    text = re.sub(r"\btime\s+'([\d:]+)'", r"'\1'", text, flags=re.I)
    # `x::time` -> the HH:MM text of x (a plain cast leaves the full datetime, which then compares wrongly against '08:00')
    text = re.sub(r"\b(\w+)::time\b", r"strftime('%H:%M', \1)", text, flags=re.I)
    return sqlglot.parse_one(f"SELECT 1 WHERE {text}", read="postgres").args["where"].this


def subst(node: exp.Expression, env: dict) -> exp.Expression:
    def f(n):
        if isinstance(n, exp.Column) and not n.table and n.name.lower() in env:
            v = env[n.name.lower()]
            if v is None:
                return exp.Null()
            return exp.Paren(this=v.copy())
        if isinstance(n, exp.Column) and n.table and n.table.lower() in env:
            v = env[n.table.lower()]
            if v is RECORD or v is None:
                raise Unsupported(f"record variable {n.table} read before it is assigned")
            if v[0] == "newold":  # rec := coalesce(new, old): NEW when there is one, else OLD (folded per event in walk())
                return exp.column(n.name, table=v[1])
            if v[0] == "sel":  # select * into rec from …: each field is a scalar subquery of that select
                one = v[1].copy()
                one.set("expressions", [exp.column(n.name)])
                one.set("limit", exp.Limit(expression=exp.Literal.number(1)))
                return exp.Subquery(this=one)
        return n
    return node.transform(f)


RECORD = object()
TRUE, FALSE = exp.true(), exp.false()


def T(e: exp.Expression) -> exp.Expression:
    """plpgsql `if` treats NULL as false."""
    return exp.Coalesce(this=exp.Paren(this=e.copy()), expressions=[exp.false()])


def conj(*es):
    es = [e for e in es if e is not None]
    out = None
    for e in es:
        out = e if out is None else exp.And(this=exp.Paren(this=out), expression=exp.Paren(this=e))
    return out


def terminates(stmts) -> bool:
    return bool(stmts) and stmts[-1][0] in ("return", "raise")


def walk(stmts, env, guard, rules, op):
    """Appends (guard, message) for every raise reachable under `guard`; returns the guard of what falls through."""
    for st in stmts:
        k = st[0]
        if k == "noop":
            continue
        if k == "assign":
            if re.sub(r"\s", "", st[2].lower()) == "coalesce(new,old)":
                env[st[1]] = ("newold", "OLD" if op == "DELETE" else "NEW")
            else:
                env[st[1]] = subst(parse_cond(st[2]), env)
        elif k == "select":
            body = st[1]
            m = re.search(r"\binto\b\s+([\w\s,]+?)\s+(?=from\b|where\b|$)", body, flags=re.I)
            if not m:
                raise Unsupported("select without into")
            vars_ = [v.strip().lower() for v in m.group(1).split(",")]
            sel = re.sub(r"\binto\b\s+[\w\s,]+?\s+(?=from\b|where\b)", "", body, count=1, flags=re.I)
            tree = sqlglot.parse_one("SELECT " + pre(sel).replace("__SETTING", "__SETTING"), read="postgres")
            tree = subst(tree, env)
            projs = list(tree.expressions)
            if len(vars_) == 1 and len(projs) == 1 and isinstance(projs[0], exp.Star):
                env[vars_[0]] = ("sel", tree)
                probe = tree.copy()
                probe.set("expressions", [exp.Literal.number(1)])
                env["found"] = exp.Exists(this=probe)
                continue
            if len(projs) != len(vars_):
                raise Unsupported("select … into: column/variable count")
            for v, pj in zip(vars_, projs):
                one = tree.copy()
                one.set("expressions", [pj.copy()])
                one.set("limit", exp.Limit(expression=exp.Literal.number(1)))
                env[v] = exp.Subquery(this=one)
            probe = tree.copy()
            probe.set("expressions", [exp.Literal.number(1)])
            env["found"] = exp.Exists(this=probe)
        elif k == "raise":
            rules.append((guard, st[1]))
            return exp.false()  # nothing after a raise is reachable
        elif k == "return":
            return exp.false()
        elif k == "if":
            _, branches, other = st
            taken_before = None  # OR of earlier conditions
            exits = []
            for cond, body in branches:
                c = T(subst(parse_cond(cond), env))
                g = conj(guard, exp.Not(this=exp.Paren(this=taken_before)) if taken_before is not None else None, c)
                env2 = dict(env)
                after = walk(body, env2, g, rules, op)
                if terminates(body) or (after is not None and after == exp.false()):
                    exits.append(g)
                taken_before = c if taken_before is None else exp.Or(this=exp.Paren(this=taken_before), expression=exp.Paren(this=c))
            if other is not None:
                g = conj(guard, exp.Not(this=exp.Paren(this=taken_before)))
                env2 = dict(env)
                after = walk(other, env2, g, rules, op)
                if terminates(other):
                    exits.append(g)
            if exits:  # paths that returned/raised do not reach the following statements
                for e in exits:
                    guard = conj(guard, exp.Not(this=exp.Paren(this=e)))
        else:
            raise Unsupported(k)
        if guard == exp.false():
            break
    return guard


_KNOWN = {r[0].upper() for r in sqlite3.connect(":memory:").execute("pragma function_list")} | {"EXISTS", "IN", "AND", "OR", "NOT", "SELECT", "VALUES", "ON", "WHEN", "THEN", "ELSE", "CASE", "BEGIN", "ABORT", "RAISE", "FROM", "WHERE", "OF", "IS", "AS", "JOIN", "LIMIT", "BETWEEN", "LIKE", "END", "FILTER", "OVER", "PARTITION", "BY", "ORDER"}


def check_functions(sql: str):
    for f in set(re.findall(r"\b([A-Za-z_]\w*)\s*\(", re.sub(r"'(?:[^']|'')*'", "''", sql))):
        if f.upper() not in _KNOWN:
            raise Unsupported(f"function {f}() does not exist in SQLite")


def starts_with(n):
    if isinstance(n, exp.StartsWith):
        a, b = n.this.sql(dialect="sqlite"), n.expression.sql(dialect="sqlite")
        return sqlglot.parse_one(f"(substr({a}, 1, length({b})) = {b})", read="sqlite")
    return n


def finish(e: exp.Expression, table: str) -> str:
    e = settle(inline(e.transform(starts_with), "NEW")).transform(starts_with)
    s = e.sql(dialect="sqlite")
    s = s.replace("__UID__", "(SELECT uid FROM _ctx)").replace("__SID__", "(SELECT sid FROM _ctx)")
    s = re.sub(r"__SETTING_(\w+?)__", lambda m: "json_extract((SELECT settings FROM _ctx), '$.\"" + m.group(1).replace("QQDOTQQ", ".") + "\"')", s)
    s = re.sub(r"\bpublic\.", "", s)
    s = re.sub(r"\bBTRIM\(", "TRIM(", s, flags=re.I)
    s = re.sub(r"\bCHAR_LENGTH\(", "LENGTH(", s, flags=re.I)
    return s


def fold(e: exp.Expression, op: str) -> exp.Expression:
    def f(n):
        if isinstance(n, exp.Column) and not n.table and n.name.lower() == "tg_op":
            return exp.Literal.string(op)
        return n

    def coalesce_const(n):  # COALESCE(<TRUE|FALSE>, x) -> the constant (simplify() leaves it alone)
        if isinstance(n, exp.Coalesce):
            a = n.this
            while isinstance(a, exp.Paren):
                a = a.this
            if isinstance(a, exp.Boolean):
                return a
        return n

    e = simplify(e.transform(f))
    for _ in range(4):
        e = simplify(e.transform(coalesce_const))
    return e


def translate_trigger(trg: dict) -> tuple[list[str], str | None]:
    src = FUNCS[trg["fn"]]["src"]
    decls, body = parse_function(src)
    out = []
    why = None
    for op in trg["events"]:
        env: dict = {}
        for name, init in decls:
            env[name] = RECORD if init == "__RECORD__" else (subst(parse_cond(init), env) if init else None)
        rules: list[tuple[exp.Expression | None, str]] = []
        walk(body, env, None, rules, op)
        stmts = []
        for g, msg in rules:
            cond = fold(g, op) if g is not None else TRUE
            if cond == FALSE or cond.sql() in ("FALSE", "0"):
                continue
            sql = finish(cond, trg["table"])
            if re.search(r"\b(OLD)\b\.", sql, re.I) and op == "INSERT" or re.search(r"\b(NEW)\b\.", sql, re.I) and op == "DELETE":
                raise Unsupported(f"{op} trigger reads {'OLD' if op == 'INSERT' else 'NEW'}")
            if re.search(r"::|\bARRAY\b|\bILIKE\b|\bAT TIME ZONE\b|->>|\binterval\b|\bdaterange\b|\bnow_bkk\b", sql, re.I):
                raise Unsupported(f"leftover Postgres syntax: {sql[:80]}")
            check_functions(sql)
            stmts.append(f"SELECT RAISE(ABORT, '{msg.replace('%', '').replace('  ', ' ').strip().replace(chr(39), chr(39) * 2)}') WHERE {sql};")
        if not stmts:
            continue
        cols = f" OF {', '.join(trg['of'])}" if trg.get("of") and op == "UPDATE" else ""
        # not while a field-setting trigger is fixing the row it just wrote (Postgres fixes inside the same single write)
        when = " WHEN COALESCE((SELECT fixing FROM _ctx), 0) = 0"
        if trg.get("when"):
            w = finish(subst(parse_cond(trg["when"]), {}), trg["table"])
            when += f" AND ({w})"
        out.append(f"CREATE TRIGGER vt_{trg['name']}_{op[:3].lower()} BEFORE {op}{cols} ON {trg['table']} FOR EACH ROW{when} BEGIN {' '.join(stmts)} END;")
    return out, why


def main():
    rows = q("""select c.relname t, tg.tgname n, p.proname fn, pg_get_triggerdef(tg.oid) def, (tg.tgtype & 2)>0 before_
      from pg_trigger tg join pg_class c on c.oid=tg.tgrelid join pg_proc p on p.oid=tg.tgfoid
      where c.relnamespace='public'::regnamespace and not tg.tgisinternal and p.proname not in ('log_audit','touch_updated_at') order by 1,2""")
    ddl, done, failed = [], [], []
    # every generated trigger must load into a real SQLite with the real schema, or it goes to the hand-port list
    probe = sqlite3.connect(":memory:")
    probe.executescript((D1 / "schema.sql").read_text())
    probe.executescript((D1 / "triggers.sql").read_text())
    for r in rows:
        if not r["before_"] or r["t"] not in manifest:
            continue
        src = FUNCS[r["fn"]]["src"]
        if re.search(r"\binsert into\b|\bupdate\b\s+\w+\s+set|\bdelete from\b", src, re.I) or not re.search(r"raise exception", src, re.I):
            continue  # writes other tables, or does not validate: handled elsewhere
        # `new.x := …` assignments are ignored here (the raises come first); their half is hand-written in triggers-set.sql
        m = re.search(r"BEFORE (.*?) ON ", r["def"])
        evs = re.findall(r"INSERT|UPDATE|DELETE", m.group(1))
        of = re.search(r"UPDATE OF ([\w, ]+)", m.group(1))
        when = re.search(r"WHEN \((.*)\) EXECUTE", r["def"], re.S)
        trg = {"table": r["t"], "name": r["n"], "fn": r["fn"], "events": evs, "of": [c.strip() for c in of.group(1).split(",")] if of else None, "when": when.group(1) if when else None}
        try:
            sql, _ = translate_trigger(trg)
            for stmt in sql:
                try:
                    probe.executescript(stmt)
                except sqlite3.Error as e:
                    raise Unsupported(f"SQLite rejects the result: {e}")
            ddl += sql
            done.append(r["n"])
        except Unsupported as e:
            failed.append((r["n"], r["fn"], str(e)))
        except Exception as e:  # parser limits: report, never guess
            failed.append((r["n"], r["fn"], f"{type(e).__name__}: {str(e)[:100]}"))
    (D1 / "triggers-validate.sql").write_text("-- GENERATED by scripts/pg-validation-triggers-to-d1.py. Load AFTER triggers.sql and the data import.\n" + "\n".join(ddl) + "\n")
    (D1 / "triggers-validate.json").write_text(json.dumps({"translated": done, "manual": [{"trigger": a, "function": b, "why": c} for a, b, c in failed]}, indent=1, ensure_ascii=False) + "\n")
    print(f"translated {len(done)} validation triggers ({len(ddl)} SQLite triggers); {len(failed)} left for a hand port")
    for a, b, c in failed:
        print(f"  - {a} ({b}): {c}")
    for p_ in dict.fromkeys(problems):
        print("  ! " + p_)


if __name__ == "__main__":
    main()
