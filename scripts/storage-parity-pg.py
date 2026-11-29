#!/usr/bin/env python3
"""Storage permissions under real Postgres, as real users, rolled back: r2_authz for 11 buckets and the storage.objects policies of subject-documents / subject-covers.

    python3 scripts/storage-parity-pg.py out.json     # then: STORAGE_PARITY=out.json SHADOW_DB=<sqlite> npx vitest run src/storage/storage-parity.test.ts

Object names are real ones (storage.objects, doc_files) plus names built from real ids (own uid, topics, score items, students). Read-only for the live database.
"""
import json, random, re, subprocess, sys
from pathlib import Path

import os
random.seed(7)


def q(sql=None, file=None):
    p = subprocess.run(["supabase", "db", "query", "--linked"] + (["-f", file] if file else [sql]), capture_output=True, text=True, stdin=subprocess.DEVNULL)
    return p.stdout + p.stderr


def rows(sql):
    for _ in range(3):
        t = q(sql)
        try:
            return json.loads(t[t.index("{"): t.rindex("}") + 1])["rows"]
        except Exception:
            pass
    sys.exit("query failed: " + t[:300])


R2 = ["assignment-attachments", "assignment-submissions", "avatars", "banners", "card-slips", "employee-documents", "exam-question-images", "leave-attachments", "pos-products", "school-assets", "tuition-invoices"]
OPS = ["read", "write", "delete"]
names = {b: [r["name"] for r in rows(f"select name from storage.objects where bucket_id='{b}' order by md5(name) limit 10")] for b in R2 + ["subject-documents", "subject-covers"]}
names["subject-documents"] += [r["file_path"] for r in rows("select file_path from doc_files where file_path is not null order by md5(file_path) limit 25")]
names["subject-documents"] += [r["name"] for r in rows("select name from storage.objects where bucket_id='subject-documents' and name like 'tasks/%' limit 12")]

actors = []
actors += [("student", r["id"]) for r in rows("select profile_id id from students where profile_id is not null order by profile_id limit 2")]
actors += [("student_sec", r["id"]) for r in rows("select s.profile_id id from students s join departments d on d.id=s.department_id where s.profile_id is not null and d.code='SEC' order by s.profile_id limit 1")]
actors += [("teacher", r["id"]) for r in rows("select ta.teacher_id id from teaching_assignments ta where ta.teacher_id is not null group by 1 order by count(*) desc limit 3")]
for role in ("dept_head", "dept_director", "super_admin"):
    actors += [(role, r["id"]) for r in rows(f"select profile_id id from profile_roles where role='{role}' order by profile_id limit 1")]

FAKE = "00000000-0000-4000-8000-000000000001"
ids = {
    "topic": [r["id"] for r in rows("select id from doc_topics order by md5(id::text) limit 5")],
    "item": [r["id"] for r in rows("select id from score_items order by md5(id::text) limit 5")],
    "student": [r["id"] for r in rows("select id from students order by md5(id::text) limit 4")],
    "task": [r["id"] for r in rows("select id from doc_tasks order by md5(id::text) limit 3")],
    "question": [r["id"] for r in rows("select id from exam_questions order by md5(id::text) limit 4")],
}
for k in ids:
    ids[k] = ids[k] or [FAKE]  # nothing of that kind in production: still try the shape
