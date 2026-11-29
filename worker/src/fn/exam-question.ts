import { ApiFailure } from "../api/manifest";
import type { ApiEnv } from "../api/query";
import { authenticate } from "../api/identity";

/**
 * generate-exam-question: the AI chat drawer of the question bank. The client resends the whole message history each turn (stateless); the model answers in a
 * {reply, done, question} envelope. Any signed-in user may draft; saving the question still goes through the normal write policy of exam_questions.
 */
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const MODEL = "moonshotai/kimi-k2-instruct";

type ChoiceOut = { label: string; is_correct: boolean };
type GeneratedQuestion = { type: "multiple_choice" | "true_false" | "short_answer"; difficulty: "easy" | "medium" | "hard"; topic: string; prompt: string; choices: ChoiceOut[]; correct_answer: string | null };

const SYSTEM = `คุณเป็นผู้ช่วยครูไทยออกข้อสอบ คุยกับครูเพื่อรวบรวมข้อมูลที่จำเป็น (หัวข้อ, ประเภทคำถาม, ระดับความยาก) ถ้าข้อมูลยังไม่พอ ให้ถามคำถามสั้นๆ ต่อ (done=false, question=null) ถ้าข้อมูลพอแล้วให้แต่งข้อสอบ 1 ข้อทันที (done=true พร้อม question) ทุกข้อความเป็นภาษาไทย ตอบเป็น JSON เท่านั้นตาม schema นี้ ห้ามมีข้อความอื่นนอก JSON:
{
  "reply": string (ข้อความคุยกับครู — คำถามต่อ หรือสรุปว่าสร้างข้อสอบให้แล้ว),
  "done": boolean,
  "question": null หรือ {
    "type": "multiple_choice" | "true_false" | "short_answer",
    "difficulty": "easy" | "medium" | "hard",
    "topic": string,
    "prompt": string (โจทย์),
    "choices": [{"label": string, "is_correct": boolean}, ...],
    "correct_answer": string หรือ null
  }
}
กติกาของ choices/correct_answer ตาม type:
- multiple_choice: choices มี 4 ข้อ ต้องมี is_correct เป็น true เพียง 1 ข้อ, correct_answer เป็น null
- true_false: choices เป็น [{"label":"ถูก","is_correct":...},{"label":"ผิด","is_correct":...}] เท่านั้น, correct_answer เป็น null
- short_answer: choices เป็น [], correct_answer เป็นคำตอบสั้นๆ`;

type Env = ApiEnv & { GROQ_API_KEY?: string };
const fail = (status: number, error: string) => new ApiFailure(status, "fn_error", error);

export async function generateExamQuestion(req: Request, env: Env, f: typeof fetch = fetch) {
  await authenticate(req, env);
  const body = (await req.json().catch(() => null)) as { messages?: { role: "user" | "assistant"; content: string }[] } | null;
  if (!body) throw fail(400, "invalid json body");
  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length === 0) throw fail(400, "messages required");
  if (!env.GROQ_API_KEY) throw fail(500, "GROQ_API_KEY not configured");

  const res = await f(GROQ_URL, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${env.GROQ_API_KEY}` },
    body: JSON.stringify({ model: MODEL, messages: [{ role: "system", content: SYSTEM }, ...messages], response_format: { type: "json_object" }, temperature: 0.7 }),
  });
  if (!res.ok) throw fail(502, `groq error: ${await res.text()}`);
  const content = ((await res.json()) as { choices?: { message?: { content?: string } }[] }).choices?.[0]?.message?.content;
  if (!content) throw fail(502, "empty completion");

  let parsed: { reply?: string; done?: boolean; question?: GeneratedQuestion | null };
  try { parsed = JSON.parse(content); } catch { throw fail(502, "model did not return valid json"); }
  if (!parsed.reply?.trim()) throw fail(502, "model returned no reply");
  if (parsed.done && parsed.question) {
    const q = parsed.question;
    const validChoices = q.type === "multiple_choice" ? q.choices.length >= 2 && q.choices.some((c) => c.is_correct) : q.type === "true_false" ? q.choices.length === 2 : true;
    if (!q.prompt?.trim() || !validChoices) throw fail(502, "model returned malformed question");
  }
  return { reply: parsed.reply, done: !!parsed.done, question: parsed.done ? (parsed.question ?? null) : null };
}
