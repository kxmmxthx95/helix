// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiEnv } from "../api/query";
import { schemaDb } from "../api/testdb";
import { autoSubmitExpiredExamAttempts } from "../cron/jobs";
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
/** a token the stubbed GoTrue accepts: payload carries the user and the session id */
const token = (sub: string, session: string) => `h.${btoa(JSON.stringify({ sub, session_id: session }))}.s`;
async function rpc(name: string, as: { sub: string; session: string }, args: object = {}) {
  try {
    const res = await handleRpc(new Request("https://w.test/rpc/" + name, { method: "POST", headers: { authorization: `Bearer ${token(as.sub, as.session)}`, "user-agent": "UA/1", "cf-connecting-ip": "10.1.2.3" }, body: JSON.stringify(args) }), env, name);
    return { ok: true as const, data: res.data as any };
  } catch (e: any) {
    return { ok: false as const, code: e.code as string, message: e.message as string };
  }
}
const stu = { sub: "u-stu", session: "sess-1" };
const stu2 = { sub: "u-stu", session: "sess-2" };
const teacher = { sub: "u-teacher", session: "sess-t" };

beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" };
  vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => {
    const tok = ((init.headers as Record<string, string>).authorization ?? "").slice(7);
    return Response.json({ id: JSON.parse(atob(tok.split(".")[1]!)).sub });
  });
  // a student who may read exam session "e1" (approved set, targeted at the classroom she is enrolled in)
  run("INSERT INTO departments(id,code,name) VALUES ('d','SEC','x')");
  for (const id of ["u-stu", "u-teacher"]) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?,?,'L','d')", id, id);
  run("INSERT INTO students(id,student_code,first_name,last_name,department_id,profile_id) VALUES ('s1','1','F','L','d','u-stu')");
  ins("exam_topic_sets", { id: "ts", approval_status: "approved" });
  ins("exam_sessions", { id: "e1", topic_set_id: "ts", teacher_id: "u-teacher", is_enabled: 1, strict_mode: 1 });
  ins("teaching_assignments", { id: "ta", classroom_id: "c", academic_year: 2569 });
  ins("exam_session_targets", { session_id: "e1", teaching_assignment_id: "ta" });
  ins("student_classroom_enrollments", { student_id: "s1", classroom_id: "c", academic_year: 2569 });
  run("INSERT INTO exam_session_codes(session_id, code) VALUES ('e1', '123456')");
});
afterEach(() => vi.unstubAllGlobals());

describe("verify_exam_code", () => {
  it("right code passes (and stays passed); strict mode off needs no code", async () => {
    expect((await rpc("verify_exam_code", stu, { p_session_id: "e1", p_code: " 123456 " })).data).toBe("ok");
    expect((await rpc("verify_exam_code", stu, { p_session_id: "e1", p_code: "000000" })).data).toBe("ok");
    run("UPDATE exam_sessions SET strict_mode = 0");
    expect((await rpc("verify_exam_code", stu, { p_session_id: "e1", p_code: "nope" })).data).toBe("ok");
  });
  it("five wrong codes lock; the log says code_failed x4 then code_locked; teacher unlocks", async () => {
    const out = [];
    for (let i = 0; i < 5; i++) out.push((await rpc("verify_exam_code", stu, { p_session_id: "e1", p_code: "999999" })).data);
    expect(out).toEqual(["wrong", "wrong", "wrong", "wrong", "locked"]);
    expect((await rpc("verify_exam_code", stu, { p_session_id: "e1", p_code: "123456" })).data).toBe("locked");
    expect(rows("SELECT event_type, device, ip FROM exam_security_events ORDER BY rowid").map((r) => r.event_type)).toEqual(["code_failed", "code_failed", "code_failed", "code_failed", "code_locked"]);
    expect(rows("SELECT device, ip FROM exam_security_events LIMIT 1")[0]).toEqual({ device: "UA/1", ip: "10.1.2.x" });
    expect((await rpc("unlock_exam_code", stu, { p_session_id: "e1", p_student_id: "s1" })).ok).toBe(false); // a student may not
    expect((await rpc("unlock_exam_code", teacher, { p_session_id: "e1", p_student_id: "s1" })).ok).toBe(true);
    expect((await rpc("verify_exam_code", stu, { p_session_id: "e1", p_code: "123456" })).data).toBe("ok");
    expect(rows("SELECT event_type FROM exam_security_events ORDER BY rowid DESC LIMIT 1")[0]!.event_type).toBe("code_unlocked");
  });
  it("someone who cannot read the session gets 'ไม่มีสิทธิ์'", async () => {
    const r = await rpc("verify_exam_code", { sub: "u-teacher", session: "x" }, { p_session_id: "e1", p_code: "1" }); // teacher has no student row
    expect(r).toMatchObject({ ok: false, code: "P0001", message: "ไม่มีสิทธิ์" });
  });
});

