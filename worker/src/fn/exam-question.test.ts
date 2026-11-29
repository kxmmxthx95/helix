// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateExamQuestion } from "./exam-question";

const token = `h.${btoa(JSON.stringify({ sub: "u", session_id: "s" }))}.s`;
const env = { DB: {} as never, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x", GROQ_API_KEY: "g" };
const ask = (body: unknown, e: object = env, auth = true) => generateExamQuestion(new Request("https://w.test/fn/x", { method: "POST", headers: auth ? { authorization: `Bearer ${token}` } : {}, body: JSON.stringify(body) }), e as never, groq);
let reply: () => Response;
let sent: any;
const groq = (async (_u: string, init: RequestInit) => { sent = JSON.parse(init.body as string); return reply(); }) as unknown as typeof fetch;
const model = (o: object) => () => Response.json({ choices: [{ message: { content: JSON.stringify(o) } }] });
beforeEach(() => vi.stubGlobal("fetch", async () => Response.json({ id: "u" })));
afterEach(() => vi.unstubAllGlobals());

describe("generate-exam-question", () => {
  it("passes the chat to the model with the system prompt, and returns the envelope", async () => {
    reply = model({ reply: "อยากได้หัวข้ออะไร", done: false, question: { type: "short_answer", prompt: "x", choices: [] } });
    const r = await ask({ messages: [{ role: "user", content: "ช่วยออกข้อสอบ" }] });
    expect(r).toEqual({ reply: "อยากได้หัวข้ออะไร", done: false, question: null }); // an unfinished chat never hands out a question
    expect(sent.messages[0].role).toBe("system");
    expect(sent.messages[1]).toEqual({ role: "user", content: "ช่วยออกข้อสอบ" });
    expect(sent.response_format).toEqual({ type: "json_object" });
  });
  it("a finished question is returned, but a malformed one (one choice, no correct answer, empty prompt) is a 502", async () => {
    const q = { type: "multiple_choice", difficulty: "easy", topic: "t", prompt: "1+1?", choices: [{ label: "1", is_correct: false }, { label: "2", is_correct: true }], correct_answer: null };
    reply = model({ reply: "ok", done: true, question: q });
    expect((await ask({ messages: [{ role: "user", content: "a" }] })).question).toEqual(q);
    for (const bad of [{ ...q, choices: [{ label: "1", is_correct: true }] }, { ...q, choices: [{ label: "1", is_correct: false }, { label: "2", is_correct: false }] }, { ...q, prompt: " " }]) {
      reply = model({ reply: "ok", done: true, question: bad });
      await expect(ask({ messages: [{ role: "user", content: "a" }] })).rejects.toMatchObject({ status: 502, message: "model returned malformed question" });
    }
  });
  it("rejects: no login, empty history, no key, model errors / junk", async () => {
    await expect(ask({ messages: [{ role: "user", content: "a" }] }, env, false)).rejects.toMatchObject({ status: 401 });
    await expect(ask({ messages: [] })).rejects.toMatchObject({ status: 400 });
    await expect(ask({ messages: [{ role: "user", content: "a" }] }, { ...env, GROQ_API_KEY: undefined })).rejects.toMatchObject({ status: 500 });
    reply = () => new Response("rate limited", { status: 429 });
    await expect(ask({ messages: [{ role: "user", content: "a" }] })).rejects.toMatchObject({ status: 502, message: "groq error: rate limited" });
    reply = () => Response.json({ choices: [{ message: { content: "not json" } }] });
    await expect(ask({ messages: [{ role: "user", content: "a" }] })).rejects.toMatchObject({ message: "model did not return valid json" });
    reply = model({ reply: " ", done: false });
    await expect(ask({ messages: [{ role: "user", content: "a" }] })).rejects.toMatchObject({ message: "model returned no reply" });
  });
});
