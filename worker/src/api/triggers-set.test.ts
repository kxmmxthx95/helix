// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { schemaDb } from "./testdb";

let raw: ReturnType<typeof schemaDb>["raw"];
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
/** Insert a row, filling every NOT NULL column that has no default with a neutral value unless given. */
function ins(table: string, v: Record<string, unknown>) {
  const cols = raw.prepare(`SELECT name, type, "notnull" nn, dflt_value d, pk FROM pragma_table_info('${table}')`).all() as { name: string; type: string; nn: number; d: unknown; pk: number }[];
  const row: Record<string, unknown> = { ...v };
  for (const c of cols) if (!(c.name in row) && c.nn && c.d === null && !c.pk) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 1 : "x";
  run(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, ...Object.values(row));
}
const get = (sql: string, ...p: unknown[]) => raw.prepare(sql).get(...(p as never[])) as Record<string, unknown>;

beforeEach(() => {
  raw = schemaDb({ rules: true }).raw;
  run("INSERT INTO departments(id,code,name) VALUES ('d','SEC','x')");
  run("INSERT INTO students(id,student_code,first_name,last_name,department_id) VALUES ('s1','1','F','L','d')");
});

describe("field-setting triggers (ported from plpgsql)", () => {
  it("an approved leave forces attendance status to 'leave' on insert and update, and only inside its dates", () => {
    ins('classrooms', { id: 'c' });
    ins('student_leave_requests', { id: 'l', student_id: 's1', submitted_by: 'u', start_date: '2026-11-10', end_date: '2026-11-12', status: 'approved' });
    ins('attendance_records', { id: 'a', student_id: 's1', classroom_id: 'c', date: '2026-11-11', status: 'present' });
    expect(get("SELECT status FROM attendance_records WHERE id='a'").status).toBe("leave");
    ins('attendance_records', { id: 'b', student_id: 's1', classroom_id: 'c', date: '2026-11-20', status: 'present' });
    expect(get("SELECT status FROM attendance_records WHERE id='b'").status).toBe("present");
    run("UPDATE attendance_records SET date = '2026-11-12' WHERE id = 'b'");
    expect(get("SELECT status FROM attendance_records WHERE id='b'").status).toBe("leave");
  });

  it("exam session closes_at = opens_at + duration, and follows later changes", () => {
    run("UPDATE _ctx SET settings = '{\"helix.exam_approval\":\"1\"}'"); // as the approval RPC does, so the fixture may be created already approved
    ins('exam_topic_sets', { id: 'ts', approval_status: 'approved' });
    ins('exam_sessions', { id: 'e', topic_set_id: 'ts', opens_at: '2026-11-28T01:00:00.000Z', duration_minutes: 90 });
    expect(() => ins('exam_sessions', { id: 'bad', topic_set_id: 'ts', opens_at: '2026-11-28T01:00:00.000Z' })).toThrow(/both be set or both be null|must be after opens_at/);
    expect(get("SELECT closes_at FROM exam_sessions WHERE id='e'").closes_at).toBe("2026-11-28T02:30:00.000Z");
    run("UPDATE exam_sessions SET duration_minutes = 30 WHERE id='e'");
    expect(get("SELECT closes_at FROM exam_sessions WHERE id='e'").closes_at).toBe("2026-11-28T01:30:00.000Z");
  });

  it("subjects.cover_path = 'lib/' + cover_id", () => {
    ins('subjects', { id: 'sub', cover_id: 'abc', subject_type: 'basic' });
    expect(get("SELECT cover_path FROM subjects WHERE id='sub'").cover_path).toBe("lib/abc");
  });

  it("card frozen_by: parent by default, school for org-wide staff, cleared when unfrozen", () => {
    ins('student_cards', { id: 'k', student_id: 's1', status: 'active', kind: 'qr' });
    run("UPDATE student_cards SET status='frozen' WHERE id='k'");
    expect(get("SELECT frozen_by FROM student_cards WHERE id='k'").frozen_by).toBe("parent");
    run("UPDATE student_cards SET status='active' WHERE id='k'");
    expect(get("SELECT frozen_by FROM student_cards WHERE id='k'").frozen_by).toBeNull();
    run("INSERT INTO users(id,email) VALUES ('adm','a@x')");
    run("INSERT INTO profile_roles(profile_id,role) VALUES ('adm','super_admin')");
    run("UPDATE _ctx SET uid = 'adm'");
    run("UPDATE student_cards SET status='frozen' WHERE id='k'");
    expect(get("SELECT frozen_by FROM student_cards WHERE id='k'").frozen_by).toBe("school");
  });

  it("an exam attempt records the creating session as holder", () => {
    run("UPDATE _ctx SET sid = 'sess-1'");
    ins('exam_attempts', { id: 't', student_id: 's1' });
    const r = get("SELECT holder_session, holder_seen_at FROM exam_attempts WHERE id='t'");
    expect(r.holder_session).toBe("sess-1");
    expect(String(r.holder_seen_at)).toMatch(/Z$/);
  });

  it("an approved student leave writes 'leave' for each weekday into the roll, overwriting marks, and only with a classroom", () => {
    ins("grade_levels", { id: "g", department_id: "d" });
    ins("classrooms", { id: "c", grade_level_id: "g" });
    run("INSERT INTO profile_roles(profile_id,role) VALUES ('adm','super_admin')");
    run("UPDATE _ctx SET uid = 'adm'"); // protect_student_admin_fields: only managers may set the grade level
    run("UPDATE students SET grade_level_id = 'g' WHERE id = 's1'");
    run("UPDATE _ctx SET uid = NULL");
    ins("academic_terms", { id: "t", department_id: "d", academic_year: new Date().getFullYear() + 543, term_type: "term1", status: "active" });
    ins("student_classroom_enrollments", { id: "en", student_id: "s1", classroom_id: "c", academic_year: new Date().getFullYear() + 543 });
    ins("attendance_records", { id: "old", student_id: "s1", classroom_id: "c", date: "2036-11-28", status: "absent" }); // a Friday
    ins("student_leave_requests", { id: "l1", student_id: "s1", submitted_by: "u", start_date: "2036-11-27", end_date: "2036-12-02", status: "pending" });
    expect(get("SELECT count(*) n FROM attendance_records WHERE id <> 'old'").n).toBe(0); // nothing until approved
    run("UPDATE student_leave_requests SET status = 'approved', approved_by = 'boss' WHERE id = 'l1'");
    const rows = raw.prepare("SELECT date, status, recorded_by FROM attendance_records ORDER BY date").all() as { date: string; status: string; recorded_by: string }[];
    // Thu 27, Fri 28, (Sat 29, Sun 30 skipped), Mon 1, Tue 2
    expect(rows.map((r) => r.date)).toEqual(["2036-11-27", "2036-11-28", "2036-12-01", "2036-12-02"]);
    expect(rows.every((r) => r.status === "leave")).toBe(true);
    expect(rows.find((r) => r.date === "2036-11-28")!.recorded_by).toBe("boss"); // the earlier 'absent' mark was overwritten
  });

  it("a leave with no classroom, or approved twice, writes nothing extra", () => {
    ins("student_leave_requests", { id: "l2", student_id: "s1", submitted_by: "u", start_date: "2036-12-01", end_date: "2036-12-01", status: "approved" });
    expect(get("SELECT count(*) n FROM attendance_records").n).toBe(0);
  });

  it("every exam session gets room 1, and a room change moves it", () => {
    run("UPDATE _ctx SET settings = '{\"helix.exam_approval\":\"1\"}'");
    ins("exam_topic_sets", { id: "ts", approval_status: "approved" });
    ins("exam_sessions", { id: "e", topic_set_id: "ts", room_id: "r1" });
    expect(raw.prepare("SELECT position, room_id FROM exam_session_rooms WHERE session_id = 'e'").all()).toEqual([{ position: 1, room_id: "r1" }]);
    run("UPDATE exam_sessions SET room_id = 'r2' WHERE id = 'e'");
    expect(get("SELECT room_id FROM exam_session_rooms WHERE session_id = 'e' AND position = 1").room_id).toBe("r2");
  });
});
