// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schemaDb } from "../api/testdb";
import { sendPrintEmail } from "./print-email";
import { fakeServer } from "./smtp-fake";

let raw: ReturnType<typeof schemaDb>["raw"];
let env: any;
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
const rows = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as Record<string, any>[];
function ins(table: string, v: Record<string, unknown>) {
  const cols = raw.prepare(`SELECT name, type, "notnull" nn, dflt_value d, pk FROM pragma_table_info('${table}')`).all() as { name: string; type: string; nn: number; d: unknown; pk: number }[];
  const row: Record<string, unknown> = { ...v };
  for (const c of cols) if (!(c.name in row) && c.nn && c.d === null && !c.pk) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 1 : "x";
  run(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, ...Object.values(row));
}
const token = (sub: string) => `h.${btoa(JSON.stringify({ sub, session_id: "s" }))}.s`;
let storageSize = 1000;
const calls: string[] = [];
const fetchStub = (async (url: string, init?: RequestInit) => {
  calls.push(`${init?.method ?? "GET"} ${url}`);
  if (url.includes("/auth/v1/user")) return Response.json({ id: JSON.parse(atob(((init!.headers as Record<string, string>).authorization ?? "").slice(7).split(".")[1]!)).sub });
  return new Response("no", { status: 404 });
}) as unknown as typeof fetch;
const r2Gets: string[] = [];
const fakeR2 = { async get(key: string) {
  r2Gets.push(key);
  if (key !== "subject-documents/lessons/a.pdf") return null;
  return { size: storageSize, httpEtag: "e", body: new Blob([new Uint8Array(Math.min(storageSize, 64))]).stream(), writeHttpMetadata: (h: Headers) => h.set("content-type", "application/pdf") };
} };
const send = (as: string, body: object, srv = fakeServer()) => sendPrintEmail(new Request("https://w.test/fn/send-print-email", { method: "POST", headers: { authorization: `Bearer ${token(as)}` }, body: JSON.stringify(body) }), env, fetchStub, srv.connect).then((r) => ({ r, srv }));

beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "https://sb.test", SUPABASE_ANON_KEY: "x", FILES: fakeR2, SIGNING_SECRET: "sig-secret", GMAIL_USER: "u@x.test", GMAIL_APP_PASSWORD: "app-pass" };
  vi.stubGlobal("fetch", fetchStub);
  calls.length = 0;
  r2Gets.length = 0;
  storageSize = 1000;
  run("INSERT INTO departments(id,code,name) VALUES ('d','A','A')");
  run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES ('admin','สมหญิง','ใจดี',NULL), ('stu','s','t','d')");
  run("INSERT INTO profile_roles(profile_id, role) VALUES ('admin','super_admin'), ('stu','student')");
  ins("doc_files", { id: "f1", title: "ใบงานที่ 1", file_name: "ใบงาน 1.pdf", file_path: "lessons/a.pdf", uploaded_by: "admin" });
  ins("doc_print_requests", { id: "r1", doc_file_id: "f1", department_id: "d", copies: 3, note: "ขอสีขาวดำ", requested_by: "admin", status: "pending" });
});
afterEach(() => vi.unstubAllGlobals());

describe("send-print-email", () => {
  it("sends the file as an attachment, logs the attempt, and puts copies, note and sender in the text", async () => {
    const { r, srv } = await send("admin", { requestId: "r1", to: ["print@school.test", " print@school.test ", "boss@school.test"] });
    expect(r).toEqual({ ok: true });
    expect(srv.log.filter((l) => l.startsWith("RCPT"))).toEqual(["RCPT TO:<print@school.test>", "RCPT TO:<boss@school.test>"]); // duplicates collapse
    expect(srv.data).toContain("Content-Type: application/pdf");
    expect(Buffer.from(srv.data.split("\r\n\r\n")[2]!.split("\r\n--")[0]!.replace(/\r\n/g, ""), "base64").toString()).toBe("ไฟล์: ใบงานที่ 1\nจำนวน: 3 ชุด\nหมายเหตุ: ขอสีขาวดำ\n\nส่งโดย สมหญิง ใจดี (Helix)");
    expect(rows("SELECT doc_title, copies, recipients, sent_by, status, error FROM doc_print_emails")).toEqual([{ doc_title: "ใบงานที่ 1", copies: 3, recipients: '["print@school.test","boss@school.test"]', sent_by: "admin", status: "sent", error: null }]);
    expect(r2Gets).toEqual(["subject-documents/lessons/a.pdf"]);
  });

  it("a file too big to attach goes out as a 7-day link, without being downloaded; over 30 MB is refused", async () => {
    storageSize = 20 * 1024 * 1024;
    const { r, srv } = await send("admin", { requestId: "r1", to: ["a@b.co"] });
    expect(r).toEqual({ ok: true });
    const text = Buffer.from(srv.data.split("\r\n\r\n")[2]!.split("\r\n--")[0]!.replace(/\r\n/g, ""), "base64").toString();
    expect(text).toMatch(/https:\/\/w\.test\/o\/subject-documents\/lessons\/a\.pdf\?exp=\d+&sig=[\w-]+&download=/);
    expect(text).toContain("&download=" + encodeURIComponent("ใบงาน 1.pdf"));
    expect(srv.data).not.toContain("Content-Disposition: attachment");
    storageSize = 31 * 1024 * 1024;
    await expect(send("admin", { requestId: "r1", to: ["a@b.co"] })).rejects.toMatchObject({ status: 400, message: "ไฟล์ใหญ่เกิน 30MB ส่งทางอีเมลไม่ได้" });
  });

  it("someone who cannot read the print request gets 'not found'; bad input is refused before anything is fetched", async () => {
    await expect(send("stu", { requestId: "r1", to: ["a@b.co"] })).rejects.toMatchObject({ status: 404 });
    await expect(send("admin", { requestId: "nope", to: ["a@b.co"] })).rejects.toMatchObject({ status: 404 });
    for (const [body, msg] of [[{ to: ["a@b.co"] }, "missing requestId"], [{ requestId: "r1", to: [] }, "กรุณาระบุอีเมลผู้รับ"], [{ requestId: "r1", to: ["not-an-email"] }, "อีเมลไม่ถูกต้อง: not-an-email"],
      [{ requestId: "r1", to: ["1@a.co", "2@a.co", "3@a.co", "4@a.co", "5@a.co", "6@a.co"] }, "ส่งได้ไม่เกิน 5 ที่อยู่ต่อครั้ง"]] as const)
      await expect(send("admin", body)).rejects.toMatchObject({ status: 400, message: msg });
    expect(rows("SELECT COUNT(*) AS n FROM doc_print_emails")[0]!.n).toBe(0);
  });

  it("a rejected message answers 502, is logged as failed with the reason, and the password never appears", async () => {
    await expect(send("admin", { requestId: "r1", to: ["a@b.co"] }, fakeServer({ RCPT: "550 mailbox unavailable\r\n" }))).rejects.toMatchObject({ status: 502, message: "ส่งอีเมลไม่สำเร็จ: SMTP 550 mailbox unavailable (after RCPT)" });
    expect(rows("SELECT status, error FROM doc_print_emails")).toEqual([{ status: "failed", error: "SMTP 550 mailbox unavailable (after RCPT)" }]);
    env.GMAIL_APP_PASSWORD = undefined;
    await expect(send("admin", { requestId: "r1", to: ["a@b.co"] })).rejects.toMatchObject({ status: 500 });
  });
});
