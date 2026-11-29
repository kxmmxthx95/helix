// @vitest-environment node
// Runs only with STORAGE_PARITY (scripts/storage-parity-pg.py: r2_authz and the storage.objects policies under real Postgres, as real users) and SHADOW_DB.
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sqliteD1 } from "../api/testdb";
import { storageAllowed, type Op } from "./authz";

const { STORAGE_PARITY, SHADOW_DB } = process.env;
type Case = { role: string; uid: string; bucket: string; path: string; op: Op; want: string };
const cases: Case[] = STORAGE_PARITY ? JSON.parse(readFileSync(STORAGE_PARITY, "utf8")) : [];

describe.skipIf(!STORAGE_PARITY || !SHADOW_DB)("storage permissions: Postgres vs the port, real users and objects", () => {
  const dir = mkdtempSync(join(tmpdir(), "storageparity-"));
  if (SHADOW_DB) copyFileSync(SHADOW_DB, join(dir, "db.sqlite"));
  const { d1, raw } = sqliteD1(SHADOW_DB ? join(dir, "db.sqlite") : undefined);
  raw.exec("PRAGMA foreign_keys = OFF");
  const byActor = new Map<string, Case[]>();
  for (const c of cases) byActor.set(`${c.role} ${c.uid.slice(0, 8)}`, [...(byActor.get(`${c.role} ${c.uid.slice(0, 8)}`) ?? []), c]);
  for (const [actor, list] of byActor)
    it(`${actor}: ${list.length} checks`, async () => {
      const diffs: string[] = [];
      for (const c of list) {
        const got = await storageAllowed(d1, { uid: c.uid, sid: null }, c.bucket, c.path, c.op);
        if (got !== (c.want === "true")) diffs.push(`${c.bucket} ${c.op} ${c.path}: postgres=${c.want} port=${got}`);
      }
      expect(diffs.slice(0, 15)).toEqual([]);
    }, 300_000);
});
