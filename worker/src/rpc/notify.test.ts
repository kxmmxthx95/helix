// @vitest-environment node
// Triggers that cannot be compared with real data (the school has no duty roster, guardians or pass/fail rows yet): unit tests with the real rules loaded.
import { beforeEach, describe, expect, it } from "vitest";
import { schemaDb } from "../api/testdb";

let raw: ReturnType<typeof schemaDb>["raw"];
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
const rows = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as Record<string, any>[];
function ins(table: string, v: Record<string, unknown>) {
  const cols = raw.prepare(`SELECT name, type, "notnull" nn, dflt_value d, pk FROM pragma_table_info('${table}')`).all() as { name: string; type: string; nn: number; d: unknown; pk: number }[];
  const row: Record<string, unknown> = { ...v };
  for (const c of cols) if (!(c.name in row) && c.nn && c.d === null && !c.pk) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 1 : "x";
  run(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, ...Object.values(row));
}
const notes = () => rows("SELECT profile_id p, message m FROM line_notifications ORDER BY rowid");

beforeEach(() => {
  raw = schemaDb({ rules: true }).raw;
  run("INSERT INTO departments(id,code,name) VALUES ('d','SEC','x')");
  for (const id of ["a", "b", "boss", "mom", "kid"]) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?,?,'L','d')", id, id);
  ins("duty_points", { id: "dp", name: "ประตูหน้า", mode: "fixed", fixed_staff_id: "a" });
  ins("duty_points", { id: "dp2", name: "โรงอาหาร", mode: "rotating" });
});

describe("duty roster", () => {
  it("an assignment tells the person on duty", () => {
    ins("duty_assignments", { id: "x1", duty_point_id: "dp", staff_id: "b", date: "2030-05-06", created_by: "boss" });
    expect(notes()).toEqual([{ p: "b", m: "คุณได้รับมอบหมายเวร ประตูหน้า วันที่ 06/05/2030" }]);
  });
  it("transfer by assignment: point and date come from the assignment; the target is asked", () => {
    ins("duty_assignments", { id: "x1", duty_point_id: "dp2", staff_id: "a", date: "2030-05-06", created_by: "boss" });
    run("DELETE FROM line_notifications");
    ins("duty_transfer_requests", { assignment_id: "x1", requester_id: "a", target_staff_id: "b" });
    expect(rows("SELECT assignment_id a, duty_point_id p, date d FROM duty_transfer_requests")).toEqual([{ a: "x1", p: "dp2", d: "2030-05-06" }]);
    expect(notes()).toEqual([{ p: "b", m: "มีคำขอให้คุณรับเวรแทน: โรงอาหาร วันที่ 06/05/2030 กรุณายืนยันในระบบ" }]);
  });
  it("transfer of someone else's duty, or without a point / date, is refused", () => {
    ins("duty_assignments", { id: "x1", duty_point_id: "dp2", staff_id: "a", date: "2030-05-06", created_by: "boss" });
    expect(() => ins("duty_transfer_requests", { assignment_id: "x1", requester_id: "b", target_staff_id: "a" })).toThrow("เวรนี้ไม่ได้เป็นของคุณ");
    expect(() => ins("duty_transfer_requests", { requester_id: "a", target_staff_id: "b" })).toThrow("ต้องระบุจุดเวรและวันที่");
    expect(() => ins("duty_transfer_requests", { duty_point_id: "dp2", date: "2030-05-07", requester_id: "a", target_staff_id: "b" })).toThrow("เวรนี้ไม่ได้เป็นของคุณ"); // not a fixed duty
  });
  it("a fixed duty can be offered by its owner without an assignment: one is created and linked", () => {
    ins("duty_transfer_requests", { duty_point_id: "dp", date: "2030-05-08", requester_id: "a", target_staff_id: "b" });
    const t = rows("SELECT t.assignment_id aid, a.staff_id s, a.created_by c FROM duty_transfer_requests t JOIN duty_assignments a ON a.id = t.assignment_id")[0]!;
    expect(t).toMatchObject({ s: "a", c: "a" });
    expect(notes().map((n) => n.p)).toContain("b");
    ins("duty_assignments", { id: "pre", duty_point_id: "dp", staff_id: "a", date: "2030-05-09", created_by: "boss" });
    ins("duty_transfer_requests", { duty_point_id: "dp", date: "2030-05-09", requester_id: "a", target_staff_id: "boss" }); // the assignment already exists: reused, not duplicated
    expect(rows("SELECT assignment_id a FROM duty_transfer_requests WHERE date = '2030-05-09'")).toEqual([{ a: "pre" }]);
    expect(rows("SELECT count(*) n FROM duty_assignments")[0]!.n).toBe(2);
  });
});

describe("results go to students and their guardians", () => {
  beforeEach(() => {
    raw.exec("PRAGMA foreign_keys = OFF");
    run("INSERT INTO students(id,student_code,first_name,last_name,department_id,profile_id) VALUES ('s1','1','Ann','Lee','d','kid')");
    run("INSERT INTO guardianships(parent_id, student_id) VALUES ('mom','s1')");
  });
  it("pass / fail", () => {
    run("UPDATE _ctx SET fixing = 1"); // the term-lock rule is not what is tested here
    ins("student_pass_fail_scores", { student_id: "s1", passed: 1, teaching_assignment_id: "ta" });
    run("UPDATE _ctx SET fixing = 0");
    expect(new Set(notes().map((n) => n.p))).toEqual(new Set(["kid", "mom"]));
    expect(notes().map((n) => n.m)).toEqual(["ผลการเรียนออกแล้ว: ผ่าน", "ผลการเรียนออกแล้ว: ผ่าน"]);
    run("DELETE FROM line_notifications");
    run("UPDATE _ctx SET fixing = 1");
    run("UPDATE student_pass_fail_scores SET passed = 0");
    run("UPDATE _ctx SET fixing = 0");
    expect(notes().map((n) => n.m)).toEqual(["ผลการเรียนออกแล้ว: ไม่ผ่าน", "ผลการเรียนออกแล้ว: ไม่ผ่าน"]);
    expect(new Set(notes().map((n) => n.p))).toEqual(new Set(["kid", "mom"]));
  });
});
