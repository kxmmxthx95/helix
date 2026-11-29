#!/usr/bin/env python3
"""Which table operations / rpc calls in src/ the worker cannot serve yet (src/lib/workerApi.json). Static scan, no network.

    python3 scripts/client-coverage.py
"""
import json, re, sys
from collections import defaultdict
from pathlib import Path

root = Path(__file__).resolve().parent.parent
api = json.loads((root / "src/lib/workerApi.json").read_text())
read, write, rpc, fns = set(api["read"]), set(api["write"]), set(api["rpc"]), set(api["fn"])
missing = defaultdict(set)  # (kind, name) -> files
total = defaultdict(int)
for f in sorted((root / "src").rglob("*.ts*")):
    if f.name.endswith(".test.ts") or f.name.endswith(".test.tsx") or f.name == "database.types.ts":
        continue
    s = f.read_text()
    for m in re.finditer(r"(?<!storage)\.from\(\s*[\"'](\w+)[\"']\s*\)\s*\.(select|insert|update|upsert|delete)\b", s):
        t, op = m[1], m[2]
        total[op] += 1
        if t not in (read if op == "select" else write):
            missing[(op, t)].add(f.relative_to(root).as_posix())
    for m in re.finditer(r"\.rpc\(\s*[\"'](\w+)[\"']", s):
        total["rpc"] += 1
        if m[1] not in rpc:
            missing[("rpc", m[1])].add(f.relative_to(root).as_posix())
    for m in re.finditer(r"functions\.invoke\(\s*[\"']([\w-]+)[\"']", s):
        total["fn"] += 1
        if m[1] not in fns:
            missing[("fn", m[1])].add(f.relative_to(root).as_posix())
print("call sites:", dict(total))
for (kind, name), files in sorted(missing.items()):
    print(f"  {kind:7} {name:40} {', '.join(sorted(files))[:110]}")
print(f"{len(missing)} distinct operations the worker cannot serve yet")
sys.exit(1 if missing else 0)
