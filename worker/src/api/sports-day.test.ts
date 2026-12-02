// @vitest-environment node
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { schemaDb } from "./testdb";

let raw: ReturnType<typeof schemaDb>["raw"];
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
function ins(table: string, v: Record<string, unknown>) {
  const cols = raw.prepare(`SELECT name, type, "notnull" nn, dflt_value d, pk FROM pragma_table_info('${table}')`).all() as { name: string; type: string; nn: number; d: unknown; pk: number }[];
  const row: Record<string, unknown> = { ...v };
  for (const c of cols) if (!(c.name in row) && c.nn && c.d === null && !(c.pk && c.type === "TEXT" && c.name === "id")) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 1 : "x";
  run(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, ...Object.values(row));
}
const member = (student: string, color: string) => ins("sports_color_members", { sports_day_id: "sd", student_id: student, color_id: color });
const athlete = (event: string, student: string, team = 1) => ins("sports_athletes", { event_id: event, student_id: student, team_no: team });

beforeEach(() => {
  raw = schemaDb({ rules: true }).raw;
  run("INSERT INTO departments(id,code,name) VALUES ('d','SEC','x')");
  run("INSERT INTO departments(id,code,name) VALUES ('d2','PRI','y')");
  for (const s of ["s1", "s2", "s3"]) ins("students", { id: s, student_code: s, department_id: "d" });
  ins("students", { id: "other", student_code: "other", department_id: "d2" });
  ins("sports_days", { id: "sd", department_id: "d", academic_year: 2569, name: "กีฬาสี 69" });
  ins("sports_days", { id: "sd2", department_id: "d", academic_year: 2569, name: "งานที่สอง" });
  ins("sports_colors", { id: "red", sports_day_id: "sd", name: "แดง", hex: "#ff0000" });
  ins("sports_colors", { id: "blue", sports_day_id: "sd", name: "น้ำเงิน", hex: "#0000ff" });
  ins("sports_colors", { id: "other-red", sports_day_id: "sd2", name: "แดง", hex: "#ff0000" });
  ins("sports_events", { id: "run", sports_day_id: "sd", name: "วิ่ง 100 ม.", quota: 1 });
  ins("sports_events", { id: "foot", sports_day_id: "sd", name: "ฟุตบอล", kind: "team", team_size: 2, quota: 1 });
});

