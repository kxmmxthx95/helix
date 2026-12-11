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
const token = (sub: string, session: string) => `h.${btoa(JSON.stringify({ sub, session_id: session }))}.s`;
type As = { sub: string; session: string };
async function rpc(name: string, as: As, args: object = {}) {
  try {
    const res = await handleRpc(new Request("https://w.test/rpc/" + name, { method: "POST", headers: { authorization: `Bearer ${token(as.sub, as.session)}`, "user-agent": "UA/1", "cf-connecting-ip": "10.1.2.3" }, body: JSON.stringify(args) }), env, name);
    return { ok: true as const, data: res.data as any };
  } catch (e: any) {
    return { ok: false as const, message: e.message as string };
  }
}
const stu: As = { sub: "u-stu", session: "s1" };
const other: As = { sub: "u-other", session: "s2" };
const teacher: As = { sub: "u-teacher", session: "s3" };
const outsider: As = { sub: "u-out", session: "s4" };
const day = (offset: number) => new Date(Date.now() + offset * 3600_000).toISOString();

const SAVE = { p_assignment_id: "ta", p_set_id: "ps", p_question_count: 2, p_opens_at: null, p_closes_at: null, p_attempts_per_day: 2, p_pass_pct: 50, p_max_score: 10 };

beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" };
  vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => {
    const tok = ((init.headers as Record<string, string>).authorization ?? "").slice(7);
    return Response.json({ id: JSON.parse(atob(tok.split(".")[1]!)).sub });
  });
  run("INSERT INTO departments(id,code,name) VALUES ('d','SEC','x')");
  for (const id of ["u-stu", "u-other", "u-teacher", "u-out"]) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?,?,'L','d')", id, id);
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('u-stu','student'),('u-other','student'),('u-teacher','teacher'),('u-out','teacher')");
  run("INSERT INTO students(id,student_code,first_name,last_name,department_id,profile_id) VALUES ('s1','1','F','L','d','u-stu'),('s2','2','F','L','d','u-other')");
  ins("grade_levels", { id: "g", department_id: "d" });
  for (const id of ["c", "c2", "c3"]) ins("classrooms", { id, grade_level_id: "g", name: id });
  ins("teaching_assignments", { id: "ta", classroom_id: "c", academic_year: 2569, teacher_id: "u-teacher", term: 1, subject_id: "sb" });
  ins("academic_terms", { id: "t", department_id: "d", academic_year: 2569, term_type: "term1", status: "active" });
  ins("student_classroom_enrollments", { student_id: "s1", classroom_id: "c", academic_year: 2569 });
  // s2 studies in another room
  ins("student_classroom_enrollments", { student_id: "s2", classroom_id: "c2", academic_year: 2569 });
  ins("practice_sets", { id: "ps", subject_id: "sb", title: "Ratios" });
  for (const [q, pts] of [["q1", 1], ["q2", 1], ["q3", 2]] as const) {
    ins("exam_questions", { id: q, points: pts, question_type: "multiple_choice", subject_id: "sb" });
    run("INSERT INTO practice_set_questions(set_id,question_id,position) VALUES ('ps',?,1)", q);
  }
});
afterEach(() => vi.unstubAllGlobals());

