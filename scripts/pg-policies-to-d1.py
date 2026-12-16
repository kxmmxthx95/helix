#!/usr/bin/env python3
"""Translates the live Postgres RLS policies (public schema) into SQLite predicates for the D1 API.

    pip install sqlglot            # build-time only
    python3 scripts/pg-policies-to-d1.py        # -> worker/d1/policies.json + a report of what could not be translated

Every policy of role `authenticated`/`public` is parsed with sqlglot, the SQL-language helper functions it calls (is_org_wide(),
auth_department(), can_write_exam_session(p_id) ...) are INLINED as scalar subqueries (recursively), Postgres-isms are rewritten
(ANY(ARRAY[..]) -> IN, casts dropped, now()/current_date, AT TIME ZONE 'Asia/Bangkok'), and `auth.uid()` / the JWT session id become the
tokens __UID__ / __SID__ that the worker binds per request. Nothing is hand-edited: correctness is checked by
scripts/rls-diff.py, which compares the rows each policy lets through in Postgres and in SQLite for real users.
Read-only against Postgres.
"""

import json
from collections import defaultdict
from pathlib import Path

from pgsqlite import problems, q, translate

OUT = Path(__file__).resolve().parent.parent / "worker" / "d1" / "policies.json"
policies = q("select tablename t, policyname p, cmd, roles::text r, qual, with_check from pg_policies where schemaname='public' order by 1,2")

tables: dict[str, dict] = defaultdict(lambda: {"select": [], "insert": [], "update_using": [], "update_check": [], "delete": []})
n_ok = n_bad = 0
for pol in policies:
    roles = pol["r"].strip("{}").split(",")
    if not ({"authenticated", "public"} & set(roles)):
        continue
    ctx = f"{pol['t']}.{pol['p']}"
    qual, chk, cmd = pol["qual"], pol["with_check"], pol["cmd"]
    using = translate(qual, ctx + " using", pol["t"]) if qual else None
    check = translate(chk, ctx + " check", pol["t"]) if chk else None
    if (qual and using is None) or (chk and check is None):
        n_bad += 1
        tables[pol["t"]].setdefault("untranslated", []).append(pol["p"])
        continue
    n_ok += 1
    t = tables[pol["t"]]
    entry = {"policy": pol["p"], "sql": None}
    if cmd in ("SELECT", "ALL") and using: t["select"].append({"policy": pol["p"], "sql": using})
    if cmd in ("DELETE", "ALL") and using: t["delete"].append({"policy": pol["p"], "sql": using})
    if cmd in ("UPDATE", "ALL"):
        if using: t["update_using"].append({"policy": pol["p"], "sql": using})
        if check or using: t["update_check"].append({"policy": pol["p"], "sql": check or using})
    if cmd in ("INSERT", "ALL"):
        if check or using: t["insert"].append({"policy": pol["p"], "sql": check or using})

# profile_directory is a view in Postgres (security definer, filters by auth.uid() itself): its WHERE becomes the select policy of the D1 view
pd = translate("(auth.uid() IS NOT NULL AND (id = auth.uid() OR (is_org_wide() OR (department_id IS NOT NULL AND department_id = auth_department())) AND (EXISTS (SELECT 1 FROM profile_roles r WHERE r.profile_id = profile_directory.id AND r.role <> 'student') OR NOT is_student())))", "profile_directory view", "profile_directory")
tables["profile_directory"]["select"].append({"policy": "profile_directory_view", "sql": pd})

vis = lambda t: " OR ".join(f"({p['sql']})" for p in tables[t]["select"])

# Only the answer-free views also admit questions listed in a practice session visible to the caller.
for v, base, key in (("exam_questions_for_attempt", "exam_questions", "id"), ("exam_question_choices_for_attempt", "exam_question_choices", "question_id")):
    tables[v]["select"] = [
        {"policy": f"{v}_via_{base}", "sql": vis(base)},
        {"policy": f"{v}_via_session_practice", "sql": f"__row.{key} IN (SELECT __row.question_id FROM exam_session_practice_questions AS __row WHERE {vis('exam_session_practice_questions')})"},
    ]

# resolved_grade_status: a plain view in Postgres, so the underlying tables' RLS applies to its three joined tables: the caller sees a row when they see the assignment, the student and the enrollment
tables["resolved_grade_status"]["select"].append({"policy": "resolved_grade_status_view", "sql": " AND ".join(
    f"({col} IN (SELECT __row.id FROM {t} AS __row WHERE {vis(t)}))" for col, t in (("teaching_assignment_id", "teaching_assignments"), ("student_id", "students"), ("enrollment_id", "student_classroom_enrollments")))})

# Cashiers add products from the POS menu: insert only (editing, hiding and photos stay with school-wide staff).
tables["pos_products"]["insert"].append({"policy": "pos_products_insert_cashier", "sql": "EXISTS(SELECT 1 FROM profile_roles AS profile_roles__cashier WHERE profile_id = __UID__ AND role = 'cashier')"})

OUT.write_text(json.dumps(tables, indent=1, ensure_ascii=False) + "\n")

# The same SQL helpers, callable from the RPC handlers: helpers.json = {name: {"args": n, "sql": "...'__A0__'..."}} where every '__A<i>__' is a bound argument
# (the handler swaps each for `?` and binds its value) and __UID__/__SID__ are the caller. Only functions whose arguments are all uuid/text/boolean qualify.
fns = q("""select p.proname n, pg_get_function_identity_arguments(p.oid) a, (select string_agg(format_type(t, null), ',') from unnest(p.proargtypes) t) types
  from pg_proc p where p.pronamespace='public'::regnamespace and p.prolang = (select oid from pg_language where lanname='sql') and p.prokind='f' order by 1""")
helpers = {}
for f in fns:
    types = [t for t in (f["types"] or "").split(",") if t]
    if any(t not in ("uuid", "text", "boolean") for t in types):
        continue
    call = f"{f['n']}({', '.join(f'{chr(39)}__A{i}__{chr(39)}::{t}' if t != 'boolean' else 'true' for i, t in enumerate(types))})"
    sql = translate(call, f"helper {f['n']}", None)
    if sql:
        helpers[f["n"]] = {"args": len(types), "sql": sql}
(OUT.parent / "helpers.json").write_text(json.dumps(helpers, indent=1, ensure_ascii=False) + "\n")
print(f"helpers.json: {len(helpers)} SQL helpers")
print(f"wrote {OUT.name}: {n_ok} policies translated, {n_bad} NOT translated, {len(tables)} tables")
seen = set()
for p in problems:
    if p not in seen:
        seen.add(p)
        print("  -", p)
