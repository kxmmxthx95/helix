// @vitest-environment node
// Runs only with GRADE_PARITY (scripts/grade-parity-pg.py: what Postgres grade_exam_attempt computes for real submitted attempts) and SHADOW_DB.
// The grading statements run in a transaction that is rolled back, so the sqlite copy stays untouched. Real data: not in CI.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sqliteD1 } from "../api/testdb";
import { gradeStatements } from "./exam";

const { GRADE_PARITY, SHADOW_DB } = process.env;
type Want = { id: string; score: number | null; answers: { q: string; ok: boolean | null; p: number | null }[] };

describe.skipIf(!GRADE_PARITY || !SHADOW_DB)("grade_exam_attempt: Postgres vs the port, real attempts", () => {
  const want: Want[] = GRADE_PARITY ? JSON.parse(readFileSync(GRADE_PARITY, "utf8")) : [];
  const { raw } = sqliteD1(SHADOW_DB);
  it("has attempts to compare", () => expect(want.length).toBeGreaterThan(50));
  it("every attempt gets the same correctness, points and total", () => {
    const diffs: string[] = [];
    for (const w of want) {
      raw.exec("BEGIN");
      try {
        for (const s of gradeStatements(w.id)) raw.prepare(s.sql).run(...(s.params as never[]));
        const score = (raw.prepare("SELECT score FROM exam_attempts WHERE id = ?").get(w.id as never) as { score: number | null } | undefined)?.score ?? null;
        const answers = (raw.prepare("SELECT question_id q, is_correct ok, points_awarded p FROM exam_attempt_answers WHERE attempt_id = ? ORDER BY question_id").all(w.id as never) as { q: string; ok: number | null; p: number | null }[])
          .map((a) => ({ q: a.q, ok: a.ok === null ? null : a.ok === 1, p: a.p }));
        if (score !== w.score || JSON.stringify(answers.map((a) => [a.q, a.ok, a.p])) !== JSON.stringify(w.answers.map((a) => [a.q, a.ok, a.p]))) diffs.push(`${w.id}: postgres score=${w.score} port=${score}`);
      } finally {
        raw.exec("ROLLBACK");
      }
    }
    expect(diffs).toEqual([]);
  });
});
