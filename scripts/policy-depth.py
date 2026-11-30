#!/usr/bin/env python3
"""D1 refuses an expression tree deeper than 100 ("Expression tree is too large"); local SQLite allows 1000, so tests never see it.
Builds the worker's real SELECT/WRITE conditions (the OR of a table's policies) against worker/d1/schema.sql with the limit at 80 (margin for the
API's own filters) and fails on any that overflows.   python3 scripts/policy-depth.py   (needs the sqlite3 CLI)"""
import json, os, re, subprocess, sys, tempfile
from pathlib import Path
D1 = Path(__file__).resolve().parent.parent / "worker" / "d1"
LIMIT = 80
P = json.loads((D1 / "policies.json").read_text())
db = tempfile.mktemp(suffix=".db")
subprocess.run(["sqlite3", db], input=(D1 / "schema.sql").read_text(), text=True, check=True, capture_output=True)
lines, name_at = [f".limit expr_depth {LIMIT}"], {}
for t, kinds in P.items():
    for k, entries in kinds.items():
        if k == "untranslated" or not entries: continue
        cond = " OR ".join("(" + e["sql"] + ")" for e in entries).replace("__UID__", "'u'").replace("__SID__", "NULL")
        name_at[len(lines) + 2] = f"{t}.{k}"  # 1-based line of the EXPLAIN statement
        lines += [f".print @@{t}.{k}", f"EXPLAIN SELECT 1 FROM {t} AS __row WHERE {cond};"]
out = subprocess.run(["sqlite3", db], input="\n".join(lines) + "\n", text=True, capture_output=True)
os.unlink(db)
bad = [name_at.get(int(m.group(1)), "?") for m in re.finditer(r"near line (\d+): .*too large", out.stderr)]
print("policy depth: " + (f"{len(bad)} over {LIMIT}: {bad}" if bad else f"all within {LIMIT}"))
sys.exit(1 if bad else 0)
