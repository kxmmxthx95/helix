import { describe, expect, it } from "vitest";
import { resolveScorePct, scoreToGrade, sumItemScores, weightedItemScores } from "@/hooks/useScoreRecording";
import type { ScoreItem, StudentItemScore } from "@/lib/database.types";

describe("scoreToGrade", () => {
  it("maps boundary scores to the right band", () => {
    expect(scoreToGrade(100)).toBe(4);
    expect(scoreToGrade(80)).toBe(4);
    expect(scoreToGrade(79)).toBe(3.5);
    expect(scoreToGrade(50)).toBe(1);
    expect(scoreToGrade(49)).toBe(0);
    expect(scoreToGrade(0)).toBe(0);
  });
});

describe("sumItemScores", () => {
  const item = (kind: ScoreItem["kind"], max: number, id: string): ScoreItem => ({
    id,
    teaching_assignment_id: "ta",
    kind,
    label: id,
    max_score: max,
    description: null,
    due_date: null,
    publish_at: "",
    requires_submission: false,
    notified_at: null,
    mirror_key: null,
    created_at: "",
    updated_at: "",
  });
  const score = (itemId: string, studentId: string, value: number): StudentItemScore => ({
    id: `${itemId}-${studentId}`,
    score_item_id: itemId,
    student_id: studentId,
    score: value,
    feedback: null,
    created_at: "",
    updated_at: "",
  });

  it("sums only the given student and kind", () => {
    const items = [item("collect", 20, "i1"), item("collect", 30, "i2"), item("exam", 30, "i3")];
    const scores = [score("i1", "s1", 15), score("i2", "s1", 25), score("i3", "s1", 20), score("i1", "s2", 5)];
    expect(sumItemScores(items, scores, "s1", "collect")).toEqual({ score: 40, max: 50 });
    expect(sumItemScores(items, scores, "s1", "exam")).toEqual({ score: 20, max: 30 });
    expect(sumItemScores(items, scores, "s2", "collect")).toEqual({ score: 5, max: 50 });
  });
});

describe("weightedItemScores", () => {
  const base = { teaching_assignment_id: "ta", description: null, due_date: null, publish_at: "", requires_submission: false, notified_at: null, mirror_key: null, created_at: "", updated_at: "" };
  const items: ScoreItem[] = [
    { ...base, id: "i1", kind: "collect", label: "a", max_score: 20 },
    { ...base, id: "i2", kind: "collect", label: "b", max_score: 20 },
    { ...base, id: "i3", kind: "exam", label: "c", max_score: 20 },
  ];
  const sc = (item: string, v: number): StudentItemScore => ({ score_item_id: item, student_id: "s1", score: v }) as StudentItemScore;
  it("scales each kind's share to its ratio, whatever the items' max scores add up to", () => {
    const scores = [sc("i1", 20), sc("i2", 10), sc("i3", 3)];
    expect(weightedItemScores(items, scores, "s1", "collect", 70)).toEqual({ score: 52.5, max: 70 });
    expect(weightedItemScores(items, scores, "s1", "exam", 30)).toEqual({ score: 4.5, max: 30 });
  });
  it("weighs every exam round the same whatever its max", () => {
    const rounds: ScoreItem[] = [
      { ...base, id: "e1", kind: "exam", label: "mid", max_score: 20 },
      { ...base, id: "e2", kind: "exam", label: "final", max_score: 30 },
    ];
    expect(weightedItemScores(rounds, [sc("e1", 6), sc("e2", 15)], "s1", "exam", 30)).toEqual({ score: 12, max: 30 });
    expect(weightedItemScores(rounds, [sc("e1", 6)], "s1", "exam", 30)).toEqual({ score: 4.5, max: 30 });
  });
  it("a kind without items is 0 out of its ratio; without a ratio it is the plain sum", () => {
    expect(weightedItemScores([], [], "s1", "collect", 70)).toEqual({ score: 0, max: 70 });
    expect(weightedItemScores(items, [sc("i1", 20)], "s1", "collect", null)).toEqual({ score: 20, max: 40 });
  });
});

describe("resolveScorePct", () => {
  it("prefers the assignment override, falls back to department, else null", () => {
    expect(resolveScorePct({ score_collect_pct: 60, score_exam_pct: 40 }, { score_collect_pct: 70, score_exam_pct: 30 })).toEqual({
      collectPct: 60,
      examPct: 40,
    });
    expect(resolveScorePct({ score_collect_pct: null, score_exam_pct: null }, { score_collect_pct: 70, score_exam_pct: 30 })).toEqual({
      collectPct: 70,
      examPct: 30,
    });
    expect(resolveScorePct({ score_collect_pct: null, score_exam_pct: null }, null)).toBeNull();
  });
});
