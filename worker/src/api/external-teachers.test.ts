// @vitest-environment node
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { schemaDb } from "./testdb";

let raw: ReturnType<typeof schemaDb>["raw"];
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
function ins(table: string, v: Record<string, unknown>) {
  const cols = raw.prepare(`SELECT name, type, "notnull" nn, dflt_value d, pk FROM pragma_table_info('${table}')`).all() as { name: string; type: string; nn: number; d: unknown; pk: number }[];
  const row: Record<string, unknown> = { ...v };
  for (const c of cols) if (!(c.name in row) && c.nn && c.d === null && !c.pk) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 1 : "x";
  run(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, ...Object.values(row));
}
const base = () => (raw.prepare("SELECT id FROM timetable_versions WHERE department_id = 'd'").get() as { id: string }).id;
const slot = (entry: string) => ins("timetable_version_entries", { entry_id: entry, version_id: base() });
const assign = (id: string, v: Record<string, unknown>) => ins("teaching_assignments", { id, academic_year: 2569, term: 1, subject_id: "sb", ...v });

beforeEach(() => {
  raw = schemaDb({ rules: true }).raw;
  run("INSERT INTO departments(id,code,name) VALUES ('d','SEC','x')");
  ins("grade_levels", { id: "g", department_id: "d" });
  for (const c of ["c1", "c2", "c3"]) ins("classrooms", { id: c, grade_level_id: "g", name: c });
  ins("profiles", { id: "t1", department_id: "d" });
  ins("subjects", { id: "sb", department_id: "d", subject_type: "additional", code: "S1" });
  ins("subjects", { id: "act", department_id: "d", subject_type: "activity", code: "S2" });
  ins("academic_terms", { id: "term", department_id: "d", academic_year: 2569, term_type: "term1", status: "active" });
  ins("period_definitions", { id: "pd", department_id: "d", version_id: base(), day_of_week: 1, period_no: 1, period_type: "teaching", start_time: "08:00", end_time: "08:50" });
  ins("external_teachers", { id: "x1", name: "ครูว่ายน้ำ" });
});

describe("external teachers (ครูพิเศษ)", () => {
  it("the migration carries the trigger file verbatim", () => {
    const m = readFileSync(new URL("../../d1/migrations/0003_external_teachers.sql", import.meta.url), "utf8");
    expect(m).toContain(readFileSync(new URL("../../d1/triggers-external.sql", import.meta.url), "utf8"));
  });

  it("an assignment has a teacher or an external teacher, never both; with neither only an activity is allowed", () => {
    assign("ok", { classroom_id: "c1", external_teacher_id: "x1" }); // a non-activity subject taught by an external teacher alone
    expect(() => assign("both", { classroom_id: "c2", external_teacher_id: "x1", teacher_id: "t1" })).toThrow(/not both/);
    expect(() => assign("none", { classroom_id: "c2" })).toThrow(/only activity subjects/);
    assign("act", { classroom_id: "c2", subject_id: "act" }); // teacherless activity still fine
    expect(() => run("UPDATE teaching_assignments SET teacher_id = 't1' WHERE id = 'ok'")).toThrow(/not both/);
  });

  it("the same external teacher cannot hold the same subject twice in a classroom", () => {
    assign("a", { classroom_id: "c1", external_teacher_id: "x1" });
    expect(() => assign("b", { classroom_id: "c1", external_teacher_id: "x1" })).toThrow(/UNIQUE/);
  });

  it("an external teacher cannot be in two classrooms in one period; a shared group is fine", () => {
    for (const [a, c] of [["a1", "c1"], ["a2", "c2"]] as const) {
      assign(a, { classroom_id: c, external_teacher_id: "x1" });
      ins("schedule_entries", { id: `e-${a}`, teaching_assignment_id: a, day_of_week: 1, period_no: 1 });
    }
    slot("e-a1");
    expect(() => slot("e-a2")).toThrow(/conflict/);
    run("UPDATE _ctx SET fixing = 1");
    run("UPDATE teaching_assignments SET group_id = 'g1' WHERE id IN ('a1','a2')");
    run("UPDATE _ctx SET fixing = 0");
    slot("e-a2"); // เรียนรวม
  });

  it("a teacher and an external teacher can co-teach one classroom in one period (same group)", () => {
    assign("a1", { classroom_id: "c1", external_teacher_id: "x1", group_id: "g1" });
    assign("a2", { classroom_id: "c1", teacher_id: "t1", group_id: "g1" });
    for (const a of ["a1", "a2"]) ins("schedule_entries", { id: `e-${a}`, teaching_assignment_id: a, day_of_week: 1, period_no: 1 });
    slot("e-a1");
    slot("e-a2");
  });

  it("an external teacher in use cannot be deleted", () => {
    assign("a", { classroom_id: "c1", external_teacher_id: "x1" });
    run("PRAGMA foreign_keys = ON");
    expect(() => run("DELETE FROM external_teachers WHERE id = 'x1'")).toThrow(/FOREIGN KEY/);
  });
});
