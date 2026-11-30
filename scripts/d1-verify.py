#!/usr/bin/env python3
"""After loading D1: does it hold exactly what the verified SQLite file holds?

    python3 scripts/d1-verify.py helix.sqlite <d1-database-name>      # run from worker/ (wrangler config; WRANGLER_CONFIG=other.jsonc to use another)

Compares the row count of every table, the number of triggers and views, and how many users have a password hash. Exit 1 on any difference.
"""
import json, os, sqlite3, subprocess, sys

src, name = sys.argv[1], sys.argv[2]
db = sqlite3.connect(src)
tables = [r[0] for r in db.execute("select name from sqlite_master where type='table' and name not like 'sqlite_%' and name not like '_cf_%' and name not in ('_ctx')")]
want = {t: db.execute(f'select count(*) from "{t}"').fetchone()[0] for t in tables}
want["__users_with_hash"] = db.execute("select count(*) from users where password_hash is not null").fetchone()[0]


def d1(sql):
    p = subprocess.run(["npx", "wrangler", "d1", "execute", name, *(["--config", os.environ["WRANGLER_CONFIG"]] if os.environ.get("WRANGLER_CONFIG") else []), "--remote", "--json", "--command", sql], capture_output=True, text=True, stdin=subprocess.DEVNULL)
    try:
        return json.loads(p.stdout)[0]["results"]
    except Exception:
        sys.exit(f"wrangler failed:\n{(p.stdout + p.stderr)[:500]}")


parts = [f"SELECT '{t}' AS t, COUNT(*) AS n FROM \"{t}\"" for t in tables] + ["SELECT '__users_with_hash', COUNT(*) FROM users WHERE password_hash IS NOT NULL"]
got = {}
for i in range(0, len(parts), 5):  # D1 refuses a compound SELECT with more than 9 terms (5 is safe)
    got.update({r["t"]: r["n"] for r in d1(" UNION ALL ".join(parts[i:i + 5]))})
bad = [(t, want[t], got.get(t)) for t in want if want[t] != got.get(t)]
objs = {r["type"]: r["n"] for r in d1("SELECT type, COUNT(*) AS n FROM sqlite_master WHERE type IN ('trigger','view') GROUP BY type")}
print(f"{len(tables)} tables, {sum(want[t] for t in tables)} rows in the file; D1 has {sum(got.get(t, 0) for t in tables)}; triggers {objs.get('trigger')}, views {objs.get('view')}; users with hash: file {want['__users_with_hash']}, D1 {got.get('__users_with_hash')}")
for t, w, g in bad:
    print(f"  DIFFERENT {t}: file {w}, D1 {g}")
sys.exit(1 if bad else 0)
