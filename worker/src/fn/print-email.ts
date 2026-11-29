import { ApiFailure } from "../api/manifest";
import { handleSelect, type ApiEnv } from "../api/query";
import { authenticate } from "../api/identity";
import { sendMail, type Connect } from "./smtp";

/**
 * send-print-email (รายการพิมพ์): emails one queued document as an attachment from the shared Gmail account. Permission = the caller can read the print request
 * (the select policy of doc_print_requests, same as the tab), so the department scope matches. Files are in the Supabase Storage bucket `subject-documents`
 * (read with the service-role key); each attempt, sent or failed, is logged in doc_print_emails.
 */
type Env = ApiEnv & { GMAIL_USER?: string; GMAIL_APP_PASSWORD?: string; SUPABASE_SERVICE_ROLE_KEY?: string };
const BUCKET = "subject-documents";
const MAX_BYTES = 30 * 1024 * 1024; // the bucket's own limit
const MAX_ATTACH_BYTES = 18 * 1024 * 1024; // Gmail takes 25 MB per message and base64 adds a third: bigger files go out as a download link
const LINK_TTL_SECONDS = 7 * 24 * 3600;
const MAX_RECIPIENTS = 5;
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const fail = (status: number, error: string) => new ApiFailure(status, "fn_error", error);
const objectUrl = (env: Env, path: string, kind = "") => `${env.SUPABASE_URL}/storage/v1/object/${kind}${BUCKET}/${path.split("/").map(encodeURIComponent).join("/")}`;

export async function sendPrintEmail(req: Request, env: Env, f: typeof fetch = fetch, connect?: Connect): Promise<{ ok: true }> {
  if (!env.DB) throw new ApiFailure(503, "PGRST000", "database not configured");
  const db = env.DB;
  const who = await authenticate(req, env);
  if (!env.GMAIL_USER || !env.GMAIL_APP_PASSWORD) throw fail(500, "ยังไม่ได้ตั้งค่าอีเมลผู้ส่ง (GMAIL_USER / GMAIL_APP_PASSWORD)");

  const body = (await req.json().catch(() => null)) as { requestId?: string; to?: unknown[] } | null;
  if (!body) throw fail(400, "invalid json body");
  const to = [...new Set((body.to ?? []).map((e) => String(e).trim()).filter(Boolean))];
  if (!body.requestId) throw fail(400, "missing requestId");
  if (to.length === 0) throw fail(400, "กรุณาระบุอีเมลผู้รับ");
  if (to.length > MAX_RECIPIENTS) throw fail(400, `ส่งได้ไม่เกิน ${MAX_RECIPIENTS} ที่อยู่ต่อครั้ง`);
  const badAddress = to.find((e) => !EMAIL_RE.test(e));
  if (badAddress) throw fail(400, `อีเมลไม่ถูกต้อง: ${badAddress}`);

  // the caller's own read of the request is the permission check (policies of doc_print_requests and doc_files apply)
  const sel = await handleSelect(new Request("https://worker.internal/q", {
    method: "POST", headers: { authorization: req.headers.get("authorization") ?? "" },
    body: JSON.stringify({ table: "doc_print_requests", columns: ["id", "department_id", "copies", "note"], embeds: [{ alias: "doc_files", table: "doc_files", columns: ["title", "file_name", "file_path"] }],
      filters: [{ col: "id", op: "eq", val: body.requestId }], ors: [], order: [], single: "maybe" }),
  }), env);
  const request = sel.data as { id: string; department_id: string | null; copies: number; note: string | null; doc_files: { title: string; file_name: string; file_path: string } | null } | null;
  const file = request?.doc_files;
  if (!request || !file) throw fail(404, "ไม่พบคำขอพิมพ์หรือไม่มีสิทธิ์ดูไฟล์นี้");
  if (!env.SUPABASE_SERVICE_ROLE_KEY) throw fail(500, "ดาวน์โหลดไฟล์ไม่สำเร็จ");
  const storage = { authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`, apikey: env.SUPABASE_SERVICE_ROLE_KEY };

  const dl = await f(objectUrl(env, file.file_path), { headers: storage });
  if (!dl.ok) throw fail(500, "ดาวน์โหลดไฟล์ไม่สำเร็จ");
  const size = Number(dl.headers.get("content-length") ?? NaN);
  if (size > MAX_BYTES) { await dl.body?.cancel(); throw fail(400, "ไฟล์ใหญ่เกิน 30MB ส่งทางอีเมลไม่ได้"); }
  const asLink = size > MAX_ATTACH_BYTES;
  let content: Uint8Array | null = null, signed = "";
  if (asLink) {
    await dl.body?.cancel(); // only the size mattered
    const s = await f(objectUrl(env, file.file_path, "sign/"), { method: "POST", headers: { ...storage, "content-type": "application/json" }, body: JSON.stringify({ expiresIn: LINK_TTL_SECONDS }) });
    const j = s.ok ? ((await s.json()) as { signedURL?: string }) : null;
    if (!j?.signedURL) throw fail(500, "สร้างลิงก์ดาวน์โหลดไม่สำเร็จ");
    signed = `${env.SUPABASE_URL}/storage/v1${j.signedURL}&download=${encodeURIComponent(file.file_name)}`;
  } else {
    content = new Uint8Array(await dl.arrayBuffer());
    if (content.length > MAX_BYTES) throw fail(400, "ไฟล์ใหญ่เกิน 30MB ส่งทางอีเมลไม่ได้");
  }

  const me = await db.prepare("SELECT first_name, last_name FROM profiles WHERE id = ?").bind(who.uid).first<{ first_name: string; last_name: string }>();
  const sender = me ? `${me.first_name} ${me.last_name}` : "ผู้ใช้ระบบ";
  const lines = [`ไฟล์: ${file.title}`, `จำนวน: ${request.copies} ชุด`];
  if (request.note) lines.push(`หมายเหตุ: ${request.note}`);
  if (asLink) lines.push(`ไฟล์ใหญ่เกินกว่าจะแนบ ดาวน์โหลดได้ที่ (ลิงก์หมดอายุใน 7 วัน): ${signed}`);
  lines.push("", `ส่งโดย ${sender} (Helix)`);

  // ประวัติการส่ง: one row per attempt. A logging failure must not fail the send.
  const record = (status: "sent" | "failed", error?: string) =>
    db.prepare("INSERT INTO doc_print_emails (request_id, department_id, doc_title, file_name, copies, recipients, sent_by, status, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(request.id, request.department_id, file.title, file.file_name, request.copies, JSON.stringify(to), who.uid, status, error ?? null).run().catch((e) => console.error("doc_print_emails insert failed:", (e as Error).message));
  try {
    await sendMail({ host: "smtp.gmail.com", port: 465, user: env.GMAIL_USER, pass: env.GMAIL_APP_PASSWORD }, {
      from: { name: `Helix (${sender})`, address: env.GMAIL_USER }, to, subject: `ขอให้พิมพ์เอกสาร: ${file.title} (${request.copies} ชุด)`, text: lines.join("\n"),
      attachments: content ? [{ filename: file.file_name, contentType: dl.headers.get("content-type") || "application/octet-stream", content }] : [],
    }, connect);
  } catch (e) {
    await record("failed", (e as Error).message.slice(0, 500));
    throw fail(502, `ส่งอีเมลไม่สำเร็จ: ${(e as Error).message}`);
  }
  await record("sent");
  return { ok: true };
}
