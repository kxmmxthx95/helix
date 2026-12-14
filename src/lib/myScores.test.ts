import { describe, expect, it } from "vitest";
import { summarizeScores, type MyScoresRaw } from "./myScores";

const raw = (over: Partial<MyScoresRaw> = {}): MyScoresRaw => ({
  assignments: [{ id: "a", subject_id: "s", term: null, code: "X1", name_th: "X", grading_method: "graded", score_collect_pct: 70, score_exam_pct: 30, practice_budget: null, dept_collect_pct: null, dept_exam_pct: null }],
  items: [
    { id: "c1", teaching_assignment_id: "a", kind: "collect", label: "งาน", max_score: 10 },
    { id: "e1", teaching_assignment_id: "a", kind: "exam", label: "สอบ", max_score: 40 },
  ],
  scores: [],
  practice: [],
  hiddenTopics: [],
  statuses: [],
  passFail: [],
  ...over,
});

describe("summarizeScores", () => {
  it("weights collect 70 / exam 30 like the gradebook and withholds the grade until every column is scored", () => {
    const [s] = summarizeScores(raw({ scores: [{ score_item_id: "e1", score: 20, feedback: null }] }), "stu");
    expect([s!.total, s!.max, s!.missing, s!.grade]).toEqual([15, 100, 1, null]); // exam 20/40 x 30; collect unscored = 0
    expect(s!.scoredPct).toBe(50);
  });
  it("gives the 0-4 grade once complete", () => {
    const [s] = summarizeScores(raw({ scores: [{ score_item_id: "c1", score: 9, feedback: null }, { score_item_id: "e1", score: 32, feedback: null }] }), "stu");
    expect([s!.total, s!.grade]).toEqual([87, "4"]); // 9/10 x 70 + 32/40 x 30 = 63 + 24
  });
  it("a manual ร/มส wins, even before the scores are complete", () => {
    const [s] = summarizeScores(raw({ statuses: [{ teaching_assignment_id: "a", status: "ร" }] }), "stu");
    expect(s!.grade).toBe("ร");
  });
  it("a practice budget folds practice columns into one share and they do not hold the grade back", () => {
    const [s] = summarizeScores(
      raw({
        assignments: [{ ...raw().assignments[0]!, score_collect_pct: 100, score_exam_pct: 0, practice_budget: 10 }],
        items: [{ id: "p1", teaching_assignment_id: "a", kind: "collect", label: "แบบฝึกหัด: ก", max_score: 10 }, { id: "p2", teaching_assignment_id: "a", kind: "collect", label: "แบบฝึกหัด: ข", max_score: 10 }],
        practice: [{ teaching_assignment_id: "a", score_item_id: "p1", topic_id: "t1" }, { teaching_assignment_id: "a", score_item_id: "p2", topic_id: "t2" }],
        hiddenTopics: ["t2"],
        scores: [{ score_item_id: "p1", score: 5, feedback: null }],
      }),
      "stu",
    );
    expect([s!.total, s!.missing]).toEqual([50, 0]); // only the shown topic p1 counts: share 5/10 of the budget, scaled into the 100-point collect share
  });
  it("pass/fail subjects carry the teacher's result and no score", () => {
    const [s] = summarizeScores(raw({ assignments: [{ ...raw().assignments[0]!, grading_method: "pass_fail" }], passFail: [{ teaching_assignment_id: "a", passed: 1, feedback: null }] }), "stu");
    expect(s!.passFail?.passed).toBe(true);
  });
});
