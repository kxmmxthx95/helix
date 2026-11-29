// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiEnv } from "../api/query";
import { schemaDb } from "../api/testdb";
import { handleRpc } from "./index";

let raw: ReturnType<typeof schemaDb>["raw"];
let env: ApiEnv;
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
const rows = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as Record<string, any>[];
function ins(table: string, v: Record<string, unknown>) {
  const cols = raw.prepare(`SELECT name, type, "notnull" nn, dflt_value d, pk FROM pragma_table_info('${table}')`).all() as { name: string; type: string; nn: number; d: unknown; pk: number }[];
  const row: Record<string, unknown> = { ...v };
  for (const c of cols) if (!(c.name in row) && c.nn && c.d === null && !c.pk) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 1 : "x";
  run(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, ...Object.values(row));
}
let n = 0;
async function rpc(name: string, sub: string, args: object = {}) {
  vi.stubGlobal("fetch", async () => Response.json({ id: sub }));
  try {
    const res = await handleRpc(new Request("https://w/rpc", { method: "POST", headers: { authorization: `Bearer t${++n}` }, body: JSON.stringify(args) }), env, name);
    return { ok: true as const, data: res.data as any };
  } catch (e: any) {
    return { ok: false as const, message: e.message as string };
  }
}
const status = () => rows("SELECT approval_status s, approval_note n, approved_by b FROM exam_topic_sets WHERE id = 'ts'")[0]!;
const notes = () => rows("SELECT profile_id p, message m FROM line_notifications ORDER BY rowid");

beforeEach(() => {
  const t = schemaDb({ rules: true });
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" };
  run("INSERT INTO departments(id,code,name) VALUES ('d','SEC','x')");
  for (const id of ["t", "h", "h2"]) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?,?,'L','d')", id, id);
  ins("position_titles", { id: "pos", code: "HEAD", name: "head" });
  run("INSERT INTO profile_roles(profile_id,role,position_title_id) VALUES ('h','dept_head','pos')");
  ins("subjects", { id: "sb", department_id: "d", subject_type: "basic", name_th: "คณิต" });
  ins("plan_subjects", { id: "ps", department_id: "d", name: "คณิต" });
  ins("grade_levels", { id: "gl0", department_id: "d" });
  ins("plan_lessons", { id: "pl", subject_id: "ps", grade_level_id: "gl0" });
  ins("plan_topics", { id: "pt", lesson_id: "pl" });
  run("UPDATE _ctx SET settings = '{\"helix.exam_approval\":\"1\"}'");
  ins("exam_topic_sets", { id: "ts", teacher_id: "t", subject_id: "sb", approval_status: "draft" });
  run("UPDATE _ctx SET settings = NULL");
  run("INSERT INTO exam_topic_set_topics(set_id, topic_id) VALUES ('ts', 'pt')");
});
afterEach(() => vi.unstubAllGlobals());

