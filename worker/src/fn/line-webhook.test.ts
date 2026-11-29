// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { schemaDb } from "../api/testdb";
import { lineWebhook } from "./line-webhook";

let raw: ReturnType<typeof schemaDb>["raw"];
let env: any;
const rows = (sql: string) => raw.prepare(sql).all() as Record<string, any>[];
const replies: string[] = [];
const f = (async (_u: string, init: RequestInit) => { replies.push(JSON.parse(init.body as string).messages[0].text); return new Response("{}"); }) as unknown as typeof fetch;
async function sign(body: string, secret = "sec") {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(body)))));
}
const hook = async (events: object[], sig?: string) => {
  const body = JSON.stringify({ events });
  return lineWebhook(new Request("https://w.test/line-webhook", { method: "POST", headers: { "x-line-signature": sig ?? (await sign(body)) }, body }), env, f);
};
const msg = (text: string, user = "U1") => ({ type: "message", replyToken: "rt", source: { userId: user }, message: { type: "text", text } });
beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  env = { DB: t.d1, LINE_CHANNEL_SECRET: "sec", LINE_CHANNEL_ACCESS_TOKEN: "tok" };
  replies.length = 0;
  raw.prepare("INSERT INTO profiles(id,first_name,last_name) VALUES ('p','a','b')").run();
  raw.prepare("INSERT INTO line_link_codes(code, profile_id, expires_at) VALUES ('ABC123', 'p', ?)").run(...([new Date(Date.now() + 600e3).toISOString()] as never[]));
});

describe("line webhook", () => {
  it("rejects a missing or wrong signature before touching anything", async () => {
    expect((await hook([msg("ABC123")], "bad")).status).toBe(401);
    expect((await lineWebhook(new Request("https://w.test/x", { method: "POST", body: "{}" }), env, f)).status).toBe(401);
    expect(rows("SELECT line_user_id FROM profiles")).toEqual([{ line_user_id: null }]);
  });
  it("links the sender with a valid code (case and spaces ignored), spends the code, and replies", async () => {
    expect((await hook([msg(" abc123 ")])).status).toBe(200);
    expect(rows("SELECT line_user_id FROM profiles")).toEqual([{ line_user_id: "U1" }]);
    expect(rows("SELECT used_at FROM line_link_codes")[0]!.used_at).toBeTruthy();
    expect(replies).toEqual(["ผูกบัญชีสำเร็จ — จะได้รับแจ้งเตือนงาน/คะแนนทาง LINE"]);
    await hook([msg("ABC123", "U2")]); // used: cannot be taken over
    expect(rows("SELECT line_user_id FROM profiles")).toEqual([{ line_user_id: "U1" }]);
    expect(replies[1]).toBe("ไม่พบรหัส หรือรหัสหมดอายุแล้ว ลองสร้างรหัสใหม่ในระบบ");
  });
  it("unknown and expired codes get the same reply; other events are ignored", async () => {
    raw.prepare("UPDATE line_link_codes SET expires_at = '2020-01-01T00:00:00.000Z'").run();
    await hook([msg("ABC123"), msg("NOPE00"), { type: "follow", replyToken: "r" }, { type: "message", replyToken: "r", source: { userId: "U" }, message: { type: "image" } }]);
    expect(replies).toHaveLength(2);
    expect(new Set(replies).size).toBe(1);
    expect(rows("SELECT line_user_id FROM profiles")).toEqual([{ line_user_id: null }]);
  });
});
