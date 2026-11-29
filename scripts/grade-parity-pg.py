#!/usr/bin/env python3
"""Grading parity, Postgres side: re-run grade_exam_attempt() on real submitted attempts (rolled back) and record what it computes.

    python3 scripts/grade-parity-pg.py out.json     # then: GRADE_PARITY=out.json SHADOW_DB=<sqlite> npx vitest run src/rpc/grade-parity.test.ts
"""
import json, subprocess, sys
from pathlib import Path

def sql(q=None, file=None):
    for _ in range(3):
        p = subprocess.run(["supabase", "db", "query", "--linked"] + (["-f", file] if file else [q]), capture_output=True, text=True, stdin=subprocess.DEVNULL)
        t = p.stdout + p.stderr
        if file and "RESULT" in t: return t
        if not file:
            try: return json.loads(t[t.index("{"): t.rindex("}") + 1])["rows"]
            except Exception: pass
    sys.exit("query failed: " + t[:300])

ids = [r["id"] for r in sql("select id from exam_attempts where status='submitted' and not is_manual order by md5(id::text) limit 300")]
body = ["do $t$ declare out text := ''; i uuid; begin", "  set local statement_timeout = '200s';"]
for a in ids:
    body += ["  begin", f"    perform grade_exam_attempt('{a}');",
             f"    out := out || (select jsonb_build_object('id', '{a}', 'score', (select score from exam_attempts where id='{a}'), 'answers', coalesce((select jsonb_agg(jsonb_build_object('q', question_id, 'ok', is_correct, 'p', points_awarded) order by question_id) from exam_attempt_answers where attempt_id='{a}'), '[]'::jsonb))::text) || chr(10);",
             "    raise exception using errcode = 'XROLL';", "  exception when sqlstate 'XROLL' then null; end;"]
body += ["  raise exception E'RESULT\\n%', out; end $t$;"]
Path("/tmp/grade-parity.sql").write_text("\n".join(body))
t = sql(file="/tmp/grade-parity.sql")
raw = t[t.index("RESULT") + 6:].replace("\\n", "\n").replace("\\", "")
rows = []
for line in raw.split("\n"):
    line = line.strip().strip('"')
    if line.startswith("{"):
        try: rows.append(json.loads(line))
        except Exception: pass
Path(sys.argv[1]).write_text(json.dumps(rows))
print(len(ids), "attempts asked,", len(rows), "graded")
