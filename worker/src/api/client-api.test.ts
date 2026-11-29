// @vitest-environment node
// src/lib/workerApi.json tells the browser client which tables / functions the worker serves. It is generated here; run with UPDATE_WORKER_API=1 to rewrite it.
import { readFileSync, writeFileSync } from "node:fs";
import { expect, it } from "vitest";
import policies from "../../d1/policies.json";
import writes from "../../d1/writes.json";
import { FUNCTION_NAMES } from "../fn";
import { REGISTRY } from "../rpc";

const FILE = new URL("../../../src/lib/workerApi.json", import.meta.url);
const sorted = (a: string[]) => [...a].sort();
const current = {
  read: sorted(Object.entries(policies as Record<string, { select?: unknown[] }>).filter(([, p]) => p.select?.length).map(([t]) => t)),
  write: sorted((writes as { tables: string[] }).tables),
  rpc: sorted(Object.keys(REGISTRY)),
  fn: FUNCTION_NAMES,
};

it("src/lib/workerApi.json lists exactly what the worker serves", () => {
  if (process.env.UPDATE_WORKER_API) writeFileSync(FILE, JSON.stringify(current, null, 1) + "\n");
  expect(JSON.parse(readFileSync(FILE, "utf8"))).toEqual(current);
});

it("the answer-safe exam views never expose answer columns through the API", async () => {
  const cols = (await import("../../d1/columns.json")).default as Record<string, { col: string }[]>;
  const names = [...cols.exam_questions_for_attempt!, ...cols.exam_question_choices_for_attempt!].map((c) => c.col);
  for (const answer of ["correct_answer", "is_correct", "explanation", "plan_topic_id"]) expect(names).not.toContain(answer);
});