describe("practice score configs (teacher)", () => {
  it("creates a gradebook column + config, only for the assignment's teacher; draw size cannot exceed the pool", async () => {
    expect((await rpc("practice_score_save", outsider, SAVE)).ok).toBe(false);
    expect((await rpc("practice_score_save", teacher, { ...SAVE, p_question_count: 4 })).message).toContain("3 ข้อ");
    expect((await rpc("practice_score_save", teacher, { ...SAVE, p_pass_pct: 120 })).ok).toBe(false);
    const r = await rpc("practice_score_save", teacher, SAVE);
    expect(r.ok).toBe(true);
    expect(rows("SELECT kind, label, max_score FROM score_items")).toEqual([{ kind: "collect", label: "แบบฝึกหัด: Ratios", max_score: 10 }]);
    expect(rows("SELECT question_count q, attempts_per_day d, pass_pct p FROM practice_score_configs")).toEqual([{ q: 2, d: 2, p: 50 }]);
    // saving again for the same set updates instead of duplicating
    await rpc("practice_score_save", teacher, { ...SAVE, p_question_count: 3, p_max_score: 20 });
    expect(rows("SELECT count(*) n FROM practice_score_configs")[0]!.n).toBe(1);
    expect(rows("SELECT max_score FROM score_items")[0]!.max_score).toBe(20);
    expect((await rpc("practice_score_list", teacher, { p_assignment_id: "ta" })).data).toMatchObject([{ title: "Ratios", pool: 3, question_count: 3, done: 0, passed: 0 }]);
  });

  it("rejects a closing time before the opening time and a locked term", async () => {
    expect((await rpc("practice_score_save", teacher, { ...SAVE, p_opens_at: day(5), p_closes_at: day(1) })).ok).toBe(false);
    run("UPDATE academic_terms SET status = 'locked'");
    expect((await rpc("practice_score_save", teacher, SAVE)).ok).toBe(false);
  });

  it("copies to another assignment of the same subject, not to a different subject", async () => {
    const id = (await rpc("practice_score_save", teacher, SAVE)).data as string;
    ins("teaching_assignments", { id: "ta2", classroom_id: "c2", academic_year: 2569, teacher_id: "u-teacher", term: 1, subject_id: "sb" });
    ins("teaching_assignments", { id: "ta3", classroom_id: "c3", academic_year: 2569, teacher_id: "u-teacher", term: 1, subject_id: "other-subject" });
    run("UPDATE teaching_assignments SET subject_id = 'sb' WHERE id = 'ta'");
    expect((await rpc("practice_score_copy", teacher, { p_id: id, p_assignment_ids: ["ta3"] })).ok).toBe(false);
    expect((await rpc("practice_score_copy", teacher, { p_id: id, p_assignment_ids: ["ta2"] })).data).toBe(1);
    expect(rows("SELECT teaching_assignment_id a FROM practice_score_configs ORDER BY a").map((r) => r.a)).toEqual(["ta", "ta2"]);
  });

  it("an edit by id only reaches a config of the assignment the rights were checked on", async () => {
    ins("teaching_assignments", { id: "ta-out", classroom_id: "c3", academic_year: 2569, teacher_id: "u-out", term: 1, subject_id: "sb" });
    const id = (await rpc("practice_score_save", teacher, SAVE)).data as string;
    expect((await rpc("practice_score_save", outsider, { ...SAVE, p_id: id, p_assignment_id: "ta-out", p_max_score: 999 })).ok).toBe(false);
    expect(rows("SELECT max_score FROM score_items")[0]!.max_score).toBe(10);
  });
});

describe("practice score presets (teacher)", () => {
  const P = { p_name: "ทำซ้ำได้", p_question_count: null, p_max_score: null, p_attempts_per_day: 3, p_pass_pct: 50, p_opens_at: null, p_closes_at: null };

  it("saves only the chosen values, overwrites by name, and keeps each teacher's list private", async () => {
    expect((await rpc("practice_score_preset_save", teacher, P)).ok).toBe(true);
    expect((await rpc("practice_score_preset_save", teacher, { ...P, p_attempts_per_day: 5, p_pass_pct: null, p_max_score: 20 })).ok).toBe(true);
    expect((await rpc("practice_score_preset_list", teacher)).data).toMatchObject([{ name: "ทำซ้ำได้", attempts_per_day: 5, pass_pct: null, max_score: 20, question_count: null }]);
    expect((await rpc("practice_score_preset_list", outsider)).data).toEqual([]);
  });

  it("rejects an empty name, no chosen value, bad numbers and a window that closes before it opens", async () => {
    expect((await rpc("practice_score_preset_save", teacher, { ...P, p_name: "  " })).ok).toBe(false);
    expect((await rpc("practice_score_preset_save", teacher, { ...P, p_attempts_per_day: null, p_pass_pct: null })).ok).toBe(false);
    expect((await rpc("practice_score_preset_save", teacher, { ...P, p_pass_pct: 120 })).ok).toBe(false);
    expect((await rpc("practice_score_preset_save", teacher, { ...P, p_opens_at: day(5), p_closes_at: day(1) })).ok).toBe(false);
    expect((await rpc("practice_score_preset_list", teacher)).data).toEqual([]);
  });

  it("keeps the time limit as one of the optional values", async () => {
    await rpc("practice_score_preset_save", teacher, { ...P, p_attempts_per_day: null, p_pass_pct: null, p_duration_minutes: 15 });
    expect((await rpc("practice_score_preset_list", teacher)).data).toMatchObject([{ duration_minutes: 15, attempts_per_day: null }]);
    expect((await rpc("practice_score_preset_save", teacher, { ...P, p_duration_minutes: 0 })).ok).toBe(false);
  });

  it("deletes only the caller's own preset", async () => {
    const id = (await rpc("practice_score_preset_save", teacher, P)).data as string;
    await rpc("practice_score_preset_delete", outsider, { p_id: id });
    expect(rows("SELECT count(*) n FROM practice_score_presets")[0]!.n).toBe(1);
    await rpc("practice_score_preset_delete", teacher, { p_id: id });
    expect(rows("SELECT count(*) n FROM practice_score_presets")[0]!.n).toBe(0);
  });
});

