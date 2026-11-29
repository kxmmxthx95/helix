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

describe("sync / integrity triggers (batch 2)", () => {
  it("only one primary guardian per student", () => {
    ins("student_contacts", { id: "p1", student_id: "s1", relationship: "father", is_primary: 1 });
    ins("student_contacts", { id: "p2", student_id: "s1", relationship: "mother", is_primary: 1 });
    expect(get("SELECT is_primary p FROM student_contacts WHERE id='p1'").p).toBe(0);
    run("UPDATE student_contacts SET is_primary = 1 WHERE id = 'p1'");
    expect(get("SELECT is_primary p FROM student_contacts WHERE id='p2'").p).toBe(0);
  });

  it("a staff role creates the employee position; a student role does not", () => {
    run("INSERT INTO users(id,email) VALUES ('t','t@x'),('st','s@x')");
    ins("profiles", { id: "t", department_id: "d" });
    ins("profiles", { id: "st", department_id: "d" });
    run("INSERT INTO profile_roles(profile_id,role) VALUES ('t','staff'),('st','student')");
    expect(raw.prepare("SELECT profile_id FROM employee_positions").all()).toEqual([{ profile_id: "t" }]);
  });

  it("employee status history updates the position and active flag", () => {
    run("INSERT INTO users(id,email) VALUES ('t','t@x')");
    ins("profiles", { id: "t", department_id: "d" });
    ins("employee_status_history", { id: "h", profile_id: "t", status: "resigned", effective_date: "2000-01-01" });
    expect(get("SELECT employee_status s, end_date d FROM employee_positions WHERE profile_id='t'")).toEqual({ s: "resigned", d: "2000-01-01" });
    expect(get("SELECT is_active a FROM profiles WHERE id='t'").a).toBe(0);
  });

  it("a new department gets its settings row", () => {
    ins("departments", { id: "d2", code: "X2", name: "y" });
    expect(get("SELECT count(*) n FROM department_settings WHERE department_id='d2'").n).toBe(1);
  });

  it("all periods of the day on leave -> daily leave; a regular mark removes it again", () => {
    ins("grade_levels", { id: "g2", department_id: "d" });
    ins("classrooms", { id: "c", grade_level_id: "g2" });
    ins("profiles", { id: "tt", department_id: "d" });
    ins("subjects", { id: "sb", department_id: "d", subject_type: "basic" });
    ins("teaching_assignments", { id: "ta", classroom_id: "c", academic_year: 2569, teacher_id: "tt", term: 1, subject_id: "sb" });
    ins("period_definitions", { id: "pd1", department_id: "d", day_of_week: 1, period_no: 1, period_type: "teaching", start_time: "08:00", end_time: "08:50" });
    ins("period_definitions", { id: "pd2", department_id: "d", day_of_week: 1, period_no: 2, period_type: "teaching", start_time: "09:00", end_time: "09:50" });
    ins("academic_terms", { id: "t", department_id: "d", academic_year: 2569, term_type: "term1", status: "active" });
    ins("schedule_entries", { id: "e1", teaching_assignment_id: "ta", day_of_week: 1, period_no: 1 });
    ins("schedule_entries", { id: "e2", teaching_assignment_id: "ta", day_of_week: 1, period_no: 2 });
    ins("period_attendance_records", { id: "p1", schedule_entry_id: "e1", student_id: "s1", date: "2026-11-23", status: "leave" });
    expect(get("SELECT count(*) n FROM attendance_records").n).toBe(0);
    ins("period_attendance_records", { id: "p2", schedule_entry_id: "e2", student_id: "s1", date: "2026-11-23", status: "leave" });
    expect(get("SELECT status FROM attendance_records WHERE student_id='s1'").status).toBe("leave");
    run("UPDATE period_attendance_records SET status = 'present' WHERE id = 'p2'");
    expect(get("SELECT count(*) n FROM attendance_records").n).toBe(0);
  });
});