describe("claim_exam_attempt / approve_exam_takeover", () => {
  beforeEach(() => ins("exam_attempts", { id: "a1", session_id: "e1", student_id: "s1", status: "in_progress" }));
  it("first device claims; a second one is blocked while the first is active, then asks the teacher after 3 minutes of silence", async () => {
    expect((await rpc("claim_exam_attempt", stu, { p_attempt_id: "a1" })).data).toBe("ok");
    expect(rows("SELECT holder_session h FROM exam_attempts")[0]!.h).toBe("sess-1");
    expect((await rpc("claim_exam_attempt", stu, { p_attempt_id: "a1" })).data).toBe("ok"); // same device again
    expect((await rpc("claim_exam_attempt", stu2, { p_attempt_id: "a1" })).data).toBe("blocked");
    expect((await rpc("claim_exam_attempt", stu2, { p_attempt_id: "a1" })).data).toBe("blocked");
    expect(rows("SELECT count(*) n FROM exam_security_events WHERE event_type='login_blocked'")[0]!.n).toBe(1); // throttled
    run("UPDATE exam_attempts SET holder_seen_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-5 minutes')");
    expect((await rpc("claim_exam_attempt", stu2, { p_attempt_id: "a1" })).data).toBe("pending_teacher");
    expect((await rpc("claim_exam_attempt", stu2, { p_attempt_id: "a1" })).data).toBe("pending_teacher");
    expect(rows("SELECT count(*) n FROM exam_security_events WHERE event_type='takeover_requested'")[0]!.n).toBe(1);
    expect((await rpc("approve_exam_takeover", stu, { p_attempt_id: "a1" })).ok).toBe(false);
    expect((await rpc("approve_exam_takeover", teacher, { p_attempt_id: "a1" })).ok).toBe(true);
    expect(rows("SELECT holder_session h, takeover_session t FROM exam_attempts")[0]).toEqual({ h: "sess-2", t: null });
    expect((await rpc("approve_exam_takeover", teacher, { p_attempt_id: "a1" }))).toMatchObject({ ok: false, message: "ไม่มีคำขอเปลี่ยนเครื่อง" });
  });
  it("ended attempts say so; strict mode off needs no holder; strangers see 'ไม่พบการสอบ'", async () => {
    run("UPDATE exam_sessions SET strict_mode = 0");
    expect((await rpc("claim_exam_attempt", stu, { p_attempt_id: "a1" })).data).toBe("ok");
    expect(rows("SELECT holder_session h FROM exam_attempts")[0]!.h).toBeNull();
    expect(await rpc("claim_exam_attempt", teacher, { p_attempt_id: "a1" })).toMatchObject({ ok: false, message: "ไม่พบการสอบ" });
    run("UPDATE exam_attempts SET status = 'submitted'");
    expect((await rpc("claim_exam_attempt", stu, { p_attempt_id: "a1" })).data).toBe("ended");
  });
});

describe("start_exam_attempt", () => {
  beforeEach(() => {
    run("UPDATE exam_sessions SET opens_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour'), closes_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 hour'), max_attempts = 1, shuffle_questions = 0");
    for (const [q, pos] of [["q1", 1], ["q2", 2], ["q3", 3]] as const) ins("exam_session_questions", { session_id: "e1", question_id: q, position: pos, points: 1 });
    run("INSERT INTO exam_code_state (session_id, student_id, passed) VALUES ('e1', 's1', 1)");
  });
  const start = (as = stu) => rpc("start_exam_attempt", as, { p_session_id: "e1" });

  it("starts round 1 in session order, held by this device; a second start (refresh, double tap) resumes it", async () => {
    const a = await start();
    expect(a.ok && a.data).toMatchObject({ session_id: "e1", student_id: "s1", attempt_no: 1, status: "in_progress", question_order: ["q1", "q2", "q3"], holder_session: "sess-1" });
    const again = await Promise.all([start(), start()]);
    expect(again.map((r) => r.ok && r.data.id)).toEqual([a.ok && a.data.id, a.ok && a.data.id]);
    expect(rows("SELECT count(*) n FROM exam_attempts")[0]!.n).toBe(1);
  });
  it("shuffles when the room says so (same questions)", async () => {
    run("UPDATE exam_sessions SET shuffle_questions = 1");
    const a = await start();
    expect(a.ok && [...a.data.question_order].sort()).toEqual(["q1", "q2", "q3"]);
  });
  it("refuses with a reason: no attempts left (until a retake is granted), code not passed, outside the window, not the room's student, no questions", async () => {
    const refused = async (as = stu) => (await start(as)).data?.refused;
    ins("exam_attempts", { id: "old", session_id: "e1", student_id: "s1", attempt_no: 1, status: "submitted" });
    expect(await refused()).toBe("no_attempts");
    ins("exam_attempt_grants", { session_id: "e1", student_id: "s1", extra: 1 });
    expect(await start()).toMatchObject({ ok: true, data: { attempt_no: 2 } });
    raw.exec("DELETE FROM exam_attempts; DELETE FROM exam_code_state");
    expect(await refused()).toBe("need_code");
    run("UPDATE exam_sessions SET strict_mode = 0");
    expect((await start()).data.id).toBeTruthy();
    raw.exec("DELETE FROM exam_attempts");
    run("UPDATE exam_sessions SET closes_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 minute')");
    expect(await refused()).toBe("closed");
    run("UPDATE exam_sessions SET closes_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 hour')");
    expect(await refused(teacher)).toBe("denied");
    raw.exec("DELETE FROM exam_session_questions");
    expect(await refused()).toBe("no_questions");
    expect(rows("SELECT count(*) n FROM exam_attempts")[0]!.n).toBe(0);
  });
});

