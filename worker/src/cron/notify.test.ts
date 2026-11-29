// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { schemaDb } from "../api/testdb";
import { drainLineNotifications, enqueueAttendanceDigests, enqueueClockInReminders, enqueueCoverDigests, enqueueDueAssignmentNotifications } from "./notify";

let raw: ReturnType<typeof schemaDb>["raw"];
let d1: D1Database;
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
const rows = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as Record<string, any>[];
function ins(table: string, v: Record<string, unknown>) {
  const cols = raw.prepare(`SELECT name, type, "notnull" nn, dflt_value d, pk FROM pragma_table_info('${table}')`).all() as { name: string; type: string; nn: number; d: unknown; pk: number }[];
  const row: Record<string, unknown> = { ...v };
  for (const c of cols) if (!(c.name in row) && c.nn && c.d === null && !c.pk) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 1 : "x";
  run(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, ...Object.values(row));
}
const msgs = () => rows("SELECT profile_id, message FROM line_notifications ORDER BY profile_id, message").map((r) => `${r.profile_id}: ${r.message}`);
beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  d1 = t.d1;
  run("INSERT INTO departments(id,code,name) VALUES ('d','SEC','มัธยม')");
});

describe("enqueue due assignment notifications", () => {
  beforeEach(() => {
    for (const id of ["u1", "u2", "par", "u-out"]) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?,?,'L','d')", id, id);
    ins("students", { id: "s1", student_code: "1", profile_id: "u1", status: "studying" });
    ins("students", { id: "s2", student_code: "2", profile_id: "u2", status: "studying" });
    ins("students", { id: "s3", student_code: "3", profile_id: "u-out", status: "graduated" });
    ins("student_classroom_enrollments", { student_id: "s1", classroom_id: "c", academic_year: 2569 });
    ins("student_classroom_enrollments", { student_id: "s2", classroom_id: "c", academic_year: 2569 });
    ins("student_classroom_enrollments", { student_id: "s3", classroom_id: "c", academic_year: 2569 });
    run("INSERT INTO guardianships(parent_id, student_id) VALUES ('par', 's1'), ('par', 's2')");
    ins("teaching_assignments", { id: "ta", classroom_id: "c", academic_year: 2569 });
  });
  it("tells the class and the parents (once each) when a scheduled post goes live, and never again", async () => {
    ins("score_items", { id: "i1", teaching_assignment_id: "ta", kind: "collect", label: "ใบงาน 1", description: "do it", due_date: "2026-12-05", publish_at: "2026-11-30T00:00:00.000Z" });
    ins("score_items", { id: "i2", teaching_assignment_id: "ta", kind: "collect", label: "later", description: "x", publish_at: "2026-12-30T00:00:00.000Z" }); // not yet
    ins("score_items", { id: "i3", teaching_assignment_id: "ta", kind: "collect", label: "no text", publish_at: "2026-11-30T00:00:00.000Z" }); // no description: not published
    await enqueueDueAssignmentNotifications(d1, { iso: "2026-11-30T03:00:00.000Z" });
    const m = "มีงานใหม่: ใบงาน 1 (กำหนดส่ง 05/12/2026)";
    expect(msgs()).toEqual([`par: ${m}`, `u1: ${m}`, `u2: ${m}`]); // the graduated student gets nothing
    expect(rows("SELECT DISTINCT score_item_id FROM line_notifications")).toEqual([{ score_item_id: "i1" }]);
    expect(rows("SELECT id, notified_at FROM score_items ORDER BY id").map((r) => !!r.notified_at)).toEqual([true, false, false]);
    await enqueueDueAssignmentNotifications(d1, { iso: "2026-11-30T04:00:00.000Z" });
    expect(msgs()).toHaveLength(3);
  });
});