describe("hiding a lesson card from students", () => {
  it("only the room's teacher flips it; only that room's students see it hidden; no row = shown", async () => {
    ins("plan_subjects", { id: "psub" });
    ins("plan_lessons", { id: "les", subject_id: "psub", grade_level_id: "g" });
    const hide = { p_assignment_id: "ta", p_lesson_id: "les", p_hidden: true };
    expect((await rpc("practice_lesson_set_hidden", outsider, hide)).ok).toBe(false);
    expect((await rpc("practice_lesson_hidden_mine", stu)).data).toEqual([]);
    expect((await rpc("practice_lesson_set_hidden", teacher, hide)).ok).toBe(true);
    await rpc("practice_lesson_set_hidden", teacher, hide); // idempotent
    expect((await rpc("practice_lesson_hidden_list", teacher, { p_assignment_id: "ta" })).data).toEqual([{ lesson_id: "les" }]);
    expect((await rpc("practice_lesson_hidden_mine", stu)).data).toEqual([{ lesson_id: "les" }]);
    expect((await rpc("practice_lesson_hidden_mine", other)).data).toEqual([]); // another room
    await rpc("practice_lesson_set_hidden", teacher, { ...hide, p_hidden: false });
    expect((await rpc("practice_lesson_hidden_mine", stu)).data).toEqual([]);
  });
});

describe("practice budget", () => {
  const budget = (as: As, v: number | null) => rpc("practice_budget_set", as, { p_assignment_id: "ta", p_budget: v });
  const stored = () => rows("SELECT practice_budget b FROM teaching_assignments WHERE id = 'ta'")[0]!.b;

  it("only the teacher sets it; it must fit the collect share next to the other collect items (practice's own columns do not count); null clears; no share = no ceiling", async () => {
    run("UPDATE teaching_assignments SET score_collect_pct = 70, score_exam_pct = 30 WHERE id = 'ta'");
    ins("score_items", { id: "w", teaching_assignment_id: "ta", kind: "collect", label: "ใบงาน", max_score: 30 });
    expect((await budget(outsider, 10)).ok).toBe(false);
    expect((await budget(teacher, 0)).ok).toBe(false);
    expect((await budget(teacher, 41)).message).toContain("เหลือให้ตั้งได้ 40 แต้ม");
    expect(stored()).toBeNull();
    await rpc("practice_score_save", teacher, SAVE); // a practice column of 10: not counted against the budget
    expect((await budget(teacher, 40)).ok).toBe(true);
    expect(stored()).toBe(40);
    expect((await budget(teacher, null)).ok).toBe(true);
    expect(stored()).toBeNull();
    run("UPDATE teaching_assignments SET score_collect_pct = NULL, score_exam_pct = NULL WHERE id = 'ta'");
    expect((await budget(teacher, 500)).ok).toBe(true);
  });

  it("linked classes get the same budget", async () => {
    run("UPDATE teaching_assignments SET score_collect_pct = 70, score_exam_pct = 30, plan_group_id = 'g1' WHERE id = 'ta'");
    ins("teaching_assignments", { id: "ta-mate", classroom_id: "c", academic_year: 2569, teacher_id: "u-teacher", term: 1, subject_id: "sb2", plan_group_id: "g1", score_collect_pct: 70, score_exam_pct: 30 });
    expect((await budget(teacher, 20)).ok).toBe(true);
    expect(rows("SELECT id, practice_budget b FROM teaching_assignments WHERE plan_group_id = 'g1' ORDER BY id")).toEqual([{ id: "ta", b: 20 }, { id: "ta-mate", b: 20 }]);
  });
});

