// @vitest-environment node
// Opt-in rehearsal of the timetable RPCs against a COPY of real data (a restored backup with the migrations applied). Never commit data.
//   REAL_DB=/path/to/migrated-copy.sqlite npx vitest run worker/src/e2e/timetable-real.test.ts
import { copyFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb } from "../../../src/lib/db";
import { inForce } from "../../../src/lib/timetableVersion";
import worker, { type Env } from "../index";
import { sqliteD1 } from "../api/testdb";
import { handleRpc } from "../rpc";

const SRC = process.env.REAL_DB;
describe.skipIf(!SRC)("timetable RPCs on a copy of real data", () => {
  let d1: D1Database, raw: ReturnType<typeof sqliteD1>["raw"], env: never, admin = "";
  beforeAll(() => {
    copyFileSync(SRC!, `${SRC}.flow`); // the original stays untouched
    ({ d1, raw } = sqliteD1(`${SRC}.flow`));
    env = { DB: d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" } as never;
    admin = all("SELECT profile_id FROM profile_roles WHERE role = 'super_admin' LIMIT 1")[0]!.profile_id as string;
  });
  const all = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as Record<string, any>[];
  let n = 0;
  async function rpc(name: string, args: object) {
    vi.stubGlobal("fetch", async () => Response.json({ id: admin }));
    try {
      return { ok: true as const, data: (await handleRpc(new Request("https://w/rpc", { method: "POST", headers: { authorization: `Bearer t${++n}` }, body: JSON.stringify(args) }), env, name)).data as any };
    } catch (e: any) {
      return { ok: false as const, message: e.message as string };
    }
  }
  const hash = (q: string) => createHash("sha256").update(JSON.stringify(all(q))).digest("hex").slice(0, 12);
  const planState = () => [hash("SELECT id, teaching_assignment_id, slot_date, period_no, completed_at, completed_on_plan, note, created_at FROM teaching_plan_slots ORDER BY id"), hash("SELECT * FROM teaching_plan_slot_topics ORDER BY slot_id, topic_id"), hash("SELECT id, status FROM attendance_covers ORDER BY id")].join(" ");
  afterAll(() => vi.unstubAllGlobals());

  it("every department: draft = copy, start tomorrow, undo restores plan and covers exactly", async () => {
    const tomorrow = new Date(Date.now() + 7 * 3_600_000 + 86_400_000).toISOString().slice(0, 10);
    for (const dept of all("SELECT id, code FROM departments ORDER BY code")) {
      const before = planState();
      const draft = await rpc("create_timetable_draft", { p_department_id: dept.id, p_name: `rehearsal ${dept.code}` });
      expect(draft.ok, JSON.stringify(draft)).toBe(true);
      const base = all("SELECT count(*) n FROM timetable_version_entries m JOIN timetable_versions v ON v.id = m.version_id WHERE v.department_id = ? AND v.effective_from = '0001-01-01'", dept.id)[0]!.n;
      const copy = all("SELECT count(*) n FROM timetable_version_entries WHERE version_id = ?", draft.data)[0]!.n;
      const grid = all("SELECT count(*) n FROM period_definitions WHERE version_id = ?", draft.data)[0]!.n;
      const preview = await rpc("preview_timetable_activation", { p_version_id: draft.data, p_effective_from: tomorrow });
      console.log(`[${dept.code}] slots base ${base} -> draft ${copy}, grid rows ${grid}; preview from ${tomorrow}:`, JSON.stringify(preview.ok ? preview.data : preview.message));
      if (base === 0) { // a department without any timetable: an empty draft cannot be started
        expect(preview).toMatchObject({ ok: false, message: expect.stringMatching(/ยังไม่มีคาบ/) });
        expect((await rpc("delete_timetable_draft", { p_version_id: draft.data })).ok).toBe(true);
        continue;
      }
      expect(preview.ok).toBe(true);
      const go = await rpc("activate_timetable", { p_version_id: draft.data, p_effective_from: tomorrow });
      expect(go.ok, JSON.stringify(go)).toBe(true);
      const undo = await rpc("undo_timetable_activation", { p_version_id: draft.data });
      expect(undo.ok, JSON.stringify(undo)).toBe(true);
      expect(planState()).toBe(before); // plan slots, topics and cover statuses are exactly as they were
      expect((await rpc("delete_timetable_draft", { p_version_id: draft.data })).ok).toBe(true);
    }
    expect(all("SELECT count(*) n FROM timetable_versions")[0]!.n).toBe(3);
  }, 120_000);

  it("a real change (Wednesdays removed from the new timetable): numbers are sensible and undo restores exactly", async () => {
    const tomorrow = new Date(Date.now() + 7 * 3_600_000 + 86_400_000).toISOString().slice(0, 10);
    const dept = all("SELECT d.id FROM departments d WHERE EXISTS (SELECT 1 FROM timetable_versions v JOIN timetable_version_entries m ON m.version_id = v.id WHERE v.department_id = d.id) LIMIT 1")[0]!.id;
    const before = planState();
    const draft = await rpc("create_timetable_draft", { p_department_id: dept, p_name: "rehearsal without Wednesdays" });
    expect(draft.ok).toBe(true);
    const removed = all("SELECT count(*) n FROM timetable_version_entries m JOIN schedule_entries e ON e.id = m.entry_id WHERE m.version_id = ? AND e.day_of_week = 3", draft.data)[0]!.n;
    raw.exec(`DELETE FROM timetable_version_entries WHERE version_id = '${draft.data}' AND entry_id IN (SELECT id FROM schedule_entries WHERE day_of_week = 3)`);
    const preview = await rpc("preview_timetable_activation", { p_version_id: draft.data, p_effective_from: tomorrow });
    console.log(`[change] removed ${removed} Wednesday slots; preview:`, JSON.stringify(preview.data));
    expect(preview.ok).toBe(true);
    const go = await rpc("activate_timetable", { p_version_id: draft.data, p_effective_from: tomorrow });
    expect(go.ok).toBe(true);
    const slots = all("SELECT count(*) n FROM teaching_plan_slots")[0]!.n;
    console.log("[change] plan slots after:", slots, "notifications queued:", all("SELECT count(*) n FROM line_notifications WHERE status = 'pending'")[0]!.n);
    expect(all("SELECT count(*) n FROM teaching_plan_slots sl JOIN teaching_assignments ta ON ta.id = sl.teaching_assignment_id WHERE slot_date >= ? AND CAST(strftime('%u', slot_date) AS INTEGER) = 3 AND completed_at IS NULL", tomorrow)[0]!.n).toBe(0); // nothing left on a Wednesday
    expect((await rpc("undo_timetable_activation", { p_version_id: draft.data })).ok).toBe(true);
    expect(planState()).toBe(before);
    expect((await rpc("delete_timetable_draft", { p_version_id: draft.data })).ok).toBe(true);
  }, 120_000);

  it("the queries of the timetable hooks return, for every real teacher, exactly the slots and rooms the old direct read gave", async () => {
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (String(url).includes("/auth/v1/user")) return Response.json({ id: admin });
      return worker.fetch(new Request(url, init), { DB: d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" } as unknown as Env);
    });
    const db = createDb({ baseUrl: "https://api.test", getToken: async () => "t" });
    const versions = (await db.from("timetable_versions").select("*")).data!;
    const combos = all("SELECT DISTINCT teacher_id, academic_year, term FROM teaching_assignments WHERE teacher_id IS NOT NULL AND id IN (SELECT teaching_assignment_id FROM schedule_entries)");
    let checked = 0, slots = 0;
    for (const c of combos) {
      let q = db
        .from("timetable_version_entries")
        .select("version_id, room_id, entry:schedule_entries!inner(*, teaching_assignments!inner(teacher_id,subject_id,classroom_id,periods_per_week,group_id))")
        .eq("entry.teaching_assignments.teacher_id", c.teacher_id)
        .eq("entry.teaching_assignments.academic_year", c.academic_year);
      q = c.term === null ? q.is("entry.teaching_assignments.term", null) : q.eq("entry.teaching_assignments.term", c.term);
      const res = await q;
      expect(res.error).toBeNull();
      const now = inForce((res.data as { version_id: string; room_id: string | null; entry: { id: string; day_of_week: number; period_no: number } }[]), versions, new Date().toISOString().slice(0, 10));
      const got = now.map((r) => `${r.entry.id}|${r.entry.day_of_week}|${r.entry.period_no}|${r.room_id}`).sort();
      const old = all("SELECT se.id, se.day_of_week d, se.period_no p, se.room_id r FROM schedule_entries se JOIN teaching_assignments ta ON ta.id = se.teaching_assignment_id WHERE ta.teacher_id = ? AND ta.academic_year = ? AND ta.term IS ?", c.teacher_id, c.academic_year, c.term)
        .map((r) => `${r.id}|${r.d}|${r.p}|${r.r}`).sort();
      expect(got).toEqual(old);
      checked++; slots += old.length;
    }
    console.log(`[parity] ${checked} teacher/year/term combinations, ${slots} slots: same as the old direct read`);
  }, 120_000);
});