describe("clock-in reminders", () => {
  beforeEach(() => {
    run("INSERT INTO profiles(id,first_name,last_name,department_id,is_active) VALUES ('t1','a','b','d',1), ('t2','a','b','d',1), ('t3','a','b','d',1), ('t4','a','b','d',0)");
    run("INSERT INTO profile_roles(profile_id, role) VALUES ('t1','teacher'), ('t2','teacher'), ('t3','teacher'), ('t4','teacher')");
    ins("school_settings", { id: 1, time_tracking_roles: '["teacher","cashier"]' });
    ins("department_settings", { department_id: "d", work_start_time: "08:00:00" });
  });
  const at = (bangkok: string) => ({ iso: new Date(Date.parse(bangkok + "Z") - 7 * 3600e3).toISOString() }); // Bangkok wall time -> instant
  it("reminds once, in the 15 minutes before work, only those who have not clocked in or taken leave", async () => {
    ins("time_clock_records", { profile_id: "t2", date: "2026-11-30", clock_in_time: "2026-11-30T00:40:00.000Z" });
    ins("leave_requests", { profile_id: "t3", status: "approved", start_date: "2026-11-29", end_date: "2026-12-01" });
    await enqueueClockInReminders(d1, at("2026-11-30T07:44:00")); // too early
    expect(msgs()).toEqual([]);
    await enqueueClockInReminders(d1, at("2026-11-30T07:50:00"));
    expect(msgs()).toEqual(["t1: ใกล้ถึงเวลาเข้างาน 08:00 น. อย่าลืมเช็คอินก่อนเวลาเพื่อไม่ให้ถูกบันทึกว่าสาย"]);
    await enqueueClockInReminders(d1, at("2026-11-30T07:55:00")); // already reminded today
    expect(msgs()).toHaveLength(1);
    await enqueueClockInReminders(d1, at("2026-11-30T08:00:00")); // work has started
    expect(msgs()).toHaveLength(1);
  });
  it("is silent on weekends and on days the school is closed to staff", async () => {
    await enqueueClockInReminders(d1, at("2026-11-29T07:50:00")); // Sunday
    expect(msgs()).toEqual([]);
    ins("academic_events", { name: "หยุด", event_type: "holiday", start_date: "2026-11-30", end_date: "2026-11-30", staff_attend: 0 });
    await enqueueClockInReminders(d1, at("2026-11-30T07:50:00"));
    expect(msgs()).toEqual([]);
    run("DELETE FROM academic_events");
    ins("academic_events", { name: "หยุดเฉพาะแผนกอื่น", event_type: "holiday", start_date: "2026-11-30", end_date: "2026-11-30", staff_attend: 0, id: "ev" });
    run("INSERT INTO academic_event_departments(event_id, department_id) VALUES ('ev', 'other')");
    await enqueueClockInReminders(d1, at("2026-11-30T07:50:00"));
    expect(msgs().map((m) => m.split(":")[0])).toEqual(["t1", "t2", "t3"]); // an event for another department does not close this one (no leave / clock-in rows in this test)
  });
});

describe("attendance digests", () => {
  beforeEach(() => {
    run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES ('head','a','b','d'), ('admin','a','b',NULL), ('other-head','a','b','d2')");
    ins("position_titles", { id: "pt" });
    run("INSERT INTO profile_roles(profile_id, role, position_title_id) VALUES ('head','dept_head','pt'), ('admin','super_admin',NULL), ('other-head','dept_head','pt')");
    ins("grade_levels", { id: "g", department_id: "d" });
    ins("classrooms", { id: "c", grade_level_id: "g" });
    for (const [i, st] of ["present", "present", "late", "absent", "leave"].entries()) ins("attendance_records", { student_id: `s${i}`, classroom_id: "c", date: "2026-11-30", status: st });
    ins("department_settings", { department_id: "d", attendance_digest_time: "15:00:00" });
    ins("school_settings", { id: 1, attendance_digest_time: "15:30:00", time_tracking_roles: "[]" });
  });
  const at = (bangkok: string) => ({ iso: new Date(Date.parse(bangkok + "Z") - 7 * 3600e3).toISOString() });
  it("sends each digest once a day after its time, to the department heads / the admins", async () => {
    await enqueueAttendanceDigests(d1, at("2026-11-30T14:59:00"));
    expect(msgs()).toEqual([]);
    await enqueueAttendanceDigests(d1, at("2026-11-30T15:10:00"));
    expect(msgs()).toEqual(["head: สรุปการมาเรียนวันนี้ (มัธยม): มา 2 สาย 1 ขาด 1 ลา 1 (จาก 5 คน)"]);
    await enqueueAttendanceDigests(d1, at("2026-11-30T15:40:00"));
    expect(msgs()).toEqual(["admin: สรุปการมาเรียนวันนี้ (ทั้งโรงเรียน): มา 2 สาย 1 ขาด 1 ลา 1 (จาก 5 คน)", "head: สรุปการมาเรียนวันนี้ (มัธยม): มา 2 สาย 1 ขาด 1 ลา 1 (จาก 5 คน)"]);
    await enqueueAttendanceDigests(d1, at("2026-11-30T16:00:00"));
    expect(msgs()).toHaveLength(2);
    expect(rows("SELECT attendance_digest_last_sent AS d FROM department_settings")).toEqual([{ d: "2026-11-30" }]);
  });
  it("sends nothing (and does not mark the day) when nobody was recorded, or on a day without school for students", async () => {
    await enqueueAttendanceDigests(d1, at("2026-12-01T15:10:00")); // no records that day
    expect(msgs()).toEqual([]);
    expect(rows("SELECT attendance_digest_last_sent AS d FROM department_settings")).toEqual([{ d: null }]);
    ins("academic_events", { name: "สอบ", event_type: "holiday", start_date: "2026-11-30", end_date: "2026-11-30", students_attend: 0 });
    await enqueueAttendanceDigests(d1, at("2026-11-30T15:10:00"));
    expect(msgs()).toEqual([]);
  });
  it("staff digest counts the people who must clock in", async () => {
    run("INSERT INTO profiles(id,first_name,last_name,department_id,is_active) VALUES ('t1','a','b','d',1), ('t2','a','b','d',1), ('t3','a','b','d',1)");
    run("INSERT INTO profile_roles(profile_id, role) VALUES ('t1','teacher'), ('t2','teacher'), ('t3','teacher')");
    run("UPDATE school_settings SET time_tracking_roles = '[\"teacher\"]'");
    ins("department_settings", { department_id: "d2", work_start_time: "08:00:00" });
    run("UPDATE department_settings SET work_start_time = '08:00:00', staff_attendance_digest_time = '10:00:00' WHERE department_id = 'd'");
    ins("time_clock_records", { profile_id: "t1", date: "2026-11-30", clock_in_time: "2026-11-30T00:50:00.000Z" }); // 07:50: present
    ins("time_clock_records", { profile_id: "t2", date: "2026-11-30", clock_in_time: "2026-11-30T01:30:00.000Z" }); // 08:30: late
    ins("leave_requests", { profile_id: "t3", status: "approved", start_date: "2026-11-30", end_date: "2026-11-30" }); // t3: leave
    run("UPDATE department_settings SET attendance_digest_time = NULL");
    run("UPDATE school_settings SET attendance_digest_time = NULL");
    await enqueueAttendanceDigests(d1, at("2026-11-30T10:05:00"));
    expect(msgs()).toEqual(["head: สรุปการเข้างานวันนี้ (มัธยม): มา 1 สาย 1 ขาด 0 ลา 1 (จาก 3 คน)"]);
  });
});