describe("hiding a topic card from students", () => {
  it("only the room's teacher flips it; only that room's students see it hidden; no row = shown", async () => {
    ins("plan_subjects", { id: "psub" });
    ins("plan_lessons", { id: "les", subject_id: "psub", grade_level_id: "g" });
    ins("plan_topics", { id: "top", lesson_id: "les" });
    const hide = { p_assignment_id: "ta", p_topic_id: "top", p_hidden: true };
    expect((await rpc("practice_topic_set_hidden", outsider, hide)).ok).toBe(false);
    expect((await rpc("practice_topic_hidden_mine", stu)).data).toEqual([]);
    expect((await rpc("practice_topic_set_hidden", teacher, hide)).ok).toBe(true);
    await rpc("practice_topic_set_hidden", teacher, hide); // idempotent
    expect((await rpc("practice_topic_hidden_list", teacher, { p_assignment_id: "ta" })).data).toEqual([{ topic_id: "top" }]);
    expect((await rpc("practice_topic_hidden_mine", stu)).data).toEqual([{ topic_id: "top" }]);
    expect((await rpc("practice_topic_hidden_mine", other)).data).toEqual([]); // another room
    await rpc("practice_topic_set_hidden", teacher, { ...hide, p_hidden: false });
    expect((await rpc("practice_topic_hidden_mine", stu)).data).toEqual([]);
  });
});

