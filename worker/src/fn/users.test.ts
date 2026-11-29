// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiEnv } from "../api/query";
import { schemaDb } from "../api/testdb";
import { verifyPassword } from "../auth/password";
import { handleFn } from "./index";

let raw: ReturnType<typeof schemaDb>["raw"];
let env: ApiEnv & { SUPABASE_SERVICE_ROLE_KEY?: string };
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
const rows = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as Record<string, any>[];
const token = (sub: string) => `h.${btoa(JSON.stringify({ sub, session_id: "s" }))}.s`;
async function call(name: string, as: string | null, body: unknown) {
  const res = await handleFn(new Request("https://w.test/fn/" + name, { method: "POST", headers: as ? { authorization: `Bearer ${token(as)}`, "user-agent": "UA" } : {}, body: JSON.stringify(body) }), env, name);
  return { status: res.status, body: (await res.json()) as any };
}
function ins(table: string, v: Record<string, unknown>) {
  const cols = raw.prepare(`SELECT name, type, "notnull" nn, dflt_value d, pk FROM pragma_table_info('${table}')`).all() as { name: string; type: string; nn: number; d: unknown; pk: number }[];
  const row: Record<string, unknown> = { ...v };
  for (const c of cols) if (!(c.name in row) && c.nn && c.d === null && !c.pk) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 1 : "x";
  run(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, ...Object.values(row));
}
const person = (over: object = {}) => ({ kind: "staff", loginId: "0812345678", password: "secret1", mustChangePassword: true, prefix: "นาย", first_name: "สมชาย", last_name: "ใจดี", email: null, national_id: null, date_of_birth: "1990-01-02", department_id: null, roles: ["teacher"], positionTitleIds: [], teacher_code: "T1", learning_area_id: null, ...over });

beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "https://sb.test", SUPABASE_ANON_KEY: "x" };
  vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => Response.json({ id: JSON.parse(atob(((init.headers as Record<string, string>).authorization ?? "").slice(7).split(".")[1]!)).sub }));
  run("INSERT INTO departments(id,code,name) VALUES ('d','A','A')");
  run("INSERT INTO users (id, email) VALUES ('admin', 'admin@staff.helix.internal'), ('teach', 't@staff.helix.internal')");
  run("INSERT INTO profiles(id,first_name,last_name) VALUES ('admin','A','B'), ('teach','T','B')");
  run("INSERT INTO profile_roles(profile_id, role) VALUES ('admin','super_admin'), ('teach','teacher')");
});
afterEach(() => vi.unstubAllGlobals());

describe("invite-user", () => {
  it("only a super admin; creates the login, profile and roles in one go; the password verifies", async () => {
    expect((await call("invite-user", "teach", { users: [person()] })).status).toBe(403);
    expect((await call("invite-user", null, { users: [person()] })).status).toBe(401);
    const r = await call("invite-user", "admin", { users: [person()] });
    expect(r).toMatchObject({ status: 200, body: { inserted: 1, skipped: [] } });
    const u = rows("SELECT id, email, password_hash FROM users WHERE email = '0812345678@staff.helix.internal'")[0]!;
    expect((await verifyPassword("secret1", u.password_hash)).ok).toBe(true);
    expect(rows("SELECT first_name, phone, must_change_password FROM profiles WHERE id = ?", u.id)).toEqual([{ first_name: "สมชาย", phone: "0812345678", must_change_password: 1 }]);
    expect(rows("SELECT role FROM profile_roles WHERE profile_id = ?", u.id)).toEqual([{ role: "teacher" }]);
  });

  it("a student is linked to the roster row; a duplicate login is skipped without leaving anything behind; the rest still go in", async () => {
    run("INSERT INTO students(id, student_code, first_name, last_name, department_id) VALUES ('s1', '12345', 'a', 'b', 'd')");
    const r = await call("invite-user", "admin", { users: [person({ kind: "student", loginId: "12345", roles: [], studentRowId: "s1", phone: undefined }), person({ kind: "student", loginId: "12345" }), person({ loginId: "0899999999", teacher_code: "T2" })] });
    expect(r.body.skipped.map((x: any) => x.reason)).toEqual(["A user with this email address has already been registered"]);
    expect(r.body.inserted).toBe(2);
    expect(r.body.skipped).toEqual([{ loginId: "12345", reason: "A user with this email address has already been registered" }]);
    const stu = rows("SELECT profile_id FROM students WHERE id = 's1'")[0]!;
    expect(stu.profile_id).toBeTruthy();
    expect(rows("SELECT role FROM profile_roles WHERE profile_id = ?", stu.profile_id)).toEqual([{ role: "student" }]);
    expect(rows("SELECT COUNT(*) AS n FROM profiles").at(0)!.n).toBe(4); // admin, teach + 2 new; the duplicate left no orphan
    expect(rows("SELECT COUNT(*) AS n FROM users").at(0)!.n).toBe(4);
  });

  it("a failing profile (bad data) rolls the account back too; empty input is refused", async () => {
    run("INSERT INTO profiles(id, first_name, last_name, teacher_code) VALUES ('x', 'a', 'b', 'DUP')");
    const r = await call("invite-user", "admin", { users: [person({ teacher_code: "DUP" })] });
    expect(r.body.inserted).toBe(0);
    expect(rows("SELECT COUNT(*) AS n FROM users WHERE email LIKE '0812345678%'")[0]!.n).toBe(0);
    expect((await call("invite-user", "admin", { users: [] })).status).toBe(400);
  });
});