describe("exam_attempt_paper", () => {
  it("returns the questions of the attempt in session order, with choices, and no answer key", async () => {
    ins("exam_questions", { id: "q1", question_type: "multiple_choice", subject_id: "sb", prompt: "P1", points: 2 });
    ins("exam_questions", { id: "q2", question_type: "short_answer", subject_id: "sb", prompt: "P2", points: 1, correct_answer: "SECRET" });
    ins("exam_question_choices", { id: "c1", question_id: "q1", label: "A", position: 1, is_correct: 1 });
    ins("exam_session_questions", { session_id: "e1", question_id: "q2", position: 1, points: 1 });
    ins("exam_session_questions", { session_id: "e1", question_id: "q1", position: 2, points: 2 });
    ins("exam_attempts", { id: "a1", session_id: "e1", student_id: "s1", status: "in_progress", question_order: JSON.stringify(["q1", "q2"]) });
    const r = await rpc("exam_attempt_paper", stu, { p_attempt_id: "a1" });
    expect(r.ok && r.data.questions.map((q: any) => q.id)).toEqual(["q2", "q1"]);
    expect(JSON.stringify(r)).not.toMatch(/SECRET|is_correct/);
    expect(r.ok && r.data.choices).toMatchObject([{ id: "c1", question_id: "q1", label: "A", position: 1 }]);
    expect(r.ok && Object.keys(r.data.choices[0]).sort()).toEqual(["id", "label", "label_json", "position", "question_id"]);
    expect(r.ok && r.data.answers).toEqual([]);
    ins("exam_attempt_answers", { attempt_id: "a1", question_id: "q1", choice_id: "c1" });
    expect((await rpc("exam_attempt_paper", stu, { p_attempt_id: "a1" })).data.answers).toEqual([{ question_id: "q1", choice_id: "c1", short_answer: null }]);
    expect(await rpc("exam_attempt_paper", teacher, { p_attempt_id: "a1" })).toMatchObject({ ok: false, message: "ไม่พบการสอบที่กำลังทำ" });
  });
});