describe("cover digests", () => {
  const at = (bangkok: string) => ({ iso: new Date(Date.parse(bangkok + "Z") - 7 * 3600e3).toISOString() });
  beforeEach(() => {
    run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES ('owner','ครูก','b','d'), ('cover','ครูข','b','d'), ('admin','a','b',NULL)");
    run("INSERT INTO profile_roles(profile_id, role) VALUES ('admin','super_admin'), ('owner','teacher'), ('cover','teacher')");
    ins("grade_levels", { id: "g", name: "ม.1", department_id: "d" });
    ins("classrooms", { id: "c", name: "1", grade_level_id: "g" });
    ins("classroom_homeroom_teachers", { classroom_id: "c", teacher_id: "owner", academic_year: 2569 });
    ins("leave_requests", { id: "lv", profile_id: "owner", status: "approved", start_date: "2026-11-30", end_date: "2026-12-01" });
  });
  it("morning: admins hear about uncovered duties, the cover is reminded; runs once per slot and day", async () => {
    await enqueueCoverDigests(d1, at("2026-11-30T06:00:00")); // too early
    expect(msgs()).toEqual([]);
    await enqueueCoverDigests(d1, at("2026-11-30T07:00:00"));
    expect(msgs()).toEqual(["admin: ยังไม่มีครูแทนเช็คชื่อวันนี้ 1 รายการ: ครูก (เช็คชื่อเข้าแถว ม.1/1)"]);
    await enqueueCoverDigests(d1, at("2026-11-30T07:30:00"));
    expect(msgs()).toHaveLength(1);
  });
  it("a confirmed cover removes the duty from the admin message and gets its own reminder; evening looks at tomorrow", async () => {
    ins("attendance_covers", { leave_request_id: "lv", date: "2026-11-30", classroom_id: "c", cover_staff_id: "cover", status: "confirmed" });
    await enqueueCoverDigests(d1, at("2026-11-30T07:00:00"));
    expect(msgs()).toEqual(["cover: วันนี้คุณต้องเช็คชื่อแทน: เช็คชื่อเข้าแถว ม.1/1"]);
    await enqueueCoverDigests(d1, at("2026-11-30T17:00:00")); // tomorrow, 2026-12-01: still on leave, no cover
    expect(msgs()).toContain("admin: ยังไม่มีครูแทนเช็คชื่อพรุ่งนี้ 1 รายการ: ครูก (เช็คชื่อเข้าแถว ม.1/1)");
  });
  it("does nothing when the day has no school", async () => {
    await enqueueCoverDigests(d1, at("2026-11-28T07:00:00")); // Saturday
    expect(msgs()).toEqual([]);
  });
});

