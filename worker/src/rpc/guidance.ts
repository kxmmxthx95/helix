import { fail, type Rpc } from "./common";

/**
 * Career guidance (Holland RIASEC). The client sends only the 48 raw answers (1-5); the scores are computed here, so they cannot be forged.
 * Answer k belongs to group k % 6 in the order R, I, A, S, E, C (the client's question list is interleaved the same way: src/lib/guidance.ts).
 */
const GROUPS = ["r", "i", "a", "s", "e", "c"] as const;
const N = 48;

async function submit(c: Parameters<Rpc>[0]): Promise<unknown> {
  const a = c.args.p_answers;
  if (!Array.isArray(a) || a.length !== N || !a.every((v) => Number.isInteger(v) && v >= 1 && v <= 5)) fail("คำตอบไม่ครบหรือไม่ถูกต้อง");
  const answers = a as number[];
  const student = await c.one<{ id: string }>(`SELECT id FROM students WHERE profile_id = ?`, c.who.uid);
  if (!student) return fail("เฉพาะนักเรียนที่ทำแบบทดสอบได้");
  const score = GROUPS.map((_, g) => answers.reduce((s, v, k) => (k % 6 === g ? s + v : s), 0));
  // top 3, ties keep R-I-A-S-E-C order (sort is stable)
  const code = GROUPS.map((g, i) => ({ g, s: score[i]! })).sort((x, y) => y.s - x.s).slice(0, 3).map((x) => x.g.toUpperCase()).join("");
  const id = crypto.randomUUID();
  await c.write([{
    sql: `INSERT INTO guidance_results (id, student_id, answers, score_r, score_i, score_a, score_s, score_e, score_c, code) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [id, student.id, JSON.stringify(answers), ...score, code],
  }]);
  return { id, code, scores: Object.fromEntries(GROUPS.map((g, i) => [g, score[i]])) };
}

export const guidance: Record<string, Rpc> = { guidance_submit: submit };
