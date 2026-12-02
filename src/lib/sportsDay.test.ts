import { describe, expect, it } from "vitest";
import { distributeColors, eventLimit, eventWarnings, fillByColor, gradeSpan, planEventShrink, thaiSportsError, inkOn, latestPerStudent, teamBadge, teamState, type SportsStudent } from "./sportsDay";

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

  it("team state: counts per team, the team being filled, and complete teams", () => {
    const ev = { quota: 3, team_size: 2 };
    expect(teamState(ev, [])).toEqual({ cap: 2, counts: [0, 0, 0], current: 0, complete: 0 });
    const st = teamState(ev, [{ team_no: 1 }, { team_no: 1 }, { team_no: 2 }]);
    expect(st).toEqual({ cap: 2, counts: [2, 1, 0], current: 1, complete: 1 });
    expect(teamBadge(st)).toEqual({ n: 1, of: 2, done: false });
    const full = teamState(ev, [1, 1, 2, 2, 3, 3].map((team_no) => ({ team_no })));
    expect(full.current).toBe(-1);
    expect(teamBadge(full)).toEqual({ n: 2, of: 2, done: true });
  });

  it("individual events: a team is one seat", () => {
    expect(teamState({ quota: 2, team_size: null }, [{ team_no: 2 }]).cap).toBe(1);
  });

  it("grade span: a run reads as a range, anything else as a list", () => {
    expect(gradeSpan([])).toBe("ทุกระดับชั้น");
    expect(gradeSpan(["M1", "M2", "M3"])).toBe("ม.1–3");
    expect(gradeSpan(["M6", "M4", "M5"])).toBe("ม.4–6");
    expect(gradeSpan(["M1", "M3"])).toBe("ม.1, ม.3");
    expect(gradeSpan(["M3"])).toBe("ม.3");
    expect(gradeSpan(["M3", "P4"])).toBe("ม.3, ป.4");
  });

  it("database rule messages are shown in Thai, unknown ones pass through", () => {
    expect(thaiSportsError("team is full")).toBe("ทีมนี้เต็มแล้ว");
    expect(thaiSportsError("a team would be over the new size or beyond the new team count")).toContain("ลดจำนวนทีม");
    expect(thaiSportsError("student is an athlete in this sports day, remove the entries first")).toContain("เอาออกจากสี");
    expect(thaiSportsError("student is already an athlete, remove the entries before changing color")).toContain("เปลี่ยนสี");
    expect(thaiSportsError("something else")).toBe("something else");
  });

  it("shrinking: displaced athletes move to the first team with room, then are removed", () => {
    const at = (id: string, student_id: string, team_no: number, t: number) => ({ id, student_id, team_no, created_at: `2026-01-0${t}` });
    const colorOf = new Map(["a", "b", "c", "d", "e", "f"].map((s) => [s, "red"]));
    // red, size 2, six teams: team 1 has a,b; team 2 has c; team 3 has d,e; team 4 has f
    const athletes = [at("1", "a", 1, 1), at("2", "b", 1, 2), at("3", "c", 2, 3), at("4", "d", 3, 4), at("5", "e", 3, 5), at("6", "f", 4, 6)];
    // quota 2: team 2 has room for one, so d moves there; e and f have nowhere to go
    const plan = planEventShrink({ quota: 2, team_size: 2 }, athletes, colorOf);
    expect(plan.moves).toEqual([{ id: "4", studentId: "d", from: 3, to: 2 }]);
    expect(plan.removes.map((r) => r.studentId)).toEqual(["e", "f"]);
    // nothing to do when everything already fits
    expect(planEventShrink({ quota: 6, team_size: 2 }, athletes, colorOf)).toEqual({ moves: [], removes: [] });
    // smaller teams: team 1 keeps its first two of three, the third moves to team 2 when it has room
    const three = [at("1", "a", 1, 1), at("2", "b", 1, 2), at("3", "c", 1, 3)];
    expect(planEventShrink({ quota: 2, team_size: 2 }, three, colorOf).moves).toEqual([{ id: "3", studentId: "c", from: 1, to: 2 }]);
    // an athlete without a color is left alone
    expect(planEventShrink({ quota: 1, team_size: 1 }, [at("9", "zz", 5, 1)], colorOf)).toEqual({ moves: [], removes: [] });
  });
});