describe("drain", () => {
  const send = (profile: string, message = "hello") => run("INSERT INTO line_notifications(profile_id, message) VALUES (?, ?)", profile, message);
  const row = () => rows("SELECT profile_id, status, error, sent_at FROM line_notifications ORDER BY profile_id");
  const clock = { iso: "2026-11-30T05:00:00.000Z" };
  beforeEach(() => {
    run("INSERT INTO profiles(id,first_name,last_name,line_user_id,line_notifications_enabled) VALUES ('linked','a','b','U123',1), ('off','a','b','U456',0), ('none','a','b',NULL,1)");
  });
  const fakeLine = (status = 200) => { const calls: any[] = []; return { calls, f: (async (u: string, init: RequestInit) => { calls.push({ u, init }); return new Response(status === 200 ? "{}" : "bad token", { status }); }) as unknown as typeof fetch }; };

  it("delivers over LINE and records why the others failed", async () => {
    send("linked"); send("off"); send("none");
    const { calls, f } = fakeLine();
    expect(await drainLineNotifications(d1, { LINE_CHANNEL_ACCESS_TOKEN: "tok" }, clock, f)).toBe(3);
    expect(row()).toEqual([
      { profile_id: "linked", status: "sent", error: null, sent_at: clock.iso },
      { profile_id: "none", status: "error", error: "no line_user_id", sent_at: null },
      { profile_id: "off", status: "error", error: "line disabled", sent_at: null },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0].u).toBe("https://api.line.me/v2/bot/message/push");
    expect(calls[0].init.headers.authorization).toBe("Bearer tok");
    expect(JSON.parse(calls[0].init.body)).toEqual({ to: "U123", messages: [{ type: "text", text: "hello" }] });
    expect(await drainLineNotifications(d1, {}, clock, f)).toBe(0); // nothing pending any more
  });

  it("keeps the LINE error text; leaves rows other runs have claimed alone; takes 100 at a time", async () => {
    send("linked");
    run("INSERT INTO line_notifications(profile_id, message, status) VALUES ('linked', 'claimed by another run', 'sending')");
    expect(await drainLineNotifications(d1, {}, clock, fakeLine(401).f)).toBe(1);
    expect(row().map((r) => r.status).sort()).toEqual(["error", "sending"]);
    expect(rows("SELECT error FROM line_notifications WHERE status = 'error'")).toEqual([{ error: "line: bad token" }]);
    for (let i = 0; i < 120; i++) send("none", `m${i}`);
    expect(await drainLineNotifications(d1, {}, clock, fakeLine().f)).toBe(100);
  });

  it("also sends web push; a gone subscription is deleted; push alone is enough for 'sent'", async () => {
    const { subtle } = crypto;
    const ec = (await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign"])) as CryptoKeyPair;
    const jwk = (await subtle.exportKey("jwk", ec.privateKey)) as JsonWebKey;
    const pub = new Uint8Array((await subtle.exportKey("raw", ec.publicKey)) as ArrayBuffer);
    const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    const uaKey = (await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair;
    const uaPub = new Uint8Array((await subtle.exportKey("raw", uaKey.publicKey)) as ArrayBuffer);
    const sub = (id: string, endpoint: string) => run("INSERT INTO push_subscriptions(id, profile_id, endpoint, p256dh, auth) VALUES (?, 'none', ?, ?, ?)", id, endpoint, b64(uaPub), b64(crypto.getRandomValues(new Uint8Array(16))));
    sub("alive", "https://push.example/alive"); sub("dead", "https://push.example/dead");
    send("none");
    const f = (async (u: string) => new Response("", { status: u.endsWith("dead") ? 410 : 201 })) as unknown as typeof fetch;
    await drainLineNotifications(d1, { VAPID_PUBLIC_KEY: b64(pub), VAPID_PRIVATE_KEY: jwk.d!, VAPID_SUBJECT: "mailto:x@y.z" }, clock, f);
    expect(row()).toEqual([{ profile_id: "none", status: "sent", error: null, sent_at: clock.iso }]);
    expect(rows("SELECT id FROM push_subscriptions")).toEqual([{ id: "alive" }]);
  });
});