describe("topic set approval", () => {
  it("draft -> pending (only the owner, only with topics) tells the department head; head approves; teacher is told; owner cannot approve", async () => {
    expect(await rpc("submit_exam_topic_set", "h", { p_id: "ts" })).toMatchObject({ ok: false, message: "ส่งขออนุมัติไม่ได้: ไม่ใช่ชุดหัวข้อของคุณ หรือส่งไปแล้ว" });
    raw.exec("DELETE FROM exam_topic_set_topics");
    expect(await rpc("submit_exam_topic_set", "t", { p_id: "ts" })).toMatchObject({ ok: false, message: "เลือกหัวข้อการสอบอย่างน้อย 1 หัวข้อก่อนส่งขออนุมัติ" });
    run("INSERT INTO exam_topic_set_topics(set_id, topic_id) VALUES ('ts', 'pt')");
    expect((await rpc("submit_exam_topic_set", "t", { p_id: "ts" })).ok).toBe(true);
    expect(status().s).toBe("pending");
    expect(notes()).toEqual([{ p: "h", m: "t L ส่งขออนุมัติหัวข้อการสอบ คณิต รออนุมัติ" }]);
    expect(await rpc("decide_exam_topic_set", "t", { p_id: "ts", p_approve: true })).toMatchObject({ ok: false, message: "ไม่มีสิทธิ์อนุมัติ" });
    expect(await rpc("decide_exam_topic_set", "h", { p_id: "ts", p_approve: false, p_note: " " })).toMatchObject({ ok: false, message: "ใส่เหตุผลที่ไม่อนุมัติ" });
    expect((await rpc("decide_exam_topic_set", "h", { p_id: "ts", p_approve: false, p_note: " too short " })).ok).toBe(true);
    expect(status()).toEqual({ s: "rejected", n: "too short", b: "h" });
    expect(notes().at(-1)).toEqual({ p: "t", m: "หัวข้อการสอบ คณิต ไม่อนุมัติ เหตุผล: too short" });
    await rpc("submit_exam_topic_set", "t", { p_id: "ts" }); // rejected sets can be sent again
    expect((await rpc("decide_exam_topic_set", "h", { p_id: "ts", p_approve: true })).ok).toBe(true);
    expect(status().s).toBe("approved");
    expect(notes().at(-1)).toEqual({ p: "t", m: "หัวข้อการสอบ คณิต อนุมัติแล้ว เปิดสอบได้" });
    expect(await rpc("decide_exam_topic_set", "h", { p_id: "ts", p_approve: true })).toMatchObject({ ok: false, message: "ชุดหัวข้อนี้ไม่ได้อยู่ในสถานะรออนุมัติ" });
  });

  it("with no active department head the director is asked", async () => {
    run("UPDATE profile_roles SET role = 'director', position_title_id = NULL WHERE profile_id = 'h'");
    run("UPDATE profiles SET department_id = NULL WHERE id = 'h'");
    await rpc("submit_exam_topic_set", "t", { p_id: "ts" });
    expect(notes().map((x) => x.p)).toEqual(["h"]);
  });

  it("revoke: back to pending, unless a session uses the set; the owner cannot", async () => {
    run("UPDATE _ctx SET settings = '{\"helix.exam_approval\":\"1\"}'");
    run("UPDATE exam_topic_sets SET approval_status = 'approved', approved_by = 'h' WHERE id = 'ts'");
    run("UPDATE _ctx SET settings = NULL");
    expect(await rpc("revoke_exam_topic_set_approval", "t", { p_id: "ts" })).toMatchObject({ ok: false, message: "ไม่มีสิทธิ์ยกเลิกการอนุมัติ" });
    expect((await rpc("revoke_exam_topic_set_approval", "h", { p_id: "ts" })).ok).toBe(true);
    expect(status()).toMatchObject({ s: "pending", b: null });
    run("UPDATE _ctx SET settings = '{\"helix.exam_approval\":\"1\"}'");
    run("UPDATE exam_topic_sets SET approval_status = 'approved' WHERE id = 'ts'");
    run("UPDATE _ctx SET settings = NULL");
    ins("exam_sessions", { id: "e", topic_set_id: "ts", teacher_id: "t", subject_id: "sb" });
    expect(await rpc("revoke_exam_topic_set_approval", "h", { p_id: "ts" })).toMatchObject({ ok: false, message: "ยกเลิกการอนุมัติไม่ได้: เปิดห้องสอบจากชุดหัวข้อนี้แล้ว" });
  });

  it("no-exam declaration: pending for a teacher, approved at once for a department head; not for someone else's class", async () => {
    ins("classrooms", { id: "c", grade_level_id: "gl0" });
    for (const tid of ["t", "h"]) ins("teaching_assignments", { id: "ta-" + tid, teacher_id: tid, classroom_id: "c", subject_id: "sb", academic_year: 2569, term: 1 });
    expect(await rpc("submit_no_exam_set", "t", { p_assignment: "ta-h", p_exam_type: "สอบกลางภาค" })).toMatchObject({ ok: false, message: "ห้องนี้ไม่ใช่วิชาที่คุณสอน" });
    const a = await rpc("submit_no_exam_set", "t", { p_assignment: "ta-t", p_exam_type: " สอบกลางภาค ", p_round: 1 });
    const b = await rpc("submit_no_exam_set", "h", { p_assignment: "ta-h", p_exam_type: "" });
    expect(rows("SELECT id, approval_status s, no_exam, exam_type, round, approved_by b FROM exam_topic_sets WHERE no_exam ORDER BY approval_status")).toEqual([
      { id: b.data, s: "approved", no_exam: 1, exam_type: null, round: null, b: "h" },
      { id: a.data, s: "pending", no_exam: 1, exam_type: "สอบกลางภาค", round: 1, b: null },
    ]);
  });
});

