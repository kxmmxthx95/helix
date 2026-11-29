// Test helper: a scripted SMTP server on in-memory streams.
import type { Connect } from "./smtp";

/** A scripted SMTP server on in-memory streams. `override` lets a test make one command fail. */
export function fakeServer(override: Record<string, string> = {}) {
  const c2s = new TransformStream<Uint8Array, Uint8Array>(), s2c = new TransformStream<Uint8Array, Uint8Array>();
  const w = s2c.writable.getWriter(), enc = new TextEncoder(), dec = new TextDecoder();
  const log: string[] = [];
  let data = "", inData = false;
  const say = (s: string) => w.write(enc.encode(s));
  void say("220 smtp.test ESMTP\r\n");
  void (async () => {
    const r = c2s.readable.getReader();
    let buf = "";
    for (;;) {
      const { done, value } = await r.read();
      if (done) return;
      buf += dec.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\r\n")) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 2);
        if (inData) {
          if (line === ".") { inData = false; log.push("<message>"); await say(override["."] ?? "250 queued\r\n"); } else data += line.replace(/^\.\./, ".") + "\r\n";
          continue;
        }
        log.push(line.startsWith("AUTH") ? "AUTH <redacted>" : line);
        const verb = line.split(/[ :]/)[0]!;
        if (override[verb]) await say(override[verb]!);
        else if (verb === "EHLO") await say("250-smtp.test\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n");
        else if (verb === "AUTH") await say(Buffer.from(line.split(" ")[2]!, "base64").toString() === "\0u@x.test\0app-pass" ? "235 ok\r\n" : "535 bad credentials\r\n");
        else if (verb === "DATA") { inData = true; await say("354 go\r\n"); }
        else if (verb === "QUIT") await say("221 bye\r\n");
        else await say("250 ok\r\n");
      }
    }
  })();
  const connect: Connect = () => ({ readable: s2c.readable, writable: c2s.writable, close: () => undefined });
  return { connect, log, get data() { return data; } };
}