describe("save_exam_answers / submit_exam_attempt", () => {
  beforeEach(() => {
    ins("exam_questions", { id: "q1", question_type: "multiple_choice", subject_id: "sb", prompt: "P1", points: 2 });
    ins("exam_questions", { id: "q2", question_type: "short_answer", subject_id: "sb", prompt: "P2", points: 3, correct_answer: " Bangkok " });
    ins("exam_questions", { id: "q3", question_type: "multiple_choice", subject_id: "sb", prompt: "P3", points: 1 });
    ins("exam_question_choices", { id: "c-right", question_id: "q1", label: "A", position: 1, is_correct: 1 });
    ins("exam_question_choices", { id: "c-wrong", question_id: "q1", label: "B", position: 2, is_correct: 0 });
    ins("exam_question_choices", { id: "c-q3", question_id: "q3", label: "A", position: 1, is_correct: 1 });
    for (const [q, pos, pts] of [["q1", 1, 2], ["q2", 2, 3], ["q3", 3, 1]] as const) ins("exam_session_questions", { session_id: "e1", question_id: q, position: pos, points: pts });
    ins("exam_attempts", { id: "a1", session_id: "e1", student_id: "s1", status: "in_progress", question_order: JSON.stringify(["q1", "q2"]), holder_session: "sess-1" });
  });
  const answers = () => rows("SELECT question_id q, choice_id c, short_answer s, is_correct ok, points_awarded p FROM exam_attempt_answers ORDER BY question_id");

  it("saves answers, ignores questions outside the attempt, drops a choice that belongs to another question, upserts", async () => {
    expect((await rpc("save_exam_answers", stu, { p_attempt_id: "a1", p_answers: [{ question_id: "q1", choice_id: "c-wrong" }, { question_id: "q2", short_answer: "x".repeat(2500) }, { question_id: "q3", choice_id: "c-q3" }] })).ok).toBe(true);
    expect(answers().map((a) => [a.q, a.c, a.s?.length ?? null])).toEqual([["q1", "c-wrong", null], ["q2", null, 2000]]);
    await rpc("save_exam_answers", stu, { p_attempt_id: "a1", p_answers: [{ question_id: "q1", choice_id: "c-q3" }] }); // not q1's choice
    expect(answers()[0]).toMatchObject({ q: "q1", c: null });
    expect((await rpc("save_exam_answers", stu, { p_attempt_id: "a1", p_answers: "nope" })).ok).toBe(true); // not an array: nothing happens
  });
  it("refuses another device (strict mode), another student, and ended attempts", async () => {
    expect(await rpc("save_exam_answers", stu2, { p_attempt_id: "a1", p_answers: [] })).toMatchObject({ ok: false, message: "การสอบนี้กำลังใช้งานในอุปกรณ์อื่น" });
    expect(await rpc("save_exam_answers", teacher, { p_attempt_id: "a1", p_answers: [] })).toMatchObject({ ok: false, message: "attempt not found, not yours, or already submitted" });
    run("UPDATE exam_attempts SET status = 'submitted'");
    expect(await rpc("submit_exam_attempt", stu, { p_attempt_id: "a1" })).toMatchObject({ ok: false });
  });
  it("keeps the graded answer when a pending autosave reaches D1 after submission", async () => {
    const db = env.DB!;
    const batch = db.batch.bind(db);
    const delayed = vi.spyOn(db, "batch").mockImplementationOnce(async (list) => {
      delayed.mockRestore();
      const submitted = await rpc("submit_exam_attempt", stu, { p_attempt_id: "a1", p_answers: [{ question_id: "q1", choice_id: "c-right" }] });
      expect(submitted.ok).toBe(true);
      return batch(list);
    });
    await rpc("save_exam_answers", stu, { p_attempt_id: "a1", p_answers: [{ question_id: "q1", choice_id: "c-wrong" }] });
    expect(answers()).toEqual([{ q: "q1", c: "c-right", s: null, ok: 1, p: 2 }]);
  });
  it("uses only the room closing time when no duration is set", async () => {
    run("UPDATE exam_sessions SET duration_minutes = NULL, closes_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 day')");
    run("UPDATE exam_attempts SET started_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-90 days')");
    expect((await rpc("submit_exam_attempt", stu, { p_attempt_id: "a1" })).ok).toBe(true);
  });
  it("time up: answers are still taken for a minute after the deadline (the device's own submit), then refused", async () => {
    const at = (mins: number) => `strftime('%Y-%m-%dT%H:%M:%fZ','now','${mins} minutes')`;
    run(`UPDATE exam_sessions SET closes_at = ${at(+60)}, duration_minutes = 30`);
    run(`UPDATE exam_attempts SET started_at = ${at(-30.5)}`); // start + duration was 30 s ago
    expect((await rpc("save_exam_answers", stu, { p_attempt_id: "a1", p_answers: [{ question_id: "q1", choice_id: "c-right" }] })).ok).toBe(true);
    run(`UPDATE exam_attempts SET started_at = ${at(-32)}`);
    expect(await rpc("save_exam_answers", stu, { p_attempt_id: "a1", p_answers: [] })).toMatchObject({ ok: false, message: "หมดเวลาสอบแล้ว" });
    run(`UPDATE exam_sessions SET duration_minutes = NULL, closes_at = ${at(-2)}`); // no duration: the closing time counts
    run(`UPDATE exam_attempts SET started_at = ${at(-10)}`);
    expect(await rpc("submit_exam_attempt", stu, { p_attempt_id: "a1", p_answers: [{ question_id: "q1", choice_id: "c-wrong" }] })).toMatchObject({ ok: false, message: "หมดเวลาสอบแล้ว" });
    expect(answers().map((a) => a.c)).toEqual(["c-right"]);
  });
  it("submit grades: choice by is_correct, short answer trimmed + case-insensitive, points from the session, total on the attempt", async () => {
    const r = await rpc("submit_exam_attempt", stu, { p_attempt_id: "a1", p_answers: [{ question_id: "q1", choice_id: "c-right" }, { question_id: "q2", short_answer: "bangkok" }] });
    expect(r.ok).toBe(true);
    expect(answers()).toEqual([{ q: "q1", c: "c-right", s: null, ok: 1, p: 2 }, { q: "q2", c: null, s: "bangkok", ok: 1, p: 3 }]);
    expect(rows("SELECT status, score, submitted_at IS NOT NULL s FROM exam_attempts")[0]).toEqual({ status: "submitted", score: 5, s: 1 });
  });
  it("wrong answers score 0; unanswered questions do not exist", async () => {
    await rpc("submit_exam_attempt", stu, { p_attempt_id: "a1", p_answers: [{ question_id: "q1", choice_id: "c-wrong" }, { question_id: "q2", short_answer: "Ayutthaya" }] });
    expect(rows("SELECT score FROM exam_attempts")[0]!.score).toBe(0);
    expect(answers().map((a) => a.p)).toEqual([0, 0]);
  });
  it("sync_to_gradebook in linked classes: the other class's set reuses the column that is already paired with this session's, instead of making a second", async () => {
    ins("grade_levels", { id: "g", department_id: "d" });
    ins("classrooms", { id: "c", grade_level_id: "g" });
    ins("classrooms", { id: "c2", grade_level_id: "g", name: "2" });
    ins("academic_terms", { id: "t", department_id: "d", academic_year: 2569, term_type: "term1", status: "active" });
    run("UPDATE teaching_assignments SET term = 1, plan_group_id = 'grp' WHERE id = 'ta'");
    ins("teaching_assignments", { id: "ta2", classroom_id: "c2", academic_year: 2569, term: 1, plan_group_id: "grp" });
    run("UPDATE exam_topic_sets SET teaching_assignment_id = 'ta' WHERE id = 'ts'");
    ins("exam_topic_sets", { id: "ts2", approval_status: "approved", teaching_assignment_id: "ta2" });
    run("UPDATE exam_sessions SET sync_to_gradebook = 1, title = 'Midterm'");
    ins("exam_session_sets", { session_id: "e1", topic_set_id: "ts" });
    ins("exam_session_sets", { session_id: "e1", topic_set_id: "ts2" });
    run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES ('u-stu2','x','L','d')");
    run("INSERT INTO students(id,student_code,first_name,last_name,department_id,profile_id) VALUES ('s2','2','F','L','d','u-stu2')");
    ins("student_classroom_enrollments", { student_id: "s2", classroom_id: "c2", academic_year: 2569 });
    ins("exam_attempts", { id: "a2", session_id: "e1", student_id: "s2", status: "in_progress", question_order: JSON.stringify(["q1"]), holder_session: "sess-2" });
    await rpc("submit_exam_attempt", stu, { p_attempt_id: "a1", p_answers: [{ question_id: "q1", choice_id: "c-right" }] });
    // what the item mirror trigger does when the first class's column appears
    const first = rows("SELECT id FROM score_items")[0]!.id;
    run("UPDATE score_items SET mirror_key = id");
    run("INSERT INTO score_items (id, teaching_assignment_id, kind, label, max_score, mirror_key) VALUES ('mate', 'ta2', 'exam', 'Midterm', 6, ?)", first);
    await rpc("submit_exam_attempt", { sub: "u-stu2", session: "sess-2" }, { p_attempt_id: "a2", p_answers: [{ question_id: "q1", choice_id: "c-right" }] });
    expect(rows("SELECT count(*) n FROM score_items")[0]!.n).toBe(2);
    expect(rows("SELECT gradebook_item_id g FROM exam_session_sets WHERE topic_set_id = 'ts2'")[0]!.g).toBe("mate");
    expect(rows("SELECT score_item_id i, student_id s FROM student_item_scores ORDER BY s")).toEqual([{ i: first, s: "s1" }, { i: "mate", s: "s2" }]);
  });
  it("sync_to_gradebook: creates the exam item once, writes the score, re-submits of other students update their own row; a locked term is skipped", async () => {
    ins("grade_levels", { id: "g", department_id: "d" });
    ins("classrooms", { id: "c", grade_level_id: "g" });
    ins("academic_terms", { id: "t", department_id: "d", academic_year: 2569, term_type: "term1", status: "active" });
    run("UPDATE teaching_assignments SET term = 1 WHERE id = 'ta'");
    run("UPDATE exam_topic_sets SET teaching_assignment_id = 'ta' WHERE id = 'ts'");
    run("UPDATE exam_sessions SET sync_to_gradebook = 1, title = 'Midterm'");
    ins("exam_session_sets", { session_id: "e1", topic_set_id: "ts" });
    const first = await rpc("submit_exam_attempt", stu, { p_attempt_id: "a1", p_answers: [{ question_id: "q1", choice_id: "c-right" }] });
    expect(first).toEqual({ ok: true, data: null });
    expect(rows("SELECT kind, label, max_score FROM score_items")).toEqual([{ kind: "exam", label: "Midterm", max_score: 6 }]);
    expect(rows("SELECT score FROM student_item_scores")).toEqual([{ score: 2 }]);
    expect(rows("SELECT gradebook_item_id g FROM exam_sessions")[0]!.g).toBe(rows("SELECT id FROM score_items")[0]!.id);
    // locked term: no new rows, submit still succeeds
    raw.exec("DELETE FROM student_item_scores; DELETE FROM score_items; UPDATE exam_session_sets SET gradebook_item_id = NULL; UPDATE exam_sessions SET gradebook_item_id = NULL; UPDATE academic_terms SET status = 'locked'; UPDATE exam_attempts SET status = 'in_progress', submitted_at = NULL");
    expect(await rpc("submit_exam_attempt", stu, { p_attempt_id: "a1" })).toEqual({ ok: true, data: null });
    expect(rows("SELECT count(*) n FROM score_items")[0]!.n).toBe(0);
  });
  describe("sync_to_gradebook, one class", () => {
    beforeEach(() => {
      ins("grade_levels", { id: "g", department_id: "d" });
      ins("classrooms", { id: "c", grade_level_id: "g" });
      ins("academic_terms", { id: "t", department_id: "d", academic_year: 2569, term_type: "term1", status: "active" });
      run("UPDATE teaching_assignments SET term = 1 WHERE id = 'ta'");
      run("UPDATE exam_topic_sets SET teaching_assignment_id = 'ta' WHERE id = 'ts'");
      run("UPDATE exam_sessions SET sync_to_gradebook = 1, title = 'Midterm'");
      ins("exam_session_sets", { session_id: "e1", topic_set_id: "ts" });
    });
    it("students submitting at the same moment share one column (the first to write creates it)", async () => {
      run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES ('u-stu2','x','L','d')");
      run("INSERT INTO students(id,student_code,first_name,last_name,department_id,profile_id) VALUES ('s2','2','F','L','d','u-stu2')");
      ins("student_classroom_enrollments", { student_id: "s2", classroom_id: "c", academic_year: 2569 });
      ins("exam_attempts", { id: "a2", session_id: "e1", student_id: "s2", status: "in_progress", question_order: JSON.stringify(["q1"]), holder_session: "sess-2" });
      const both = await Promise.all([
        rpc("submit_exam_attempt", stu, { p_attempt_id: "a1", p_answers: [{ question_id: "q1", choice_id: "c-right" }] }),
        rpc("submit_exam_attempt", { sub: "u-stu2", session: "sess-2" }, { p_attempt_id: "a2", p_answers: [{ question_id: "q1", choice_id: "c-wrong" }] }),
      ]);
      expect(both.map((r) => r.ok)).toEqual([true, true]);
      const items = rows("SELECT id FROM score_items");
      expect(items).toHaveLength(1);
      expect(rows("SELECT gradebook_item_id g FROM exam_session_sets")[0]!.g).toBe(items[0]!.id);
      expect(rows("SELECT gradebook_item_id g FROM exam_sessions")[0]!.g).toBe(items[0]!.id);
      expect(rows("SELECT score_item_id i, student_id s, score FROM student_item_scores ORDER BY s")).toEqual([{ i: items[0]!.id, s: "s1", score: 2 }, { i: items[0]!.id, s: "s2", score: 0 }]);
    });
    it("the auto-submit of an abandoned attempt also reaches the gradebook", async () => {
      run("UPDATE exam_sessions SET closes_at = '2026-11-30T05:00:00.000Z'");
      run("UPDATE exam_attempts SET started_at = '2026-11-30T04:00:00.000Z'");
      ins("exam_attempt_answers", { attempt_id: "a1", question_id: "q1", choice_id: "c-right" });
      expect(await autoSubmitExpiredExamAttempts(env.DB!, { iso: "2026-11-30T05:03:00.000Z" })).toBe(1);
      expect(rows("SELECT score FROM student_item_scores")).toEqual([{ score: 2 }]);
    });
  });
});

