import { expect, it } from "vitest";
import { weightedCollectScores } from "./useScoreRecording";
import type { ScoreItem, StudentItemScore } from "@/lib/database.types";

const item = (id: string, max: number) => ({ id, kind: "collect", max_score: max }) as unknown as ScoreItem;
const sc = (id: string, score: number) => ({ student_id: "s", score_item_id: id, score }) as unknown as StudentItemScore;

// ใบงาน (max 30) + three practice topics (max 5 each); collect share 70, practice budget 20
const items = [item("w", 30), item("a", 5), item("b", 5), item("c", 5)];
const all = new Set(["a", "b", "c"]);

it("without a budget the old per-item weighting applies", () => {
  const r = weightedCollectScores(items, [sc("w", 30), sc("a", 5)], "s", 70, null);
  expect(r).toEqual({ score: Math.round((35 / 45) * 70 * 100) / 100, max: 70 });
});

it("with a budget the shown topics average into it, an untried topic counts 0, scaled into the collect share", () => {
  // a full, b half, c untried => mean share 0.5 => 10 of 20; ใบงาน 30/30 => (30+10)/(30+20) * 70 = 56
  expect(weightedCollectScores(items, [sc("w", 30), sc("a", 5), sc("b", 2.5)], "s", 70, { budget: 20, all, shown: all })).toEqual({ score: 56, max: 70 });
});

it("a hidden topic leaves the average; no shown topic leaves practice out of the max", () => {
  // c hidden: mean of a(1), b(0.5) = 0.75 => 15 of 20 => (30+15)/50 * 70 = 63
  expect(weightedCollectScores(items, [sc("w", 30), sc("a", 5), sc("b", 2.5)], "s", 70, { budget: 20, all, shown: new Set(["a", "b"]) }).score).toBe(63);
  expect(weightedCollectScores(items, [sc("w", 15)], "s", 70, { budget: 20, all, shown: new Set() })).toEqual({ score: 35, max: 70 });
});
