// @vitest-environment node
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { schemaDb } from "./testdb";

let raw: ReturnType<typeof schemaDb>["raw"];
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
const get = (sql: string, ...p: unknown[]) => raw.prepare(sql).get(...(p as never[])) as Record<string, unknown>;
function ins(table: string, v: Record<string, unknown>) {
  const cols = raw.prepare(`SELECT name, type, "notnull" nn, dflt_value d, pk FROM pragma_table_info('${table}')`).all() as { name: string; type: string; nn: number; d: unknown; pk: number }[];
  const row: Record<string, unknown> = { ...v };
  for (const c of cols) if (!(c.name in row) && c.nn && c.d === null && !c.pk) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 1 : "x";
  run(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, ...Object.values(row));
}
const base = () => get("SELECT id FROM timetable_versions WHERE department_id = 'd' AND effective_from = '0001-01-01'").id as string;
const period = (id: string, version: string, no = 1, type = "teaching") =>
  ins("period_definitions", { id, department_id: "d", version_id: version, day_of_week: 1, period_no: no, period_type: type, start_time: `0${7 + no}:00`, end_time: `0${7 + no}:50` });
const slot = (entry: string, version: string, room: string | null = null) => ins("timetable_version_entries", { entry_id: entry, version_id: version, room_id: room });
function draft(id: string) {
  ins("timetable_versions", { id, department_id: "d", status: "draft" });
  period(`pd-${id}`, id);
}

beforeEach(() => {
  raw = schemaDb({ rules: true }).raw;
  run("INSERT INTO departments(id,code,name) VALUES ('d','SEC','x')");
  ins("grade_levels", { id: "g", department_id: "d" });
  ins("classrooms", { id: "c1", grade_level_id: "g", name: "1" });
  ins("classrooms", { id: "c2", grade_level_id: "g", name: "2" });
  ins("profiles", { id: "t1", department_id: "d" });
  ins("profiles", { id: "t2", department_id: "d" });
  ins("subjects", { id: "sb", department_id: "d", subject_type: "basic" });
  ins("academic_terms", { id: "term", department_id: "d", academic_year: 2569, term_type: "term1", status: "active" });
  ins("teaching_assignments", { id: "a1", classroom_id: "c1", academic_year: 2569, teacher_id: "t1", term: 1, subject_id: "sb" });
  ins("teaching_assignments", { id: "a2", classroom_id: "c2", academic_year: 2569, teacher_id: "t1", term: 1, subject_id: "sb" }); // same teacher as a1
  ins("teaching_assignments", { id: "a3", classroom_id: "c1", academic_year: 2569, teacher_id: "t2", term: 1, subject_id: "sb" }); // same classroom as a1
  period("pd-base", base());
  for (const [id, ta] of [["e1", "a1"], ["e2", "a2"], ["e3", "a3"]]) ins("schedule_entries", { id, teaching_assignment_id: ta, day_of_week: 1, period_no: 1 });
});

