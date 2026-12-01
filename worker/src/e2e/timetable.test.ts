// @vitest-environment node
import { expect, it, vi } from "vitest";
// The queries and RPCs the timetable hooks (src/hooks/useSchedule.ts, usePeriodDefinitions.ts, useTeachingPlanSlots.ts) send, through the real client and worker.
import { createDb } from "../../../src/lib/db";
import { schemaDb } from "../api/testdb";
import worker, { type Env } from "../index";

const { d1, raw } = schemaDb({ rules: true });
raw.exec(`INSERT INTO departments(id,code,name) VALUES ('d1','SEC','A');
  INSERT INTO profiles(id,first_name,last_name,department_id) VALUES ('boss','B','X','d1'), ('t1','T','Y','d1');
  INSERT INTO profile_roles(profile_id,role) VALUES ('boss','dept_director');
  INSERT INTO grade_levels(id,department_id,code,name,sort_order) VALUES ('g','d1','M1','ม.1',1);
  INSERT INTO classrooms(id,grade_level_id,name) VALUES ('c1','g','1');
  INSERT INTO learning_areas(id,code,name) VALUES ('la','L1','x');
  INSERT INTO academic_terms(id,department_id,academic_year,term_type,status) VALUES ('term','d1',2569,'term1','active');
  INSERT INTO timetable_versions(id,department_id,status) VALUES ('v2','d1','draft');`);
function ins(table: string, v: Record<string, unknown>) {
  const cols = raw.prepare(`SELECT name, type, "notnull" nn, dflt_value d, pk FROM pragma_table_info('${table}')`).all() as { name: string; type: string; nn: number; d: unknown; pk: number }[];
  const row: Record<string, unknown> = { ...v };
  for (const c of cols) if (!(c.name in row) && c.nn && c.d === null && !c.pk) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 1 : "x";
  raw.prepare(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`).run(...(Object.values(row) as never[]));
}
ins("subjects", { id: "sb", department_id: "d1", subject_type: "basic", code: "S1", learning_area_id: "la" });
ins("teaching_assignments", { id: "a1", classroom_id: "c1", academic_year: 2569, teacher_id: "t1", term: 1, subject_id: "sb" });
const base = (raw.prepare("SELECT id FROM timetable_versions WHERE department_id='d1' AND effective_from='0001-01-01'").get() as { id: string }).id;
const env = { DB: d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" } as unknown as Env;
vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
  if (String(url).includes("/auth/v1/user")) return Response.json({ id: (init.headers as Record<string, string>)["authorization"]!.slice(7) });
  return worker.fetch(new Request(url, init), env);
});
const db = createDb({ baseUrl: "https://api.test", getToken: async () => "boss" });
const teacher = createDb({ baseUrl: "https://api.test", getToken: async () => "t1" });

const ENTRY = "entry:schedule_entries!inner(*, teaching_assignments!inner(teacher_id,subject_id,classroom_id,periods_per_week,group_id))";

it("period grid per version, slots placed by RPC, read back the way the hooks read them", async () => {
  for (const v of [base, "v2"]) {
    const r = await db.from("period_definitions").insert({ department_id: "d1", version_id: v, day_of_week: 1, period_no: 1, period_type: "teaching", label: "1", start_time: "08:00", end_time: "08:50" });
    expect(r.error).toBeNull();
  }
  const grid = await db.from("period_definitions").select("*").eq("version_id", "v2");
  expect(grid.data).toHaveLength(1);

  const placed = await db.rpc("place_timetable_slot", { p_version_id: base, p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 1, p_room_id: null });
  expect(placed.error).toBeNull();
  const again = await db.rpc("place_timetable_slot", { p_version_id: "v2", p_assignment_id: "a1", p_day_of_week: 1, p_period_no: 1 });
  expect(again.data).toBe(placed.data);

  const rows = await teacher
    .from("timetable_version_entries")
    .select(`version_id, room_id, ${ENTRY}`)
    .eq("entry.teaching_assignments.classroom_id", "c1")
    .eq("entry.teaching_assignments.academic_year", 2569)
    .eq("entry.teaching_assignments.term", 1);
  expect(rows.error).toBeNull();
  expect(rows.data).toHaveLength(2); // the same slot in two versions
  expect(rows.data![0]).toMatchObject({ entry: { id: placed.data, day_of_week: 1, period_no: 1, teaching_assignments: { teacher_id: "t1", classroom_id: "c1" } } });

  // the plan-calendar read: slots of assignments across versions
  const plan = await teacher.from("timetable_version_entries").select("version_id, entry:schedule_entries!inner(teaching_assignment_id, day_of_week, period_no)").in("entry.teaching_assignment_id", ["a1"]);
  expect(plan.data).toHaveLength(2);
  const versions = await teacher.from("timetable_versions").select("*").order("effective_from");
  expect(versions.data!.map((v) => v.status).sort()).toEqual(["active", "draft"]);
});

it("a teacher cannot place slots", async () => {
  const r = await teacher.rpc("place_timetable_slot", { p_version_id: base, p_assignment_id: "a1", p_day_of_week: 2, p_period_no: 1 });
  expect(r.error).not.toBeNull();
});
