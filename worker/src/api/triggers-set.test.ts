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
});