ids["student"] = (ids["student"] * 4)[:4]
cases = []
for role, uid in actors:
    extra = {
        "avatars": [uid, "students/" + ids["student"][0], "other-" + ids["student"][0]],
        "banners": [uid, ids["student"][0]],
        "employee-documents": [f"{uid}/id.pdf", f"{ids['student'][0]}/id.pdf"],
        "leave-attachments": [f"{uid}/a.pdf", f"{ids['student'][1]}/a.pdf"],
        "card-slips": [f"{s}/slip.jpg" for s in ids["student"][:3]],
        "tuition-invoices": [f"{s}/t.pdf" for s in ids["student"][:3]],
        "assignment-attachments": [f"{i}/a.pdf" for i in ids["item"][:3]],
        "assignment-submissions": [f"{i}/{s}/a.pdf" for i in ids["item"][:2] for s in ids["student"][:2]],
        "exam-question-images": [f"{x}/img.png" for x in ids["question"]],
        "subject-documents": [f"{t}/new.pdf" for t in ids["topic"]] + [f"tasks/{t}/{uid}/new.pdf" for t in ids["task"]] + [f"tasks/{ids['task'][0]}/{ids['student'][0]}/x.pdf", "plain.pdf", "tasks/not-a-uuid/x/y.pdf"],
        "subject-covers": [f"lib/{ids['topic'][0]}", ids["topic"][0], "x"],
    }
    for b in R2 + ["subject-documents", "subject-covers"]:
        for n in dict.fromkeys(x for x in names[b] + extra.get(b, []) if x):
            for op in OPS:
                cases.append({"role": role, "uid": uid, "bucket": b, "path": n, "op": op})

pol = rows("select cmd, qual, with_check from pg_policies where schemaname='storage' and tablename='objects' and (qual ilike '%subject-documents%' or qual ilike '%subject-covers%' or with_check ilike '%subject-documents%' or with_check ilike '%subject-covers%')")
def expr(bucket, op):
    cmd = {"read": "SELECT", "write": "INSERT", "delete": "DELETE"}[op]
    parts = [f"({p['with_check'] if cmd == 'INSERT' else p['qual']})" for p in pol if p["cmd"] == cmd and bucket in ((p["qual"] or "") + (p["with_check"] or ""))]
    return " or ".join(parts) or "false"

lit = lambda s: "'" + s.replace("'", "''") + "'"
SHARD = [int(x) for x in os.environ.get("SHARD", "0/1").split("/")]  # SHARD=i/n: this process takes every n-th actor (run several in parallel, one output file each)
for n_, uid in enumerate(dict.fromkeys(a[1] for a in actors)):
    if n_ % SHARD[1] != SHARD[0]:
        continue
    mine = [(i, c) for i, c in enumerate(cases) if c["uid"] == uid]
    for ci in range(0, len(mine), 250):
        chunk = mine[ci: ci + 250]
        body = ["do $t$ declare out text := ''; r boolean; begin", "  set local statement_timeout = '110s';",
                f"  perform set_config('request.jwt.claims', json_build_object('sub', '{uid}', 'role', 'authenticated')::text, true); perform set_config('request.jwt.claim.sub', '{uid}', true);",
                "  set local role authenticated;"]
        for i, c in chunk:
            if c["bucket"] in R2:
                e = f"select r2_authz({lit(c['bucket'])}, {lit(c['path'])}, {lit(c['op'])})"
            else:
                e = f"select exists (select 1 from (select {lit(c['bucket'])}::text as bucket_id, {lit(c['path'])}::text as name) objects where {expr(c['bucket'], c['op'])})"
            body += ["  begin", f"    {e} into r;", f"    out := out || '{i}|' || coalesce(r::text, 'null') || chr(10);",
                     f"  exception when others then out := out || '{i}|E:' || sqlstate || chr(10); end;"]
        body += ["  reset role;", "  raise exception E'RESULT\\n%', out; end $t$;"]
        Path("/tmp/storage-parity.sql").write_text("\n".join(body))
        t = q(file="/tmp/storage-parity.sql")
        if "RESULT" not in t:
            sys.exit("batch failed: " + t[:300])
        for line in t[t.index("RESULT") + 6:].replace("\\n", "\n").replace("\\", "").split("\n"):
            m = re.match(r"^(\d+)\|(.*)$", line)
            if m:
                cases[int(m[1])]["want"] = m[2]
    print(uid[:8], len(mine), "cases", flush=True)
Path(sys.argv[1]).write_text(json.dumps([c for c in cases if "want" in c]))
print("DONE", sum("want" in c for c in cases), "of", len(cases))