describe("timetable versions", () => {
  it("the migration carries the trigger file verbatim", () => {
    const m = readFileSync(new URL("../../d1/migrations/0001_timetable_versions.sql", import.meta.url), "utf8");
    expect(m).toContain(readFileSync(new URL("../../d1/triggers-timetable.sql", import.meta.url), "utf8"));
  });

  it("migration 0002 carries the activation trigger file verbatim", () => {
    const m = readFileSync(new URL("../../d1/migrations/0002_timetable_activation.sql", import.meta.url), "utf8");
    expect(m).toContain(readFileSync(new URL("../../d1/triggers-activation.sql", import.meta.url), "utf8"));
  });

  it("a new department gets its base version", () => {
    expect(get("SELECT status, effective_from FROM timetable_versions WHERE department_id = 'd'")).toEqual({ status: "active", effective_from: "0001-01-01" });
  });

  it("an active version has a date, a draft has none", () => {
    expect(() => ins("timetable_versions", { department_id: "d", status: "active" })).toThrow(/CHECK/);
    expect(() => ins("timetable_versions", { department_id: "d", status: "draft", effective_from: "2026-12-10" })).toThrow(/CHECK/);
    expect(() => ins("timetable_versions", { department_id: "d", status: "active", effective_from: "0001-01-01" })).toThrow(/UNIQUE/);
  });

  it("a period definition needs a version of its own department; each version has its own grid", () => {
    expect(() => ins("period_definitions", { id: "x", department_id: "d", day_of_week: 2, period_no: 1, period_type: "teaching", start_time: "08:00", end_time: "08:50" })).toThrow(/version_id is required/);
    run("INSERT INTO departments(id,code,name) VALUES ('d2','S2','x')");
    const other = get("SELECT id FROM timetable_versions WHERE department_id = 'd2'").id as string;
    expect(() => period("x", other)).toThrow(/different department/);
    draft("v2");
    expect(get("SELECT count(*) n FROM period_definitions WHERE day_of_week = 1 AND period_no = 1").n).toBe(2); // same day+period in two versions
    expect(() => period("dup", "v2")).toThrow(/UNIQUE/);
  });

  it("a slot needs a teaching period in its own version", () => {
    draft("v2");
    run("DELETE FROM period_definitions WHERE id = 'pd-v2'");
    expect(() => slot("e1", "v2")).toThrow(/no period_definitions row/);
    period("pd-brk", "v2", 1, "break");
    expect(() => slot("e1", "v2")).toThrow(/not a teaching period/);
    slot("e1", base()); // the base grid still has the teaching period
  });

  it("teacher and classroom clashes are refused inside a version, never across versions; shared (group) lessons are fine", () => {
    slot("e1", base());
    expect(() => slot("e2", base())).toThrow(/conflict/); // same teacher
    expect(() => slot("e3", base())).toThrow(/conflict/); // same classroom
    draft("v2");
    slot("e2", "v2"); // e1 is in the base version only: no clash
    run("UPDATE _ctx SET fixing = 1"); // bypass the teacher-only update rule: this is test setup
    run("UPDATE teaching_assignments SET group_id = 'g1' WHERE id IN ('a1','a3')");
    run("UPDATE _ctx SET fixing = 0");
    slot("e3", base()); // both share group g1 on the same classroom
  });

  it("one slot can be in two versions with a different room each; a room clashes only inside one version", () => {
    ins("rooms", { id: "r1", department_id: "d", name: "A" });
    ins("rooms", { id: "r2", department_id: "d", name: "B" });
    draft("v2");
    slot("e1", base(), "r1");
    slot("e1", "v2", "r2");
    expect(get("SELECT room_id FROM timetable_version_entries WHERE version_id = 'v2' AND entry_id = 'e1'").room_id).toBe("r2");
    ins("teaching_assignments", { id: "a4", classroom_id: "c2", academic_year: 2569, teacher_id: "t2", term: 1, subject_id: "sb" });
    ins("schedule_entries", { id: "e4", teaching_assignment_id: "a4", day_of_week: 1, period_no: 1 });
    expect(() => slot("e4", base(), "r1")).toThrow(/room conflict/);
    slot("e4", "v2", "r1"); // r1 is free in v2 (e1 uses r2 there)
    run("INSERT INTO departments(id,code,name) VALUES ('d2','S2','x')");
    ins("rooms", { id: "rx", department_id: "d2", name: "Z" });
    expect(() => run("UPDATE timetable_version_entries SET room_id = 'rx' WHERE version_id = 'v2' AND entry_id = 'e4'")).toThrow(/different department/);
  });

  it("a version of another department cannot list the slot", () => {
    run("INSERT INTO departments(id,code,name) VALUES ('d2','S2','x')");
    expect(() => slot("e1", get("SELECT id FROM timetable_versions WHERE department_id = 'd2'").id as string)).toThrow(/different department/);
  });

  it("a locked term freezes its slots in every version", () => {
    slot("e1", base());
    run("UPDATE academic_terms SET status = 'locked' WHERE id = 'term'");
    expect(() => run("DELETE FROM timetable_version_entries WHERE entry_id = 'e1'")).toThrow(/locked/);
    draft("v2");
    expect(() => slot("e1", "v2")).toThrow(/locked/);
  });

  it("deleting a version removes its slot list and period grid but never the slots", () => {
    run("PRAGMA foreign_keys = ON"); // the cascade is a foreign-key action (as on D1)
    draft("v2");
    slot("e1", base());
    slot("e1", "v2");
    run("DELETE FROM timetable_versions WHERE id = 'v2'");
    expect(get("SELECT count(*) n FROM timetable_version_entries WHERE entry_id = 'e1'").n).toBe(1);
    expect(get("SELECT count(*) n FROM period_definitions WHERE version_id = 'v2'").n).toBe(0);
    expect(get("SELECT count(*) n FROM schedule_entries WHERE id = 'e1'").n).toBe(1);
  });

  it("which version is in force on a date: the latest active one whose date has come", () => {
    draft("v2");
    run("UPDATE timetable_versions SET status = 'active', effective_from = '2026-12-01' WHERE id = 'v2'");
    draft("v3");
    run("UPDATE timetable_versions SET status = 'active', effective_from = '2027-01-10' WHERE id = 'v3'");
    run("INSERT INTO timetable_versions(id,department_id,status) VALUES ('v4','d','draft')"); // a draft is never in force
    const at = (d: string) => get("SELECT version_id v FROM timetable_version_spans WHERE valid_from <= ? AND (valid_until IS NULL OR ? < valid_until)", d, d).v;
    expect([at("2026-11-30"), at("2026-12-01"), at("2027-01-09"), at("2027-01-10")]).toEqual([base(), "v2", "v2", "v3"]);
  });

  it("a plan slot needs the period to be in force on its date", () => {
    ins("subjects", { id: "sb2", department_id: "d", subject_type: "basic", code: "S2" });
    ins("teaching_assignments", { id: "a9", classroom_id: "c1", academic_year: 2569, teacher_id: "t2", term: 1, subject_id: "sb2" });
    ins("schedule_entries", { id: "e9", teaching_assignment_id: "a9", day_of_week: 1, period_no: 1 }); // Mondays, period 1
    draft("v2");
    run("UPDATE timetable_versions SET status = 'active', effective_from = '2026-12-01' WHERE id = 'v2'");
    slot("e9", "v2"); // only the new timetable has it
    const plan = (date: string) => ins("teaching_plan_slots", { teaching_assignment_id: "a9", slot_date: date, period_no: 1 });
    expect(() => plan("2026-11-23")).toThrow(/no schedule_entries period/); // a Monday before the switch
    plan("2026-12-07"); // a Monday after it
  });
});
