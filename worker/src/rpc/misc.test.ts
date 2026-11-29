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

beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" };
  run("INSERT INTO departments(id,code,name) VALUES ('d','SEC','x'),('d2','PRI','y')");
  for (const [id, d] of [["head", "d"], ["staff", "d"], ["other", "d2"], ["tch", "d"], ["stu", "d"]] as const) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?,?,'L',?)", id, id, d);
  ins("position_titles", { id: "pos", code: "HEAD", name: "head" });
  run("INSERT INTO profile_roles(profile_id,role,position_title_id) VALUES ('head','dept_head','pos')");
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('stu','student'),('tch','teacher')");
});
afterEach(() => vi.unstubAllGlobals());

describe("staff attendance overrides", () => {
  it("only managers, only for people in their department; set replaces; clear removes", async () => {
    const set = (as: string, who: string, status = "late", reason = " traffic ") => rpc("set_staff_attendance_override", as, { p_profile_id: who, p_date: "2026-11-24", p_status: status, p_reason: reason });
    expect(await set("tch", "staff")).toMatchObject({ ok: false, message: "ไม่มีสิทธิ์แก้สถานะการมาทำงาน" });
    expect(await set("head", "other")).toMatchObject({ ok: false });
    expect((await set("head", "staff")).ok).toBe(true);
    expect(rows("SELECT status, reason, set_by FROM staff_attendance_overrides")).toEqual([{ status: "late", reason: "traffic", set_by: "head" }]);
    await set("head", "staff", "present", "ok");
    expect(rows("SELECT status FROM staff_attendance_overrides")).toEqual([{ status: "present" }]);
    expect(await rpc("clear_staff_attendance_override", "tch", { p_profile_id: "staff", p_date: "2026-11-24" })).toMatchObject({ ok: false });
    await rpc("clear_staff_attendance_override", "head", { p_profile_id: "staff", p_date: "2026-11-24" });
    expect(rows("SELECT count(*) n FROM staff_attendance_overrides")[0]!.n).toBe(0);
  });
});

describe("small writers", () => {
  it("line notifications switch needs user-management rights; push subscription replaces by endpoint", async () => {
    expect(await rpc("set_line_notifications_enabled", "tch", { p_profile_id: "stu", p_enabled: false })).toMatchObject({ ok: false, message: "not authorized" });
    run("INSERT INTO profile_roles(profile_id,role) VALUES ('staff','super_admin')");
    expect((await rpc("set_line_notifications_enabled", "staff", { p_profile_id: "stu", p_enabled: false })).ok).toBe(true);
    expect(rows("SELECT line_notifications_enabled v FROM profiles WHERE id='stu'")[0]!.v).toBe(0);
    await rpc("save_push_subscription", "tch", { p_endpoint: "E", p_p256dh: "k1", p_auth: "a1" });
    await rpc("save_push_subscription", "stu", { p_endpoint: "E", p_p256dh: "k2", p_auth: "a2" });
    expect(rows("SELECT profile_id p, p256dh k FROM push_subscriptions")).toEqual([{ p: "stu", k: "k2" }]);
  });

  it("review of a teacher's document: valid status, note needed to return, reviewer rights, stamps reviewer", async () => {
    ins("doc_files", { id: "f", uploaded_by: "tch", file_path: "p" });
    const call = (as: string, st: string, note = "") => rpc("review_doc_file", as, { p_file_id: "f", p_status: st, p_note: note });
    expect(await call("head", "bogus")).toMatchObject({ ok: false, message: "invalid review status" });
    expect(await call("head", "returned", "  ")).toMatchObject({ ok: false, message: "a note is required when returning a file" });
    expect(await call("stu", "approved")).toMatchObject({ ok: false, message: "not allowed" });
    const done = await call("head", "returned", " fix typos ");
    expect(done).toEqual({ ok: true, data: null });
    expect(rows("SELECT review_status s, review_note n, reviewed_by b FROM doc_files")).toEqual([{ s: "returned", n: "fix typos", b: "head" }]);
  });
});

describe("practice exam", () => {
  beforeEach(() => {
    run("INSERT INTO students(id,student_code,first_name,last_name,department_id,profile_id) VALUES ('s1','1','F','L','d','stu')");
    ins("exam_questions", { id: "q1", question_type: "multiple_choice", subject_id: "sb", prompt: "P", points: 2 });
    ins("exam_questions", { id: "q2", question_type: "short_answer", subject_id: "sb", prompt: "P", points: 3, correct_answer: "Paris" });
    ins("exam_question_choices", { id: "ok", question_id: "q1", label: "A", position: 1, is_correct: 1 });
    ins("exam_question_choices", { id: "no", question_id: "q1", label: "B", position: 2, is_correct: 0 });
    ins("practice_sets", { id: "ps", subject_id: "sb" });
    ins("practice_attempts", { id: "pa", set_id: "ps", student_id: "s1" });
  });
  it("answers are saved, graded and totalled; resubmitting an answer replaces it; submit closes the attempt", async () => {
    const a = await rpc("save_practice_answer", "stu", { p_attempt_id: "pa", p_question_id: "q1", p_choice_id: "ok", p_short_answer: null });
    expect(a.data).toMatchObject({ attempt_id: "pa", question_id: "q1", choice_id: "ok", is_correct: true, points_awarded: 2 });
    await rpc("save_practice_answer", "stu", { p_attempt_id: "pa", p_question_id: "q2", p_choice_id: null, p_short_answer: " paris " });
    expect(rows("SELECT score FROM practice_attempts")[0]!.score).toBe(5);
    await rpc("save_practice_answer", "stu", { p_attempt_id: "pa", p_question_id: "q1", p_choice_id: "no", p_short_answer: null });
    expect(rows("SELECT score FROM practice_attempts")[0]!.score).toBe(3);
    expect(await rpc("save_practice_answer", "head", { p_attempt_id: "pa", p_question_id: "q1", p_choice_id: "ok", p_short_answer: null })).toMatchObject({ ok: false, message: "attempt not found, not yours, or already submitted" });
    expect((await rpc("submit_practice_attempt", "stu", { p_attempt_id: "pa" })).ok).toBe(true);
    expect(rows("SELECT status, submitted_at IS NOT NULL s FROM practice_attempts")).toEqual([{ status: "submitted", s: 1 }]);
    expect((await rpc("submit_practice_attempt", "stu", { p_attempt_id: "pa" })).ok).toBe(false);
  });
});
