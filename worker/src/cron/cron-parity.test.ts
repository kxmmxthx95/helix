// @vitest-environment node
// Runs only with CRON_PARITY (scripts/cron-parity-pg.py: the enqueue_* cron functions under real Postgres at chosen instants, rolled back) and SHADOW_DB.
// The port runs the same cases on a copy of the sqlite data, each inside a transaction that is rolled back.
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sqliteD1 } from "../api/testdb";
import { enqueueAttendanceDigests, enqueueClockInReminders, enqueueCoverDigests, enqueueDueAssignmentNotifications } from "./notify";

const { CRON_PARITY, SHADOW_DB } = process.env;
type Case = { name: string; fn: string; ts: string; setup: string[]; msgs: string[] };
const cases: Case[] = CRON_PARITY ? JSON.parse(readFileSync(CRON_PARITY, "utf8")) : [];
const FN = { enqueue_due_assignment_notifications: enqueueDueAssignmentNotifications, enqueue_clock_in_reminders: enqueueClockInReminders, enqueue_attendance_digests: enqueueAttendanceDigests, enqueue_cover_digests: enqueueCoverDigests } as const;
/** string_agg in Postgres has no ORDER BY there: compare the items of a list message as a set */
const norm = (m: string) => {
  const i = m.indexOf(": ", m.indexOf("|") + 1 + (m.slice(m.indexOf("|") + 1).startsWith("ยังไม่มีครู") ? 0 : 0));
  return /\|(ยังไม่มีครูแทน|วันนี้คุณต้องเช็คชื่อแทน)/.test(m) ? m.slice(0, i + 2) + m.slice(i + 2).split(", ").sort().join(", ") : m;
};

describe.skipIf(!CRON_PARITY || !SHADOW_DB)("cron enqueue functions: Postgres vs the port, real rows", () => {
  const dir = mkdtempSync(join(tmpdir(), "cronparity-"));
  if (SHADOW_DB) copyFileSync(SHADOW_DB, join(dir, "db.sqlite")); // the body also runs when the suite is skipped
  const { d1, raw } = sqliteD1(SHADOW_DB ? join(dir, "db.sqlite") : undefined);
  raw.exec("PRAGMA foreign_keys = OFF");
  for (const c of cases)
    it(c.name, async () => {
      raw.exec("BEGIN");
      try {
        for (const s of c.setup) raw.exec(s);
        raw.exec("DELETE FROM line_notifications");
        await FN[c.fn as keyof typeof FN](d1, { iso: new Date(c.ts).toISOString() });
        const got = (raw.prepare("SELECT profile_id || '|' || message AS m FROM line_notifications").all() as { m: string }[]).map((r) => norm(r.m)).sort();
        expect(got).toEqual(c.msgs.map(norm).sort());
      } finally {
        raw.exec("ROLLBACK");
      }
    });
});