describe("topics of a set are frozen while it is pending or used", () => {
  it("pending: no change; approved + unused: a teacher's edit sends it back to draft (department head's does not); used: refused", async () => {
    run("UPDATE _ctx SET settings = '{\"helix.exam_approval\":\"1\"}'");
    run("UPDATE exam_topic_sets SET approval_status = 'pending' WHERE id = 'ts'");
    run("UPDATE _ctx SET settings = NULL");
    expect(() => run("DELETE FROM exam_topic_set_topics WHERE set_id = 'ts'")).toThrow(/รออนุมัติ/);
    run("UPDATE _ctx SET settings = '{\"helix.exam_approval\":\"1\"}'");
    run("UPDATE exam_topic_sets SET approval_status = 'approved' WHERE id = 'ts'");
    run("UPDATE _ctx SET settings = NULL, uid = 't'");
    ins("plan_topics", { id: "pt2", lesson_id: "pl" });
    run("INSERT INTO exam_topic_set_topics(set_id, topic_id) VALUES ('ts', 'pt2')");
    expect(status().s).toBe("draft");
    run("UPDATE _ctx SET settings = '{\"helix.exam_approval\":\"1\"}'");
    run("UPDATE exam_topic_sets SET approval_status = 'approved' WHERE id = 'ts'");
    run("UPDATE _ctx SET settings = NULL, uid = 'h'");
    run("DELETE FROM exam_topic_set_topics WHERE topic_id = 'pt2'");
    expect(status().s).toBe("approved");
    run("UPDATE _ctx SET uid = 't'"); // used by a session: only an approver may still edit it, and not once the exam opened
    ins("exam_sessions", { id: "e", topic_set_id: "ts", teacher_id: "t", subject_id: "sb" });
    expect(() => run("DELETE FROM exam_topic_set_topics WHERE topic_id = 'pt'")).toThrow(/มีห้องสอบใช้ชุดหัวข้อนี้แล้ว/);
  });
});

describe("keep_other_sessions", () => {
  it("true for non-students and for a student with another device mid-exam; false otherwise", async () => {
    expect((await rpc("keep_other_sessions", "t")).data).toBe(true);
    run("INSERT INTO students(id,student_code,first_name,last_name,department_id,profile_id) VALUES ('s1','1','F','L','d','h2')");
    expect((await rpc("keep_other_sessions", "h2")).data).toBe(false);
    run("UPDATE _ctx SET settings = '{\"helix.exam_approval\":\"1\"}'");
    run("UPDATE exam_topic_sets SET approval_status = 'approved' WHERE id = 'ts'");
    ins("exam_sessions", { id: "e", topic_set_id: "ts", strict_mode: 1, teacher_id: "t", subject_id: "sb" });
    ins("exam_attempts", { id: "a", session_id: "e", student_id: "s1", status: "in_progress" });
    run("UPDATE exam_attempts SET holder_session = 'other-device'");
    expect((await rpc("keep_other_sessions", "h2")).data).toBe(true);
  });
});