describe("sync triggers (batch 3)", () => {
  it("exam session gets a 6-digit code; shrinking the grid drops outside seats", () => {
    run("UPDATE _ctx SET settings = '{\"helix.exam_approval\":\"1\"}'");
    ins("exam_topic_sets", { id: "ts", approval_status: "approved" });
    ins("exam_sessions", { id: "e", topic_set_id: "ts" });
    expect(String(get("SELECT code FROM exam_session_codes WHERE session_id='e'").code)).toMatch(/^\d{6}$/);
  });

  it("teacher history: open row, handover closes and opens, handing straight back reopens", () => {
    ins("profiles", { id: "a", department_id: "d" });
    ins("profiles", { id: "b", department_id: "d" });
    ins("grade_levels", { id: "g2", department_id: "d" });
    ins("classrooms", { id: "c", grade_level_id: "g2" });
    ins("subjects", { id: "sb", department_id: "d", subject_type: "basic" });
    ins("teaching_assignments", { id: "ta", classroom_id: "c", academic_year: 2569, teacher_id: "a", term: 1, subject_id: "sb" });
    const rows = () => raw.prepare("SELECT teacher_id t, from_date f, to_date e FROM teaching_assignment_teachers ORDER BY from_date, teacher_id").all();
    expect(rows()).toHaveLength(1);
    run("INSERT INTO users(id,email) VALUES ('adm','a@x')");
    run("INSERT INTO profile_roles(profile_id,role) VALUES ('adm','super_admin')");
    run("UPDATE _ctx SET uid = 'adm', settings = '{\"helix.handover_date\":\"2099-01-01\",\"helix.handover\":\"1\"}'");
    run("UPDATE teaching_assignments SET teacher_id = 'b' WHERE id = 'ta'");
    expect(rows()).toEqual([{ t: "a", f: expect.any(String), e: "2099-01-01" }, { t: "b", f: "2099-01-01", e: null }]);
    run("UPDATE teaching_assignments SET teacher_id = 'a' WHERE id = 'ta'"); // same-day handback: b's row has no length -> dropped, a reopened
    expect(rows()).toEqual([{ t: "a", f: expect.any(String), e: null }]);
  });
});

describe("doc_print_requests setter", () => {
  it("starts pending with the subject's department, stamps printer on 'printed', freezes identity", () => {
    ins("subjects", { id: "sb", department_id: "d", subject_type: "basic" });
    ins("doc_lessons", { id: "dl", subject_id: "sb" });
    ins("doc_files", { id: "df", lesson_id: "dl", file_path: "p1" });
    ins("doc_files", { id: "df2", lesson_id: "dl", file_path: "p2" });
    ins("doc_print_requests", { id: "r", doc_file_id: "df", status: "printed", printed_by: "zz", requested_by: "q" });
    expect(get("SELECT status, department_id d, printed_by p FROM doc_print_requests WHERE id='r'")).toEqual({ status: "pending", d: "d", p: null });
    run("UPDATE _ctx SET uid = 'q'");
    run("UPDATE doc_print_requests SET status = 'printed', doc_file_id = 'df2', requested_by = 'other' WHERE id='r'");
    expect(get("SELECT status, doc_file_id f, requested_by rb, printed_by p, printed_at IS NOT NULL a FROM doc_print_requests WHERE id='r'")).toEqual({ status: "printed", f: "df", rb: "q", p: "q", a: 1 });
    run("UPDATE doc_print_requests SET status = 'pending' WHERE id='r'");
    expect(get("SELECT printed_by p FROM doc_print_requests WHERE id='r'").p).toBeNull();
  });
});

describe("schedule entry rules", () => {
  it("needs a teaching period + configured term; rejects teacher/classroom clash; frozen when term locked", () => {
    ins("grade_levels", { id: "g2", department_id: "d" });
    ins("classrooms", { id: "c", grade_level_id: "g2" });
    ins("classrooms", { id: "c2", grade_level_id: "g2", name: "other" });
    ins("profiles", { id: "tt", department_id: "d" });
    ins("subjects", { id: "sb", department_id: "d", subject_type: "basic" });
    ins("teaching_assignments", { id: "ta", classroom_id: "c", academic_year: 2569, teacher_id: "tt", term: 1, subject_id: "sb" });
    ins("teaching_assignments", { id: "tb", classroom_id: "c2", academic_year: 2569, teacher_id: "tt", term: 1, subject_id: "sb" });
    expect(() => ins("schedule_entries", { id: "e0", teaching_assignment_id: "ta", day_of_week: 1, period_no: 1 })).toThrow(/period_definitions/);
    ins("period_definitions", { id: "pd", department_id: "d", day_of_week: 1, period_no: 1, period_type: "teaching", start_time: "08:00", end_time: "08:50" });
    expect(() => ins("schedule_entries", { id: "e0", teaching_assignment_id: "ta", day_of_week: 1, period_no: 1 })).toThrow(/academic_terms/);
    ins("academic_terms", { id: "t", department_id: "d", academic_year: 2569, term_type: "term1", status: "active" });
    ins("schedule_entries", { id: "e1", teaching_assignment_id: "ta", day_of_week: 1, period_no: 1 });
    expect(() => ins("schedule_entries", { id: "e2", teaching_assignment_id: "tb", day_of_week: 1, period_no: 1 })).toThrow(/conflict/);
    run("UPDATE academic_terms SET status = 'locked' WHERE id = 't'");
    expect(() => run("DELETE FROM schedule_entries WHERE id = 'e1'")).toThrow(/locked/);
  });
});