describe("sports day (กีฬาสี)", () => {
  it("the migration carries the trigger file verbatim", () => {
    const m = readFileSync(new URL("../../d1/migrations/0006_sports_athlete_team.sql", import.meta.url), "utf8");
    expect(m).toContain(readFileSync(new URL("../../d1/triggers-sports.sql", import.meta.url), "utf8"));
  });

  it("no GLOB/LIKE pattern exceeds D1's 50 byte limit (node's SQLite has no such limit, so a long one only fails in production)", () => {
    for (const f of ["../../d1/schema.sql", "../../d1/migrations/0005_sports_color_check.sql", "../../d1/triggers-sports.sql"]) {
      const sql = readFileSync(new URL(f, import.meta.url), "utf8");
      for (const [, pattern] of sql.matchAll(/\b(?:GLOB|LIKE)\s+'((?:[^']|'')*)'/gi)) expect(Buffer.byteLength(pattern!), `${f}: ${pattern}`).toBeLessThanOrEqual(50);
    }
  });

  it("table checks: color hex, event kind/team size/quota, unique color name per day", () => {
    for (const hex of ["green", "#ff00", "#ff00000", "ff00000", "#gg0000"]) expect(() => ins("sports_colors", { sports_day_id: "sd", name: "เขียว", hex })).toThrow(/CHECK/);
    ins("sports_colors", { sports_day_id: "sd", name: "เขียว", hex: "#0A1b2C" });
    expect(() => ins("sports_colors", { sports_day_id: "sd", name: "แดง", hex: "#00ff00" })).toThrow(/UNIQUE/);
    expect(() => ins("sports_events", { sports_day_id: "sd", name: "x", kind: "team" })).toThrow(/CHECK/);
    expect(() => ins("sports_events", { sports_day_id: "sd", name: "x", kind: "individual", team_size: 3 })).toThrow(/CHECK/);
    expect(() => ins("sports_events", { sports_day_id: "sd", name: "x", quota: 0 })).toThrow(/CHECK/);
  });

  it("a student gets one color per day, from that day's colors and department", () => {
    member("s1", "red");
    expect(() => member("s1", "blue")).toThrow(/UNIQUE|PRIMARY/);
    expect(() => member("s2", "other-red")).toThrow(/different sports day/);
    expect(() => member("other", "red")).toThrow(/different department/);
  });

  it("a color with members cannot be deleted; deleting the day takes everything with it", () => {
    member("s1", "red");
    run("PRAGMA foreign_keys = ON");
    expect(() => run("DELETE FROM sports_colors WHERE id = 'red'")).toThrow(/FOREIGN KEY/);
    athlete("run", "s1");
    run("DELETE FROM sports_days WHERE id = 'sd'");
    for (const t of ["sports_colors", "sports_color_members", "sports_events", "sports_athletes"]) expect((raw.prepare(`SELECT COUNT(*) n FROM ${t} WHERE ${t === "sports_color_members" ? "sports_day_id" : t === "sports_athletes" ? "event_id" : t === "sports_colors" || t === "sports_events" ? "sports_day_id" : "id"} IN ('sd','run','foot')`).get() as { n: number }).n).toBe(0);
  });

  it("an athlete needs a color, and an event takes quota (x team size) athletes per color", () => {
    expect(() => athlete("run", "s1")).toThrow(/no color/);
    member("s1", "red");
    member("s2", "red");
    member("s3", "blue");
    athlete("run", "s1");
    expect(() => athlete("run", "s1")).toThrow(/already entered/);
    expect(() => athlete("run", "s2")).toThrow(/team is full/); // quota 1 team of 1 for red
    athlete("run", "s3"); // blue has its own quota
    athlete("foot", "s1");
    athlete("foot", "s2"); // team of 2 x quota 1
  });

  it("quota cannot drop below the teams in use; an entry cannot change event or student; a color cannot change under an athlete", () => {
    member("s1", "red");
    member("s2", "red");
    run("UPDATE sports_events SET quota = 2 WHERE id = 'run'");
    athlete("run", "s1", 1);
    athlete("run", "s2", 2);
    expect(() => run("UPDATE sports_events SET quota = 1 WHERE id = 'run'")).toThrow(/a team would be over/);
    expect(() => run("UPDATE sports_athletes SET student_id = 's3' WHERE student_id = 's2'")).toThrow(/cannot be moved/);
    expect(() => run("UPDATE sports_color_members SET color_id = 'blue' WHERE student_id = 's1'")).toThrow(/already an athlete/);
    expect(() => run("DELETE FROM sports_color_members WHERE student_id = 's1'")).toThrow(/remove the entries first/);
    run("DELETE FROM sports_athletes WHERE student_id = 's1'");
    run("UPDATE sports_color_members SET color_id = 'blue' WHERE student_id = 's1'");
  });

  it("a team takes team_size athletes of its color, and no more; team numbers run 1..quota", () => {
    for (const s of ["s1", "s2", "s3"]) member(s, "red");
    run("UPDATE sports_events SET quota = 2 WHERE id = 'foot'");
    athlete("foot", "s1", 1);
    athlete("foot", "s2", 1);
    expect(() => athlete("foot", "s3", 1)).toThrow(/team is full/); // team 1 holds 2
    athlete("foot", "s3", 2);
    expect(() => run("UPDATE sports_events SET quota = 1 WHERE id = 'foot'")).toThrow(/a team would be over/); // team 2 would be beyond the quota
    expect(() => run("UPDATE sports_athletes SET team_no = 0 WHERE student_id = 's1'")).toThrow(/CHECK/);
  });

  it("moving an athlete to another team checks that team's room and the quota; the team is not counted against itself", () => {
    for (const s of ["s1", "s2", "s3"]) member(s, "red");
    run("UPDATE sports_events SET quota = 2 WHERE id = 'foot'");
    athlete("foot", "s1", 1);
    athlete("foot", "s2", 1);
    athlete("foot", "s3", 2);
    expect(() => run("UPDATE sports_athletes SET team_no = 1 WHERE student_id = 's3'")).toThrow(/team is full/);
    expect(() => run("UPDATE sports_athletes SET team_no = 3 WHERE student_id = 's3'")).toThrow(/beyond/);
    run("UPDATE sports_athletes SET team_no = 2 WHERE student_id = 's1'"); // moving within a team with room is fine
    run("UPDATE sports_athletes SET team_no = 1 WHERE student_id = 's1'");
    expect((raw.prepare("SELECT team_no FROM sports_athletes WHERE student_id = 's1'").get() as { team_no: number }).team_no).toBe(1);
  });

  it("shrinking team_size below a team's count is refused; growing it is fine", () => {
    for (const s of ["s1", "s2"]) member(s, "red");
    athlete("foot", "s1", 1);
    athlete("foot", "s2", 1);
    expect(() => run("UPDATE sports_events SET team_size = 1 WHERE id = 'foot'")).toThrow(/a team would be over/);
    run("UPDATE sports_events SET team_size = 3 WHERE id = 'foot'");
  });

  it("once the displaced athletes are moved or removed, the smaller shape is accepted", () => {
    for (const s of ["s1", "s2", "s3"]) member(s, "red");
    run("UPDATE sports_events SET quota = 3 WHERE id = 'foot'");
    athlete("foot", "s1", 1);
    athlete("foot", "s2", 2);
    athlete("foot", "s3", 3);
    expect(() => run("UPDATE sports_events SET quota = 1 WHERE id = 'foot'")).toThrow(/a team would be over/);
    run("UPDATE sports_athletes SET team_no = 1 WHERE student_id = 's2'"); // moved into team 1 (size 2 has room)
    run("DELETE FROM sports_athletes WHERE student_id = 's3'"); // no room left: removed
    run("UPDATE sports_events SET quota = 1 WHERE id = 'foot'");
    expect((raw.prepare("SELECT quota FROM sports_events WHERE id = 'foot'").get() as { quota: number }).quota).toBe(1);
  });
});