describe("teacher tools: manual score, scan, retake, review key", () => {
  beforeEach(() => {
    run("UPDATE exam_sessions SET opens_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','-1 hour')");
    ins("exam_questions", { id: "q1", question_type: "multiple_choice", subject_id: "sb", prompt: "P1", points: 2 });
    ins("exam_questions", { id: "q2", question_type: "multiple_choice", subject_id: "sb", prompt: "P2", points: 3 });
    ins("exam_questions", { id: "q3", question_type: "short_answer", subject_id: "sb", prompt: "P3", points: 4, correct_answer: "x" });
    for (const [id, q, ok] of [["c1r", "q1", 1], ["c1w", "q1", 0], ["c2r", "q2", 1], ["c2w", "q2", 0]] as const) ins("exam_question_choices", { id, question_id: q, label: id, position: 1, is_correct: ok });
    for (const [q, pos, pts] of [["q1", 1, 2], ["q2", 2, 3], ["q3", 3, 4]] as const) ins("exam_session_questions", { session_id: "e1", question_id: q, position: pos, points: pts });
  });
  const attempt = () => rows("SELECT score, is_manual m, is_scan sc, scan_extra x, manual_note n, manual_by b, status, attempt_no no FROM exam_attempts WHERE is_manual");

  it("manual score: validates, closes the running round, writes one manual attempt and replaces it next time", async () => {
    ins("exam_attempts", { id: "a1", session_id: "e1", student_id: "s1", status: "in_progress", question_order: "[]" });
    const call = (extra: object) => rpc("set_exam_attempt_manual_score", teacher, { p_session_id: "e1", p_student_id: "s1", p_score: 7, p_note: " absent, paper test ", ...extra });
    expect(await call({ p_score: 9.5 })).toMatchObject({ ok: false, message: "คะแนนต้องอยู่ระหว่าง 0 ถึง 9.00 (ทศนิยมไม่เกิน 2 ตำแหน่ง)" });
    expect(await call({ p_score: 1.234 })).toMatchObject({ ok: false });
    expect(await call({ p_note: "  " })).toMatchObject({ ok: false, message: "กรุณาระบุเหตุผล" });
    expect(await rpc("set_exam_attempt_manual_score", stu, { p_session_id: "e1", p_student_id: "s1", p_score: 1, p_note: "x" })).toMatchObject({ ok: false, message: "ไม่มีสิทธิ์กรอกคะแนนห้องสอบนี้" });
    expect(await call({})).toEqual({ ok: true, data: "off" });
    expect(attempt()).toEqual([{ score: 7, m: 1, sc: 0, x: null, n: "absent, paper test", b: "u-teacher", status: "submitted", no: 0 }]);
    expect(rows("SELECT status FROM exam_attempts WHERE id='a1'")[0]!.status).toBe("submitted"); // the running round was closed
    await call({ p_score: 3 });
    expect(attempt().map((a) => a.score)).toEqual([3]);
    run("UPDATE exam_sessions SET opens_at = strftime('%Y-%m-%dT%H:%M:%fZ','now','+1 hour')");
    expect(await call({})).toMatchObject({ ok: false, message: "ห้องสอบยังไม่ถึงเวลาเปิดสอบ" });
  });

  it("scan: picks, extra points for the written question, replaces an earlier scan, rejects foreign choices and duplicates", async () => {
    const scan = (answers: unknown, extra = 0) => rpc("save_exam_scan", teacher, { p_session_id: "e1", p_student_id: "s1", p_answers: answers, p_extra: extra });
    expect(await scan([{ question_id: "q1", choice_id: "c2r" }])).toMatchObject({ ok: false, message: "คำตอบไม่ตรงกับข้อสอบของห้องนี้" });
    expect(await scan([{ question_id: "q1", choice_id: "c1r" }, { question_id: "q1", choice_id: "c1w" }])).toMatchObject({ ok: false });
    expect(await scan([{ question_id: "q3", choice_id: null }])).toMatchObject({ ok: false }); // written questions are not bubbled
    expect(await scan([], 5)).toMatchObject({ ok: false, message: "คะแนนข้อเติมคำตอบต้องอยู่ระหว่าง 0 ถึง 4.00" });
    expect(await scan([{ question_id: "q1", choice_id: "c1r" }, { question_id: "q2", choice_id: "c2w" }], 1.5)).toEqual({ ok: true, data: "off" });
    expect(attempt()).toMatchObject([{ score: 3.5, m: 1, sc: 1, x: 1.5, n: "สแกนกระดาษคำตอบ" }]);
    expect(rows("SELECT question_id q, is_correct c, points_awarded p FROM exam_attempt_answers ORDER BY question_id")).toEqual([{ q: "q1", c: 1, p: 2 }, { q: "q2", c: 0, p: 0 }]);
    await scan([{ question_id: "q2", choice_id: "c2r" }]);
    expect(attempt()).toMatchObject([{ score: 3, sc: 1, x: 0 }]);
    expect(rows("SELECT count(*) n FROM exam_attempt_answers")[0]!.n).toBe(1);
  });

  it("retake: only students who used all attempts, have none running and have tried; counts up", async () => {
    run("UPDATE exam_sessions SET max_attempts = 1");
    ins("exam_attempts", { id: "a1", session_id: "e1", student_id: "s1", status: "submitted", attempt_no: 1 });
    run("INSERT INTO students(id,student_code,first_name,last_name,department_id) VALUES ('s2','2','F','L','d')");
    const grant = (ids: string[]) => rpc("grant_exam_retake", teacher, { p_session_id: "e1", p_student_ids: ids });
    expect(await grant(["s1", "s2", "s1"])).toEqual({ ok: true, data: 1 }); // s2 never tried; duplicates count once
    expect(rows("SELECT student_id s, extra FROM exam_attempt_grants")).toEqual([{ s: "s1", extra: 1 }]);
    expect(await grant(["s1"])).toEqual({ ok: true, data: 0 }); // now has a free slot
    expect(await rpc("grant_exam_retake", stu, { p_session_id: "e1", p_student_ids: ["s1"] })).toMatchObject({ ok: false, message: "ไม่มีสิทธิ์" });
  });

  it("review key: only after release, only the owner; lists correct choices", async () => {
    ins("exam_attempts", { id: "a1", session_id: "e1", student_id: "s1", status: "submitted", question_order: JSON.stringify(["q1", "q3"]) });
    expect(await rpc("exam_review_key", stu, { p_attempt: "a1" })).toMatchObject({ ok: false, message: "ไม่มีสิทธิ์ดูเฉลย" });
    run("UPDATE exam_sessions SET review_released = 1");
    const r = await rpc("exam_review_key", stu, { p_attempt: "a1" });
    expect(r.ok && [...r.data].sort((a: any, b: any) => (a.question_id < b.question_id ? -1 : 1))).toEqual([{ question_id: "q1", correct_answer: null, correct_choice_ids: ["c1r"] }, { question_id: "q3", correct_answer: "x", correct_choice_ids: [] }]);
    expect(await rpc("exam_review_key", teacher, { p_attempt: "a1" })).toMatchObject({ ok: false });
  });
});

