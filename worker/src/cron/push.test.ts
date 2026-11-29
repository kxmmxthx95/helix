// @vitest-environment node
import { createECDH, createPublicKey, hkdfSync, createDecipheriv, verify, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { b64u, encryptPayload, sendWebPush, unb64u, vapidHeader } from "./push";

/** The receiving side (browser), written with node:crypto so it shares no code with the sender. */
function decrypt(body: Buffer, ua: ReturnType<typeof createECDH>, auth: Buffer) {
  const salt = body.subarray(0, 16), rs = body.readUInt32BE(16), idlen = body[20]!;
  const asPub = body.subarray(21, 21 + idlen), data = body.subarray(21 + idlen);
  expect(rs).toBe(4096);
  const shared = ua.computeSecret(asPub);
  const ikm = Buffer.from(hkdfSync("sha256", shared, auth, Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPub]), 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: aes128gcm\0", 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, "Content-Encoding: nonce\0", 12));
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(data.subarray(data.length - 16));
  const plain = Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]);
  expect(plain[plain.length - 1]).toBe(2); // last-record delimiter
  return plain.subarray(0, plain.length - 1).toString("utf8");
}

const receiver = () => {
  const ua = createECDH("prime256v1"); ua.generateKeys();
  const auth = randomBytes(16);
  return { ua, auth, sub: { endpoint: "https://push.example/send/abc", p256dh: b64u(ua.getPublicKey()), auth: b64u(auth) } };
};

describe("web push", () => {
  it("encrypts so that the receiver (independent implementation) reads the message back, Thai text included", async () => {
    const r = receiver();
    const msg = JSON.stringify({ title: "Helix", body: "มีงานใหม่: แบบฝึกหัด 1 (กำหนดส่ง 01/12/2026)" });
    const body = await encryptPayload(r.sub, msg);
    expect(decrypt(Buffer.from(body), r.ua, r.auth)).toBe(msg);
    if (process.env.PUSH_VECTOR) writeFileSync(process.env.PUSH_VECTOR, JSON.stringify({ body: Buffer.from(body).toString("base64"), ua: r.ua.getPrivateKey().toString("base64"), uaPub: r.ua.getPublicKey().toString("base64"), auth: r.auth.toString("base64"), msg }));
  });

  it("refuses a payload that does not fit one record", async () => {
    await expect(encryptPayload(receiver().sub, "x".repeat(4100))).rejects.toThrow("too large");
  });

  it("signs the VAPID token with ES256 for the push service's origin; the signature verifies with the public key", async () => {
    const k = createECDH("prime256v1"); k.generateKeys();
    const v = { publicKey: b64u(k.getPublicKey()), privateKey: b64u(k.getPrivateKey()), subject: "mailto:a@b.c" };
    const h = await vapidHeader("https://fcm.googleapis.com/fcm/send/xyz", v, 1_800_000_000);
    const [, jwt, pub] = /^vapid t=(\S+), k=(\S+)$/.exec(h)!;
    expect(pub).toBe(v.publicKey);
    const [head, claims, sig] = jwt!.split(".") as [string, string, string];
    expect(JSON.parse(Buffer.from(unb64u(head)).toString())).toEqual({ typ: "JWT", alg: "ES256" });
    expect(JSON.parse(Buffer.from(unb64u(claims)).toString())).toEqual({ aud: "https://fcm.googleapis.com", exp: 1_800_000_000 + 43200, sub: "mailto:a@b.c" });
    const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: b64u(k.getPublicKey().subarray(1, 33)), y: b64u(k.getPublicKey().subarray(33)) }, format: "jwk" });
    expect(verify("sha256", Buffer.from(`${head}.${claims}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(unb64u(sig)))).toBe(true);
  });

  it("reports a dead subscription (404 / 410) so the caller can delete it", async () => {
    const k = createECDH("prime256v1"); k.generateKeys();
    const v = { publicKey: b64u(k.getPublicKey()), privateKey: b64u(k.getPrivateKey()), subject: "mailto:a@b.c" };
    const f = (async (_u: string, init: RequestInit) => { expect((init.headers as Record<string, string>)["content-encoding"]).toBe("aes128gcm"); return new Response("gone", { status: 410 }); }) as unknown as typeof fetch;
    expect(await sendWebPush(receiver().sub, "hi", v, f)).toMatchObject({ ok: false, gone: true, status: 410 });
    expect(await sendWebPush(receiver().sub, "hi", v, (async () => new Response("", { status: 201 })) as unknown as typeof fetch)).toMatchObject({ ok: true, gone: false });
  });
});
