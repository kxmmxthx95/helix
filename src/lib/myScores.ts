import {
  resolveScorePct,
  scoreToGrade,
  weightedCollectScores,
  weightedItemScores,
} from "@/hooks/useScoreRecording";
import type { ScoreItem, StudentItemScore } from "@/lib/database.types";

// The data call behind the student "ดูคะแนน" page: the worker's my_scores function (worker/src/rpc/my-scores.ts, ONE D1 call) and the
// totalling, which reuses the teacher gradebook's own functions so a student's total and grade match what the teacher sees.

export type MyScoresClient = {
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

export type MyScoresRaw = {
  assignments: {
    id: string;
    subject_id: string;
    term: number | null;
    code: string;
    name_th: string;
    grading_method: "graded" | "pass_fail";
    score_collect_pct: number | null;
    score_exam_pct: number | null;
    practice_budget: number | null;
    dept_collect_pct: number | null;
    dept_exam_pct: number | null;
  }[];
  items: { id: string; teaching_assignment_id: string; kind: "collect" | "exam"; label: string; max_score: number }[];
  scores: { score_item_id: string; score: number; feedback: string | null }[];
  practice: { teaching_assignment_id: string; score_item_id: string; topic_id: string | null }[];
  hiddenTopics: string[];
  statuses: { teaching_assignment_id: string; status: string }[];
  passFail: { teaching_assignment_id: string; passed: number; feedback: string | null }[];
  interviewItems: { id: string; teaching_assignment_id: string; label: string }[];
  interviewResults: { interview_item_id: string; passed: number }[];
};

export async function fetchMyScores(client: MyScoresClient, studentId: string): Promise<MyScoresRaw> {
  const { data, error } = await client.rpc("my_scores", { p_student_id: studentId });
  if (error) throw new Error(error.message);
  return data as MyScoresRaw;
}

export type SubjectScore = {
  id: string;
  code: string;
  name: string;
  /** Set when the room has this subject once per term, so the page can tell the rows apart. */
  term: number | null;
  items: MyScoresRaw["items"];
  scores: Map<string, { score: number; feedback: string | null }>;
  /** Practice column ids (shown as one expandable row). */
  practiceIds: Set<string>;
  /** Total as the gradebook computes it (unscored columns count 0); `max` is 100 when the class has a ratio. */
  total: number;
  max: number;
  /** The two columns of the total as the gradebook weighs them: `max` is the subject's ratio (e.g. 70 / 30) when one is set, else the raw points. */
  collect: { score: number; max: number };
  exam: { score: number; max: number };
  /** The collect / exam ratio of the class (else the department's); null when none is set. */
  ratio: { collect: number; exam: number } | null,
  /** Share of the points that are already scored, 0-100 (null = nothing scored). */
  scoredPct: number | null;
  scored: number;
  /** Columns still waiting for a score (practice columns do not count when a practice budget folds them in). */
  missing: number;
  /** A manual ร/มส, else the 0-4 grade once every column that counts has a score; null before that. */
  grade: string | null;
  passFail: { passed: boolean; feedback: string | null } | null;
  /** สอบสัมภาษณ์ items that have started, `passed` null = not interviewed yet. Any item not passed makes the grade ร. */
  interviews: { id: string; label: string; passed: boolean | null }[];
};

const round2 = (n: number) => Math.round(n * 100) / 100;

export function summarizeScores(raw: MyScoresRaw, studentId: string): SubjectScore[] {
  const hidden = new Set(raw.hiddenTopics);
  const scoreById = new Map(raw.scores.map((s) => [s.score_item_id, s]));
  const rows = raw.scores.map((s) => ({ student_id: studentId, score_item_id: s.score_item_id, score: s.score }) as StudentItemScore);
  return raw.assignments.map((a): SubjectScore => {
    const items = raw.items.filter((i) => i.teaching_assignment_id === a.id);
    const cfgs = raw.practice.filter((p) => p.teaching_assignment_id === a.id);
    const base = { id: a.id, code: a.code, name: a.name_th, term: a.term, items, scores: scoreById, practiceIds: new Set(cfgs.map((p) => p.score_item_id)) };
    if (a.grading_method === "pass_fail") {
      const pf = raw.passFail.find((p) => p.teaching_assignment_id === a.id);
      return { ...base, total: 0, max: 0, collect: { score: 0, max: 0 }, exam: { score: 0, max: 0 }, ratio: null, scoredPct: null, scored: 0, missing: 0, grade: null, interviews: [], passFail: pf ? { passed: !!pf.passed, feedback: pf.feedback } : null };
    }
    const pct = resolveScorePct(a, { score_collect_pct: a.dept_collect_pct, score_exam_pct: a.dept_exam_pct });
    const asItems = items as unknown as ScoreItem[];
    const practice = a.practice_budget
      ? { budget: a.practice_budget, all: base.practiceIds, shown: new Set(cfgs.filter((p) => !(p.topic_id && hidden.has(p.topic_id))).map((p) => p.score_item_id)) }
      : null;
    const collect = weightedCollectScores(asItems, rows, studentId, pct?.collectPct ?? null, practice);
    const exam = weightedItemScores(asItems, rows, studentId, "exam", pct?.examPct ?? null);
    const total = round2(collect.score + exam.score);
    const max = round2(collect.max + exam.max);
    const scoredItems = items.filter((i) => scoreById.has(i.id));
    const scoredMax = scoredItems.reduce((n, i) => n + i.max_score, 0);
    const got = scoredItems.reduce((n, i) => n + scoreById.get(i.id)!.score, 0);
    // With a practice budget the untried topics already count 0 in the total, so they do not hold the grade back.
    const counted = items.filter((i) => !(practice && base.practiceIds.has(i.id)));
    const missing = counted.filter((i) => !scoreById.has(i.id)).length;
    const status = raw.statuses.find((s) => s.teaching_assignment_id === a.id)?.status ?? null;
    const interviews = raw.interviewItems
      .filter((i) => i.teaching_assignment_id === a.id)
      .map((i) => {
        const r = raw.interviewResults.find((x) => x.interview_item_id === i.id);
        return { id: i.id, label: i.label, passed: r ? !!r.passed : null };
      });
    const grade = status ?? (interviews.some((i) => i.passed !== true) ? "ร" : null) ?? (items.length > 0 && missing === 0 && max > 0 ? String(scoreToGrade((total / max) * 100)) : null);
    return { ...base, total, max, collect, exam, ratio: pct ? { collect: pct.collectPct, exam: pct.examPct } : null, scoredPct: scoredMax > 0 ? Math.round((got / scoredMax) * 100) : null, scored: scoredItems.length, missing, grade, interviews, passFail: null };
  });
}

/**
 * What a column is called on the page. Exam columns are labelled "สอบกลางภาค ครั้งที่ 1 อ33101 ภาษาอังกฤษพื้นฐาน · อ33203 ภาษาอังกฤษเพิ่มเติม ม.6/1"
 * (the type, the round, then every subject and the room it is shared by); the page only needs the type and the round, and the subject is the card
 * heading anyway. Cut from the first subject code on, then a trailing room.
 */
export function itemTitle(label: string): string {
  const t = label
    .replace("แบบฝึกหัด: ", "")
    .replace(/\s*·?\s*[ก-ฮ]\d{5}.*$/u, "")
    .replace(/\s*ม\.\d+\/\d+\s*$/u, "")
    .trim();
  return t || label;
}
