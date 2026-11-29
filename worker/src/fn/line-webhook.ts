/**
 * LINE Messaging API webhook: account linking. A profile makes a one-time code in the app (line_link_codes) and sends it to the school's official account;
 * this matches the text against an unexpired, unused code and points profiles.line_user_id at the sender. LINE's servers carry no login: the request is
 * trusted only if X-Line-Signature is the HMAC-SHA256 of the body under the channel secret. The webhook URL has to be changed in the LINE Developers console.
 */
const REPLY_URL = "https://api.line.me/v2/bot/message/reply";
export interface LineWebhookEnv { DB?: D1Database; LINE_CHANNEL_SECRET?: string; LINE_CHANNEL_ACCESS_TOKEN?: string }
type LineEvent = { type: string; replyToken?: string; source?: { userId?: string }; message?: { type: string; text?: string } };

async function validSignature(body: string, signature: string | null, secret: string): Promise<boolean> {
  if (!signature) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)))));
  let diff = expected.length ^ signature.length; // constant time
  for (let i = 0; i < Math.min(expected.length, signature.length); i++) diff |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  return diff === 0;
}

export async function lineWebhook(req: Request, env: LineWebhookEnv, f: typeof fetch = fetch): Promise<Response> {
  const text = await req.text();
  if (!env.LINE_CHANNEL_SECRET || !(await validSignature(text, req.headers.get("x-line-signature"), env.LINE_CHANNEL_SECRET))) return new Response("invalid signature", { status: 401 });
  if (!env.DB) return new Response("database not configured", { status: 503 });
  const db = env.DB;
  const reply = (replyToken: string, message: string) =>
    f(REPLY_URL, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}` }, body: JSON.stringify({ replyToken, messages: [{ type: "text", text: message }] }) }).catch(() => undefined);

  let events: LineEvent[];
  try { events = (JSON.parse(text) as { events: LineEvent[] }).events ?? []; } catch { return new Response("bad request", { status: 400 }); }
  for (const ev of events) {
    if (ev.type !== "message" || ev.message?.type !== "text") continue;
    const userId = ev.source?.userId, replyToken = ev.replyToken, code = ev.message.text?.trim().toUpperCase();
    if (!userId || !replyToken || !code) continue;
    const link = await db.prepare("SELECT profile_id, expires_at, used_at FROM line_link_codes WHERE code = ?").bind(code).first<{ profile_id: string; expires_at: string; used_at: string | null }>();
    if (!link || link.used_at || Date.parse(link.expires_at) < Date.now()) { await reply(replyToken, "ไม่พบรหัส หรือรหัสหมดอายุแล้ว ลองสร้างรหัสใหม่ในระบบ"); continue; }
    // the code is spent in the same transaction that links the account; the WHERE keeps two simultaneous messages from both winning
    const [spent] = await db.batch([
      db.prepare("UPDATE line_link_codes SET used_at = ? WHERE code = ? AND used_at IS NULL RETURNING code").bind(new Date().toISOString(), code),
    ]);
    if (!spent!.results?.length) { await reply(replyToken, "ไม่พบรหัส หรือรหัสหมดอายุแล้ว ลองสร้างรหัสใหม่ในระบบ"); continue; }
    await db.prepare("UPDATE profiles SET line_user_id = ? WHERE id = ?").bind(userId, link.profile_id).run();
    await reply(replyToken, "ผูกบัญชีสำเร็จ — จะได้รับแจ้งเตือนงาน/คะแนนทาง LINE");
  }
  return new Response("ok");
}