describe("scored attempts (student)", () => {
  let cfg: string;
  beforeEach(async () => {
    cfg = (await rpc("practice_score_save", teacher, SAVE)).data as string;
  });

  it("only the room's students see and start it; the draw has the configured size and max", async () => {
    expect((await rpc("practice_score_mine", other)).data).toEqual([]);
    expect((await rpc("practice_score_start", other, { p_config_id: cfg })).ok).toBe(false);
    const mine = (await rpc("practice_score_mine", stu)).data;
    expect(mine).toMatchObject([{ id: cfg, used_today: 0, open_attempt_id: null, best_pct: null }]);
    const a = (await rpc("practice_score_start", stu, { p_config_id: cfg })).data;
    expect(a.question_order).toHaveLength(2);
    expect(a.config_id).toBe(cfg);
    expect(a.max_score).toBe(rows("SELECT SUM(points) s FROM exam_questions WHERE id IN (SELECT value FROM json_each(?))", JSON.stringify(a.question_order))[0]!.s);
    // starting again resumes the same attempt (does not use another try)
    expect((await rpc("practice_score_start", stu, { p_config_id: cfg })).data.id).toBe(a.id);
    expect(rows("SELECT count(*) n FROM practice_attempts")[0]!.n).toBe(1);
  });

  it("enforces the window and the per-day limit", async () => {
    run("UPDATE practice_score_configs SET opens_at = ?", day(2));
    expect((await rpc("practice_score_start", stu, { p_config_id: cfg })).message).toContain("ยังไม่ถึงเวลา");
    run("UPDATE practice_score_configs SET opens_at = NULL, closes_at = ?", day(-1));
    expect((await rpc("practice_score_start", stu, { p_config_id: cfg })).message).toContain("ปิด");
    run("UPDATE practice_score_configs SET closes_at = NULL");
    for (let i = 0; i < 2; i++) {
      const a = (await rpc("practice_score_start", stu, { p_config_id: cfg })).data;
      expect((await rpc("submit_practice_attempt", stu, { p_attempt_id: a.id })).ok).toBe(true);
    }
    expect((await rpc("practice_score_start", stu, { p_config_id: cfg })).message).toContain("ครบจำนวนครั้ง");
    // yesterday's tries do not count today
    run("UPDATE practice_attempts SET started_at = ?", day(-30));
    expect((await rpc("practice_score_start", stu, { p_config_id: cfg })).ok).toBe(true);
  });

  it("takes answers only to the drawn questions, and a choice counts only for its own question", async () => {
    const a = (await rpc("practice_score_start", stu, { p_config_id: cfg })).data;
    const [q, other] = [a.question_order[0] as string, ["q1", "q2", "q3"].find((x) => !a.question_order.includes(x))!];
    ins("exam_question_choices", { id: "ok-other", question_id: other, is_correct: 1 });
    expect((await rpc("save_practice_answer", stu, { p_attempt_id: a.id, p_question_id: other, p_choice_id: "ok-other", p_short_answer: null })).ok).toBe(false);
    await rpc("save_practice_answer", stu, { p_attempt_id: a.id, p_question_id: q, p_choice_id: "ok-other", p_short_answer: null });
    expect(rows("SELECT score FROM practice_attempts")[0]!.score).toBe(0);
  });

  it("an untimed try still open when the window closes is submitted with what it had", async () => {
    const a = (await rpc("practice_score_start", stu, { p_config_id: cfg })).data;
    const q = a.question_order[0] as string;
    ins("exam_question_choices", { id: "ok", question_id: q, is_correct: 1 });
    await rpc("save_practice_answer", stu, { p_attempt_id: a.id, p_question_id: q, p_choice_id: "ok", p_short_answer: null });
    run("UPDATE practice_score_configs SET closes_at = ?", new Date(Date.now() - 1000).toISOString());
    await rpc("practice_score_mine", stu);
    expect(rows("SELECT status, submitted_at IS NOT NULL s FROM practice_attempts")[0]).toEqual({ status: "submitted", s: 1 });
    expect(rows("SELECT score FROM student_item_scores")[0]!.score).toBeGreaterThan(0);
  });

  it("gives no per-question verdict, and the gradebook gets the best attempt as a share of the column max", async () => {
    const first = (await rpc("practice_score_start", stu, { p_config_id: cfg })).data;
    const q = first.question_order[0] as string;
    ins("exam_question_choices", { id: "ok", question_id: q, is_correct: 1 });
    const saved = (await rpc("save_practice_answer", stu, { p_attempt_id: first.id, p_question_id: q, p_choice_id: "ok", p_short_answer: null })).data;
    expect(saved).toMatchObject({ is_correct: null, points_awarded: null });
    // the verdict is stored, only hidden
    expect(rows("SELECT is_correct FROM practice_attempt_answers")[0]!.is_correct).toBe(1);
    await rpc("submit_practice_attempt", stu, { p_attempt_id: first.id });
    const pts = rows("SELECT points FROM exam_questions WHERE id = ?", q)[0]!.points;
    const first_share = pts / first.max_score;
    expect(rows("SELECT score FROM student_item_scores")[0]!.score).toBeCloseTo(first_share * 10, 2);
    // a worse second attempt does not lower the gradebook score
    const second = (await rpc("practice_score_start", stu, { p_config_id: cfg })).data;
    await rpc("submit_practice_attempt", stu, { p_attempt_id: second.id });
    expect(rows("SELECT score FROM student_item_scores")[0]!.score).toBeCloseTo(first_share * 10, 2);
    expect((await rpc("practice_score_mine", stu)).data[0]).toMatchObject({ used_today: 2, open_attempt_id: null });
    // changing the column max rescales the stored best
    await rpc("practice_score_save", teacher, { ...SAVE, p_max_score: 20 });
    expect(rows("SELECT score FROM student_item_scores")[0]!.score).toBeCloseTo(first_share * 20, 2);
  });

  it("the teacher sees each student's tries, best share and open attempt; students cannot", async () => {
    expect((await rpc("practice_score_students", teacher, { p_config_id: cfg })).data).toEqual([]);
    const a = (await rpc("practice_score_start", stu, { p_config_id: cfg })).data;
    expect((await rpc("practice_score_students", teacher, { p_config_id: cfg })).data).toMatchObject([{ student_id: "s1", attempts: 0, best_pct: null, in_progress: 1 }]);
    await rpc("submit_practice_attempt", stu, { p_attempt_id: a.id });
    const r = (await rpc("practice_score_students", teacher, { p_config_id: cfg })).data;
    expect(r).toMatchObject([{ student_id: "s1", attempts: 1, best_pct: 0, in_progress: 0 }]);
    expect((await rpc("practice_score_students", stu, { p_config_id: cfg })).ok).toBe(false); // classmates never see results
  });

  describe("time limit", () => {
    const timed = (extra: object = {}) => rpc("practice_score_save", teacher, { ...SAVE, p_duration_minutes: 20, ...extra });

    it("saves the limit, rejects a bad one, and freezes the deadline on the attempt (capped at the window close)", async () => {
      expect((await timed({ p_duration_minutes: 0 })).ok).toBe(false);
      expect((await timed({ p_duration_minutes: 601 })).ok).toBe(false);
      expect((await timed()).ok).toBe(true);
      expect((await rpc("practice_score_list", teacher, { p_assignment_id: "ta" })).data[0].duration_minutes).toBe(20);
      expect((await rpc("practice_score_mine", stu)).data[0].duration_minutes).toBe(20);
      const a = (await rpc("practice_score_start", stu, { p_config_id: cfg })).data;
      expect(Date.parse(a.expires_at) - Date.now()).toBeGreaterThan(19 * 60_000);
      expect(Date.parse(a.expires_at) - Date.now()).toBeLessThanOrEqual(20 * 60_000);
      // editing the limit does not move a running clock
      await timed({ p_duration_minutes: 5 });
      expect((await rpc("practice_score_start", stu, { p_config_id: cfg })).data.expires_at).toBe(a.expires_at);
      // the window close caps a new attempt
      run("DELETE FROM practice_attempts");
      const closes = new Date(Date.now() + 2 * 60_000).toISOString();
      await timed({ p_closes_at: closes });
      expect((await rpc("practice_score_start", stu, { p_config_id: cfg })).data.expires_at).toBe(closes);
    });

    it("an untimed set has no deadline", async () => {
      const a = (await rpc("practice_score_start", stu, { p_config_id: cfg })).data;
      expect(a.expires_at).toBeNull();
    });

    it("refuses answers after the deadline and closes the try with what it had, feeding the gradebook", async () => {
      await timed();
      const a = (await rpc("practice_score_start", stu, { p_config_id: cfg })).data;
      const q = a.question_order[0] as string;
      ins("exam_question_choices", { id: "ok", question_id: q, is_correct: 1 });
      expect((await rpc("save_practice_answer", stu, { p_attempt_id: a.id, p_question_id: q, p_choice_id: "ok", p_short_answer: null })).ok).toBe(true);
      run("UPDATE practice_attempts SET expires_at = ? WHERE id = ?", new Date(Date.now() - 1000).toISOString(), a.id);
      const late = await rpc("save_practice_answer", stu, { p_attempt_id: a.id, p_question_id: a.question_order[1], p_choice_id: null, p_short_answer: "x" });
      expect(late.ok).toBe(false);
      expect(rows("SELECT status, score FROM practice_attempts")[0]).toMatchObject({ status: "submitted" });
      expect(rows("SELECT score FROM student_item_scores")[0]!.score).toBeGreaterThan(0);
      expect(rows("SELECT count(*) n FROM practice_attempt_answers")[0]!.n).toBe(1);
    });

    it("looking at the lists closes timed-out tries too, and the daily limit still counts them", async () => {
      await timed({ p_attempts_per_day: 1 });
      const a = (await rpc("practice_score_start", stu, { p_config_id: cfg })).data;
      run("UPDATE practice_attempts SET expires_at = ? WHERE id = ?", new Date(Date.now() - 1000).toISOString(), a.id);
      const mine = (await rpc("practice_score_mine", stu)).data[0];
      expect(mine).toMatchObject({ open_attempt_id: null, used_today: 1 });
      expect((await rpc("practice_score_start", stu, { p_config_id: cfg })).message).toContain("ครบจำนวนครั้ง");
      // the teacher's sheet sees it as tried (not "doing")
      const b = (await rpc("practice_score_students", teacher, { p_config_id: cfg })).data;
      expect(b[0]).toMatchObject({ attempts: 1, in_progress: 0 });
    });
  });

  it("a locked term keeps the attempt but leaves the gradebook alone", async () => {
    const a = (await rpc("practice_score_start", stu, { p_config_id: cfg })).data;
    run("UPDATE academic_terms SET status = 'locked'");
    expect((await rpc("submit_practice_attempt", stu, { p_attempt_id: a.id })).ok).toBe(true);
    expect(rows("SELECT count(*) n FROM student_item_scores")[0]!.n).toBe(0);
  });
});