describe("delete-user", () => {
  it("deletes the account and (by cascade) the profile; not yourself; not someone with records, and says what blocks it", async () => {
    expect((await call("delete-user", "admin", { userId: "admin" })).body).toEqual({ error: "cannot delete yourself" });
    expect((await call("delete-user", "teach", { userId: "admin" })).status).toBe(403);
    run("INSERT INTO users (id, email) VALUES ('t2', 't2@staff.helix.internal')");
    run("INSERT INTO profiles(id,first_name,last_name) VALUES ('t2','a','b')");
    raw.exec("PRAGMA foreign_keys = ON");
    expect((await call("delete-user", "admin", { userId: "t2" })).body).toEqual({ ok: true });
    expect(rows("SELECT id FROM profiles WHERE id = 't2'")).toEqual([]);
    // 'teach' is a homeroom teacher
    ins("grade_levels", { id: "g", name: "ม.1", department_id: "d" });
    ins("classrooms", { id: "c", name: "1", grade_level_id: "g" });
    run("INSERT INTO classroom_homeroom_teachers(classroom_id, teacher_id, academic_year) VALUES ('c', 'teach', 2569)");
    const r = await call("delete-user", "admin", { userId: "teach" });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("ครูประจำชั้น 1 รายการ");
    expect(rows("SELECT id FROM users WHERE id = 'teach'")).toHaveLength(1);
  });
});

describe("update-user-phone", () => {
  it("staff: the login id changes with the phone; a taken number is refused and nothing changes; students only change the profile", async () => {
    run("UPDATE profiles SET phone = '0800000000' WHERE id = 'teach'");
    expect((await call("update-user-phone", "admin", { userId: "teach", phone: "081-111-1111" })).body).toEqual({ ok: true });
    expect(rows("SELECT email FROM users WHERE id = 'teach'")).toEqual([{ email: "0811111111@staff.helix.internal" }]);
    expect(rows("SELECT phone FROM profiles WHERE id = 'teach'")).toEqual([{ phone: "0811111111" }]);
    run("INSERT INTO users (id, email) VALUES ('o', '0822222222@staff.helix.internal')");
    expect((await call("update-user-phone", "admin", { userId: "teach", phone: "0822222222" })).body).toEqual({ error: "เบอร์โทรนี้ถูกใช้เป็นรหัสเข้าระบบแล้ว" });
    expect(rows("SELECT phone FROM profiles WHERE id = 'teach'")).toEqual([{ phone: "0811111111" }]);
    expect((await call("update-user-phone", "admin", { userId: "teach", phone: "12345" })).status).toBe(400);
    expect((await call("update-user-phone", "admin", { userId: "teach", phone: null })).body.error).toContain("บุคลากรต้องมีเบอร์โทร");
    run("INSERT INTO profiles(id,first_name,last_name) VALUES ('stu','a','b')");
    run("INSERT INTO profile_roles(profile_id, role) VALUES ('stu','student')");
    expect((await call("update-user-phone", "admin", { userId: "stu", phone: null })).body).toEqual({ ok: true });
  });
});

