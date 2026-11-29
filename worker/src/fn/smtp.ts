/**
 * A small SMTP client for Workers: implicit TLS (port 465) through `cloudflare:sockets`, AUTH PLAIN, one message with a text part and optional attachments.
 * Replaces nodemailer (Node-only). `connect` is injectable so tests can talk to a scripted server.
 */
export interface Sock { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array>; close(): Promise<void> | void }
export type Connect = (host: string, port: number) => Sock | Promise<Sock>;
export interface Mail {
  from: { name?: string; address: string };
  to: string[];
  subject: string;
  text: string;
  attachments?: { filename: string; contentType: string; content: Uint8Array }[];
}
export interface SmtpConfig { host: string; port: number; user: string; pass: string }

export const defaultConnect: Connect = async (hostname, port) => {
  const { connect } = await import("cloudflare:sockets");
  return connect({ hostname, port }, { secureTransport: "on", allowHalfOpen: false }) as unknown as Sock;
};

const enc = new TextEncoder();
const b64 = (b: Uint8Array) => { let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
const wrap76 = (s: string) => s.replace(/.{1,76}/g, "$&\r\n").trimEnd();

/** RFC 2047 encoded-words for a header value that is not plain ASCII (each word at most 45 bytes of UTF-8, never splitting a character). */
export function encodeHeader(v: string): string {
  if (/^[\x20-\x7e]*$/.test(v)) return v;
  const words: string[] = [];
  let cur = "";
  for (const ch of v) {
    if (enc.encode(cur + ch).length > 45) { words.push(cur); cur = ""; }
    cur += ch;
  }
  if (cur) words.push(cur);
  return words.map((w) => `=?UTF-8?B?${b64(enc.encode(w))}?=`).join("\r\n ");
}
const quote = (s: string) => s.replace(/["\\\r\n]/g, "_");
const ascii = (s: string) => s.replace(/[^\x20-\x7e]/g, "_");

export function buildMessage(m: Mail, now = new Date(), id = crypto.randomUUID()): string {
  const boundary = `=_helix_${id.replace(/-/g, "")}`;
  const from = m.from.name ? `${encodeHeader(m.from.name).replace(/"/g, "")} <${m.from.address}>` : m.from.address;
  const h = [
    `From: ${from}`, `To: ${m.to.join(", ")}`, `Subject: ${encodeHeader(m.subject)}`, `Date: ${now.toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${id}@${m.from.address.split("@")[1] ?? "helix"}>`, "MIME-Version: 1.0", `Content-Type: multipart/mixed; boundary="${boundary}"`,
  ];
  const parts = [`--${boundary}\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${wrap76(b64(enc.encode(m.text)))}`];
  for (const a of m.attachments ?? [])
    parts.push(`--${boundary}\r\nContent-Type: ${a.contentType}; name="${quote(ascii(a.filename))}"\r\nContent-Transfer-Encoding: base64\r\n` +
      `Content-Disposition: attachment; filename="${quote(ascii(a.filename))}"; filename*=UTF-8''${encodeURIComponent(a.filename)}\r\n\r\n${wrap76(b64(a.content))}`);
  return `${h.join("\r\n")}\r\n\r\n${parts.join("\r\n")}\r\n--${boundary}--\r\n`;
}

class Conn {
  private reader: ReadableStreamDefaultReader<Uint8Array>;
  private writer: WritableStreamDefaultWriter<Uint8Array>;
  private buf = "";
  private dec = new TextDecoder();
  constructor(private sock: Sock, private timeoutMs: number) { this.reader = sock.readable.getReader(); this.writer = sock.writable.getWriter(); }

  private async chunk(): Promise<string> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const r = await Promise.race([this.reader.read(), new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error("SMTP timeout")), this.timeoutMs); })]).finally(() => clearTimeout(timer));
    if (r.done) throw new Error("SMTP connection closed");
    return this.dec.decode(r.value, { stream: true });
  }
  /** One (possibly multi-line) reply: `250-…` lines then `250 …`. */
  async reply(): Promise<{ code: number; text: string }> {
    const lines: string[] = [];
    for (;;) {
      let nl: number;
      while ((nl = this.buf.indexOf("\r\n")) < 0) this.buf += await this.chunk();
      const line = this.buf.slice(0, nl);
      this.buf = this.buf.slice(nl + 2);
      lines.push(line);
      if (/^\d{3} /.test(line) || /^\d{3}$/.test(line)) return { code: Number(line.slice(0, 3)), text: lines.map((l) => l.slice(4)).join("\n") };
    }
  }
  write(s: string | Uint8Array) { return this.writer.write(typeof s === "string" ? enc.encode(s) : s); }
  async cmd(line: string, ok: number[], redact = false): Promise<string> {
    await this.write(line + "\r\n");
    const r = await this.reply();
    if (!ok.includes(r.code)) throw new Error(`SMTP ${r.code} ${r.text}${redact ? "" : ` (after ${line.split(" ")[0]})`}`);
    return r.text;
  }
  async close() { try { await this.writer.close(); } catch { /* already closed */ } try { await this.sock.close(); } catch { /* ditto */ } }
}

export async function sendMail(cfg: SmtpConfig, mail: Mail, connect: Connect = defaultConnect, timeoutMs = 30_000): Promise<void> {
  const c = new Conn(await connect(cfg.host, cfg.port), timeoutMs);
  try {
    const hello = await c.reply();
    if (hello.code !== 220) throw new Error(`SMTP ${hello.code} ${hello.text}`);
    await c.cmd("EHLO helix.worker", [250]);
    await c.cmd(`AUTH PLAIN ${b64(enc.encode(`\0${cfg.user}\0${cfg.pass}`))}`, [235], true);
    await c.cmd(`MAIL FROM:<${mail.from.address}>`, [250]);
    for (const to of mail.to) await c.cmd(`RCPT TO:<${to}>`, [250, 251]);
    await c.cmd("DATA", [354]);
    await c.write(buildMessage(mail).replace(/^\./gm, ".."));
    await c.cmd(".", [250]); // the message already ends with CRLF, so this line is CRLF . CRLF
    await c.cmd("QUIT", [221]).catch(() => undefined);
  } finally {
    await c.close();
  }
}