describe("practice score configs in linked classes", () => {
  beforeEach(() => {
    ins("teaching_assignments", { id: "ta2", classroom_id: "c3", academic_year: 2569, teacher_id: "u-teacher", term: 1, subject_id: "sb" });
    ins("teaching_assignments", { id: "ta3", classroom_id: "c2", academic_year: 2569, teacher_id: "u-teacher", term: 1, subject_id: "sb" });
    run("UPDATE teaching_assignments SET plan_group_id = 'grp' WHERE id IN ('ta', 'ta2', 'ta3')");
  });
  const cfgs = () => rows("SELECT c.teaching_assignment_id ta, c.question_count q, i.max_score m, i.mirror_key k, c.score_item_id i FROM practice_score_configs c JOIN score_items i ON i.id = c.score_item_id ORDER BY c.teaching_assignment_id");

  it("saving gives every linked class the same config on a paired column; saving again updates them all", async () => {
    await rpc("practice_score_save", teacher, SAVE);
    let r = cfgs();
    expect(r.map((x) => x.ta)).toEqual(["ta", "ta2", "ta3"]);
    expect(new Set(r.map((x) => x.k)).size).toBe(1);
    expect(r[0]!.k).toBe(r[0]!.i);
    await rpc("practice_score_save", teacher, { ...SAVE, p_question_count: 3, p_max_score: 20 });
    r = cfgs();
    expect(r.map((x) => [x.q, x.m])).toEqual([[3, 20], [3, 20], [3, 20]]);
    expect(rows("SELECT count(*) n FROM score_items")[0]!.n).toBe(3);
  });

  it("a class where someone already tried keeps its config and its rules; deleting leaves it too", async () => {
    await rpc("practice_score_save", teacher, SAVE);
    const mate = rows("SELECT id FROM practice_score_configs WHERE teaching_assignment_id = 'ta2'")[0]!.id;
    ins("practice_attempts", { config_id: mate, student_id: "s2", set_id: "ps" });
    await rpc("practice_score_save", teacher, { ...SAVE, p_question_count: 3 });
    expect(cfgs().map((x) => [x.ta, x.q])).toEqual([["ta", 3], ["ta2", 2], ["ta3", 3]]);
    const mine = rows("SELECT id FROM practice_score_configs WHERE teaching_assignment_id = 'ta'")[0]!.id;
    await rpc("practice_score_delete", teacher, { p_id: mine });
    expect(cfgs().map((x) => x.ta)).toEqual(["ta2"]);
  });

  it("reuses a column already paired in the other class instead of making a second one", async () => {
    await rpc("practice_score_save", teacher, SAVE);
    run("DELETE FROM practice_score_configs WHERE teaching_assignment_id = 'ta2'"); // the column stays, as practice_score_delete leaves it
    await rpc("practice_score_save", teacher, SAVE);
    expect(rows("SELECT count(*) n FROM score_items WHERE teaching_assignment_id = 'ta2'")[0]!.n).toBe(1);
    expect(cfgs().map((x) => x.ta)).toEqual(["ta", "ta2", "ta3"]);
  });
});

describe("D1 round trips of the student page's rpcs", () => {
  // D1 runs one call at a time per database, so under a burst the page's time is its number of calls: each of these must cost one when nothing has expired.
  const callsOf = async (name: string, as: As) => {
    const real = env.DB! as unknown as { prepare: (s: string) => Record<string, (...a: unknown[]) => unknown>; batch: (l: unknown[]) => unknown };
    let n = 0;
    const wrap = (st: Record<string, (...a: unknown[]) => unknown>): unknown => ({ bind: (...a: unknown[]) => wrap(st.bind!(...a) as never), all: () => (n++, st.all!()), first: () => (n++, st.first!()), run: () => (n++, st.run!()), __st: st });
    env = { ...env, DB: { prepare: (s: string) => wrap(real.prepare(s)), batch: (l: { __st: never }[]) => (n++, real.batch(l.map((x) => x.__st))) } as never };
    await rpc(name, as);
    return n;
  };
  it.each(["practice_score_mine", "practice_lesson_hidden_mine", "practice_topic_hidden_mine"])("%s is one call, for a student and for someone who is not one", async (name) => {
    expect(await callsOf(name, stu)).toBe(1);
    expect(await callsOf(name, teacher)).toBe(1);
  });
});