describe("reset-password", () => {
  const ask = (over: object = {}) => call("reset-password", null, { loginId: "12345", nationalId: "1-2345 6789", dateOfBirth: "2010-05-05", newPassword: "newpass1", ...over });
  beforeEach(() => {
    run("INSERT INTO users (id, email, password_hash) VALUES ('stu', '12345@students.helix.internal', 'old')");
    run("INSERT INTO profiles(id,first_name,last_name,national_id,date_of_birth) VALUES ('stu','a','b','123456789','2010-05-05')");
    run("INSERT INTO students(id, student_code, first_name, last_name, profile_id, date_of_birth, department_id) VALUES ('s1','12345','a','b','stu','2010-05-05','d')");
  });
  it("a student who proves national id and birth date can set a new password; the attempt counter is cleared", async () => {
    run("INSERT INTO password_reset_attempts(login_id, attempt_count) VALUES ('12345', 2)");
    expect((await ask()).body).toEqual({ success: true });
    expect((await verifyPassword("newpass1", rows("SELECT password_hash h FROM users WHERE id = 'stu'")[0]!.h)).ok).toBe(true);
    expect(rows("SELECT * FROM password_reset_attempts")).toEqual([]);
  });
  it("wrong facts give one generic answer and count; the sixth try in the window is refused even with the right facts", async () => {
    for (let i = 0; i < 5; i++) expect(await ask({ dateOfBirth: "2010-05-06" })).toMatchObject({ status: 400, body: { error: "ข้อมูลไม่ถูกต้อง" } });
    expect(rows("SELECT attempt_count FROM password_reset_attempts")).toEqual([{ attempt_count: 5 }]);
    expect((await ask()).status).toBe(429);
    run("UPDATE password_reset_attempts SET first_attempt_at = '2020-01-01T00:00:00.000Z'"); // window over
    expect((await ask()).status).toBe(200);
  });
  it("is refused while a strict exam is open for the student, and the attempt is logged", async () => {
    ins("exam_topic_sets", { id: "ts", approval_status: "approved", teacher_id: "teach" });
    const open = new Date(Date.now() - 3600e3).toISOString(), close = new Date(Date.now() + 3600e3).toISOString();
    ins("exam_sessions", { id: "e1", topic_set_id: "ts", teacher_id: "teach", opens_at: open, closes_at: close, strict_mode: 1, is_enabled: 1 });
    ins("teaching_assignments", { id: "ta", classroom_id: "c", academic_year: 2569, teacher_id: "teach" });
    run("INSERT INTO exam_session_targets(session_id, teaching_assignment_id) VALUES ('e1','ta')");
    run("INSERT INTO student_classroom_enrollments(student_id, classroom_id, academic_year) VALUES ('s1','c',2569)");
    expect((await ask()).status).toBe(403);
    expect(rows("SELECT event_type, student_id FROM exam_security_events")).toEqual([{ event_type: "reset_blocked", student_id: "s1" }]);
    expect(rows("SELECT password_hash h FROM users WHERE id = 'stu'")[0]!.h).toBe("old");
  });
  it("staff are found by phone; short passwords are refused", async () => {
    run("INSERT INTO profiles(id,first_name,last_name,phone,national_id,date_of_birth) VALUES ('tt','a','b','0811111111','999','1980-01-01')");
    run("INSERT INTO users (id, email) VALUES ('tt','0811111111@staff.helix.internal')");
    expect((await ask({ loginId: "0811111111", nationalId: "999", dateOfBirth: "1980-01-01" })).status).toBe(200);
    expect((await ask({ newPassword: "123" })).status).toBe(400);
  });
});