describe("rooms and seating", () => {
  const T0 = "2026-12-01T01:00:00.000Z", T1 = "2026-12-01T03:00:00.000Z";
  beforeEach(() => {
    raw.exec("CREATE TABLE IF NOT EXISTS _seq (n INTEGER PRIMARY KEY); INSERT OR IGNORE INTO _seq SELECT value FROM json_each('[0,1,2,3,4,5,6,7,8,9,10,11]')");
    run("INSERT INTO rooms(id,name,department_id) VALUES ('R','Room 1','d')");
    run("UPDATE exam_sessions SET opens_at = ?, closes_at = ?", T0, T1);
    ins("exam_sessions", { id: "e2", topic_set_id: "ts", teacher_id: "u-teacher", opens_at: "2026-12-01T02:00:00.000Z", closes_at: "2026-12-01T04:00:00.000Z", title: "Other" });
    ins("exam_session_rooms", { id: "r1", session_id: "e1", position: 1, room_id: "R", seat_rows: 3, seat_cols: 3 });
    ins("exam_session_rooms", { id: "r2", session_id: "e2", position: 1, room_id: "R", seat_rows: 3, seat_cols: 3 });
    run("INSERT INTO students(id,student_code,first_name,last_name,department_id,prefix) VALUES ('s2','2','Ann','Lee','d','Miss')");
  });
  const t = teacher;

  it("add room: next number, only writers", async () => {
    const a = await rpc("add_exam_session_room", t, { p_session: "e1" });
    expect(a.ok && typeof a.data).toBe("string");
    expect(rows("SELECT position FROM exam_session_rooms WHERE session_id='e1' ORDER BY position").map((r) => r.position)).toEqual([1, 2]);
    expect(await rpc("add_exam_session_room", stu, { p_session: "e1" })).toMatchObject({ ok: false, message: "ไม่มีสิทธิ์จัดผังที่นั่ง" });
  });

  it("special seats: lowest free number, skips one an overlapping exam holds in the same room, max 10", async () => {
    ins("exam_session_special_seats", { session_id: "e2", session_room_id: "r2", special_no: 1 });
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push(((await rpc("add_exam_special_seat", t, { p_room_row: "r1" })) as any).data);
    expect(rows("SELECT special_no n FROM exam_session_special_seats WHERE session_id='e1' ORDER BY special_no").map((r) => r.n)).toEqual([2, 3, 4]);
    for (let i = 0; i < 7; i++) await rpc("add_exam_special_seat", t, { p_room_row: "r1" });
    expect(await rpc("add_exam_special_seat", t, { p_room_row: "r1" })).toMatchObject({ ok: false, message: "ไม่มีหมายเลขที่นั่งพิเศษว่างในห้องนี้ (สูงสุด 10 ที่)" });
    // assigning moves the student off the desk and off any other special seat
    ins("exam_session_seats", { session_id: "e1", session_room_id: "r1", student_id: "s1", seat_row: 1, seat_col: 1 });
    await rpc("set_exam_special_seat", t, { p_seat: ids[0], p_student: "s1" });
    expect(rows("SELECT count(*) n FROM exam_session_seats WHERE student_id='s1'")[0]!.n).toBe(0);
    await rpc("set_exam_special_seat", t, { p_seat: ids[1], p_student: "s1" });
    expect(rows("SELECT id FROM exam_session_special_seats WHERE student_id='s1'").map((r) => r.id)).toEqual([ids[1]]);
    expect(await rpc("set_exam_special_seat", stu, { p_seat: ids[1], p_student: null })).toMatchObject({ ok: false });
  });

  it("conflict seats: other overlapping exams' desks in that room, with the student's name", async () => {
    ins("exam_session_seats", { session_id: "e2", session_room_id: "r2", student_id: "s2", seat_row: 2, seat_col: 3 });
    const r = await rpc("exam_room_conflict_seats", t, { p_session: "e1", p_room: "R" });
    expect(r.ok && r.data).toEqual([{ session_id: "e2", title: "Other", opens_at: "2026-12-01T02:00:00.000Z", student_name: "MissAnn Lee", student_code: "2", seat_row: 2, seat_col: 3, seat_rows: 3, seat_cols: 3 }]);
    run("UPDATE exam_sessions SET opens_at = '2026-12-02T01:00:00.000Z', closes_at = '2026-12-02T02:00:00.000Z' WHERE id = 'e2'");
    expect((await rpc("exam_room_conflict_seats", t, { p_session: "e1", p_room: "R" })).data).toEqual([]);
    expect(await rpc("exam_room_conflict_seats", stu, { p_session: "e1", p_room: "R" })).toMatchObject({ ok: false });
  });

  it("set seats: refuses a desk held by an overlapping exam, replaces the plan, frees special seats of seated students", async () => {
    ins("exam_session_seats", { session_id: "e2", session_room_id: "r2", student_id: "s2", seat_row: 1, seat_col: 1 });
    ins("exam_session_special_seats", { id: "sp", session_id: "e1", session_room_id: "r1", special_no: 1, student_id: "s1" });
    const call = (seats: object[]) => rpc("set_exam_session_seats", t, { p_session: "e1", p_seats: seats });
    expect(await call([{ student_id: "s1", room: "r1", seat_row: 1, seat_col: 1 }])).toMatchObject({ ok: false, message: "ที่นั่งนี้ถูกใช้ในรอบสอบอื่นที่เวลาทับกัน" });
    expect(await call([{ student_id: "s1", seat_row: 2, seat_col: 2 }])).toEqual({ ok: true, data: null }); // room defaults to the first one
    expect(rows("SELECT student_id s, session_room_id r, seat_row, seat_col FROM exam_session_seats WHERE session_id='e1'")).toEqual([{ s: "s1", r: "r1", seat_row: 2, seat_col: 2 }]);
    expect(rows("SELECT student_id s FROM exam_session_special_seats WHERE id='sp'")[0]!.s).toBeNull();
    expect(await call([])).toEqual({ ok: true, data: null });
    expect(rows("SELECT count(*) n FROM exam_session_seats WHERE session_id='e1'")[0]!.n).toBe(0);
  });

  it("seating status: rooms, capacity, roster (studying students of the target classes), seated, clash", async () => {
    run("INSERT INTO students(id,student_code,first_name,last_name,department_id,status) VALUES ('s3','3','C','D','d','studying')");
    run("UPDATE students SET status = 'studying'");
    ins("student_classroom_enrollments", { student_id: "s2", classroom_id: "c", academic_year: 2569 });
    ins("exam_session_seats", { session_id: "e1", session_room_id: "r1", student_id: "s1", seat_row: 1, seat_col: 1 });
    const r = await rpc("exam_seating_status", t, { p_sessions: ["e1", "e2", "nope"] });
    expect(r.ok && r.data.map((x: any) => x.session_id).sort()).toEqual(["e1", "e2"]);
    expect(r.ok && r.data.find((x: any) => x.session_id === "e1")).toEqual({ session_id: "e1", rooms_total: 1, rooms_no_room: 0, rooms_no_grid: 0, clash: true, capacity: 9, roster: 2, seated: 1 });
    expect((await rpc("exam_seating_status", stu, { p_sessions: ["e1"] })).data).toEqual([]);
  });
});
