import { describe, expect, it } from "vitest";
import { distributeColors, eventLimit, eventWarnings, fillByColor, inkOn, latestPerStudent, type SportsStudent } from "./sportsDay";

const mk = (n: number, classroomId: string, prefix: string, from = 0): SportsStudent[] =>
  Array.from({ length: n }, (_, i) => ({ id: `${classroomId}-${prefix}-${from + i}`, prefix, classroomId, gradeLevelId: "g" }));

describe("sports day logic", () => {
  it("distributes evenly per room and gender, and carries the remainder across groups", () => {
    const students = [...mk(10, "a", "เด็กชาย"), ...mk(10, "a", "เด็กหญิง"), ...mk(7, "b", "เด็กชาย"), ...mk(7, "b", "เด็กหญิง")];
    const colors = ["r", "b", "g", "y"];
    const m = distributeColors(students, colors, () => 0.5);
    const count = (pred: (s: SportsStudent) => boolean) => colors.map((c) => students.filter((s) => pred(s) && m.get(s.id) === c).length);
    const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs);
    expect(m.size).toBe(34);
    expect(spread(count(() => true))).toBeLessThanOrEqual(1);
    for (const room of ["a", "b"]) for (const p of ["เด็กชาย", "เด็กหญิง"]) expect(spread(count((s) => s.classroomId === room && s.prefix === p))).toBeLessThanOrEqual(1);
  });

  it("no colors, no students", () => {
    expect(distributeColors(mk(3, "a", "นาย"), []).size).toBe(0);
    expect(distributeColors([], ["r"]).size).toBe(0);
  });

  it("limit is quota, times team size for a team event", () => {
    expect(eventLimit({ quota: 2, team_size: null })).toBe(2);
    expect(eventLimit({ quota: 2, team_size: 11 })).toBe(22);
  });

  it("warns on gender and grade level, never on mixed or unknown", () => {
    const boy = { prefix: "เด็กชาย", gradeLevelId: "g1" };
    expect(eventWarnings({ gender: "female" }, [], boy)).toHaveLength(1);
    expect(eventWarnings({ gender: "male" }, ["g2"], boy)).toEqual(["ระดับชั้นไม่ตรงกับรายการ"]);
    expect(eventWarnings({ gender: "mixed" }, ["g1"], boy)).toEqual([]);
    expect(eventWarnings({ gender: "female" }, [], { prefix: null, gradeLevelId: "g1" })).toEqual([]);
  });

  it("picks readable ink for team colors", () => {
    expect(inkOn("#fde047")).toBe("#000000"); // yellow
    expect(inkOn("#1d4ed8")).toBe("#ffffff"); // blue
    expect(inkOn("#e11d48")).toBe("#ffffff"); // red
    expect(inkOn("#ffffff")).toBe("#000000");
  });

  it("counts an event's athletes per color", () => {
    const colorOf = new Map([["s1", "red"], ["s2", "red"], ["s3", "blue"]]);
    const athletes = [{ event_id: "e", student_id: "s1" }, { event_id: "e", student_id: "s2" }, { event_id: "e", student_id: "s3" }, { event_id: "x", student_id: "s1" }, { event_id: "e", student_id: "nobody" }];
    expect([...fillByColor("e", athletes, colorOf)]).toEqual([["red", 2], ["blue", 1]]);
  });

  it("a student enrolled twice in a year appears once, with the latest room", () => {
    const rows = [{ student_id: "a", room: "old" }, { student_id: "b", room: "x" }, { student_id: "a", room: "new" }];
    expect(latestPerStudent(rows)).toEqual([{ student_id: "a", room: "new" }, { student_id: "b", room: "x" }]);
  });
});
