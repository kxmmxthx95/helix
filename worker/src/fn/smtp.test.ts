// @vitest-environment node
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildMessage, encodeHeader, sendMail, type Connect } from "./smtp";
import { fakeServer } from "./smtp-fake";

const cfg = { host: "smtp.test", port: 465, user: "u@x.test", pass: "app-pass" };
const mail = { from: { name: "Helix (ครูสมชาย)", address: "u@x.test" }, to: ["a@b.co", "c@d.co"], subject: "ขอให้พิมพ์เอกสาร: ใบงาน (2 ชุด)", text: "ไฟล์: ใบงาน\n.\nจำนวน: 2 ชุด\n..two dots" };

describe("smtp", () => {
  it("talks the protocol in order, authenticates, sends to every recipient and keeps a lone '.' line of the text intact", async () => {
    const s = fakeServer();
    const file = { filename: "ใบงาน 1.pdf", contentType: "application/pdf", content: Uint8Array.from({ length: 5000 }, (_, i) => i % 256) };
    await sendMail(cfg, { ...mail, attachments: [file] }, s.connect);
    expect(s.log).toEqual(["EHLO helix.worker", "AUTH <redacted>", "MAIL FROM:<u@x.test>", "RCPT TO:<a@b.co>", "RCPT TO:<c@d.co>", "DATA", "<message>", "QUIT"]);
    const msg = s.data;
    if (process.env.SMTP_DUMP) writeFileSync(process.env.SMTP_DUMP, msg);
    expect(msg).toContain("Subject: =?UTF-8?B?");
    expect(msg).toContain("Content-Disposition: attachment; filename=\"_____ 1.pdf\"; filename*=UTF-8''" + encodeURIComponent("ใบงาน 1.pdf"));
    expect(msg.split("\r\n").every((l) => l.length <= 998)).toBe(true);
  });

  it("a wrong password fails at AUTH and the message names the code but not the password", async () => {
    const err = (await sendMail({ ...cfg, pass: "nope" }, mail, fakeServer().connect).then(() => null, (e: unknown) => e)) as Error;
    expect(err.message).toBe("SMTP 535 bad credentials");
    expect(err.message).not.toContain("nope");
  });
  it("a refused recipient or a rejected message is an error", async () => {
    await expect(sendMail(cfg, mail, fakeServer({ RCPT: "550 no such user\r\n" }).connect)).rejects.toThrow("SMTP 550 no such user (after RCPT)");
    await expect(sendMail(cfg, mail, fakeServer({ ".": "552 too large\r\n" }).connect)).rejects.toThrow("SMTP 552 too large");
  });
  it("gives up when the server goes quiet", async () => {
    const quiet: Connect = () => ({ readable: new ReadableStream(), writable: new WritableStream(), close: () => undefined });
    await expect(sendMail(cfg, mail, quiet, 50)).rejects.toThrow("SMTP timeout");
  });
});

describe("message format", () => {
  it("encodes non-ASCII headers in words of at most 45 bytes without splitting a character; ASCII stays as is", () => {
    expect(encodeHeader("plain subject")).toBe("plain subject");
    const h = encodeHeader("ขอให้พิมพ์เอกสาร: ใบงานคณิตศาสตร์ ม.1 จำนวนมาก");
    for (const w of h.split("\r\n ")) {
      const m = /^=\?UTF-8\?B\?(.+)\?=$/.exec(w)!;
      expect(Buffer.from(m[1]!, "base64").length).toBeLessThanOrEqual(45);
      expect(() => new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(Buffer.from(m[1]!, "base64"))).not.toThrow();
    }
    expect(h.split("\r\n ").map((w) => Buffer.from(/\?B\?(.+)\?=/.exec(w)![1]!, "base64").toString()).join("")).toBe("ขอให้พิมพ์เอกสาร: ใบงานคณิตศาสตร์ ม.1 จำนวนมาก");
  });
  it("builds a multipart message with a boundary that closes", () => {
    const m = buildMessage(mail, new Date("2026-11-30T05:00:00Z"), "11111111-2222-3333-4444-555555555555");
    expect(m).toContain("Date: Mon, 30 Nov 2026 05:00:00 +0000");
    expect(m).toContain("Message-ID: <11111111-2222-3333-4444-555555555555@x.test>");
    expect(m.trimEnd().endsWith("--=_helix_11111111222233334444555555555555--")).toBe(true);
  });
});
