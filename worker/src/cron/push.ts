/** Web Push (RFC 8030 + VAPID RFC 8292 + aes128gcm payload encryption RFC 8291) on WebCrypto: the npm `web-push` package needs Node's http/crypto. */
const enc = new TextEncoder();
export const b64u = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const cat = (...a: Uint8Array[]) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };

export interface PushSub { endpoint: string; p256dh: string; auth: string }
export interface Vapid { publicKey: string; privateKey: string; subject: string }

async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number) {
  const k = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, k, bytes * 8));
}

/** The aes128gcm body for one push message (a single record, so the payload must fit in 4096 - 86 bytes). `salt` / `ephemeral` are injectable for tests. */
export async function encryptPayload(sub: PushSub, payload: string, opts: { salt?: Uint8Array; ephemeral?: CryptoKeyPair } = {}): Promise<Uint8Array> {
  const plain = enc.encode(payload);
  if (plain.length > 4096 - 86) throw new Error("push payload too large");
  const ua = unb64u(sub.p256dh), auth = unb64u(sub.auth);
  const salt = opts.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const eph = opts.ephemeral ?? ((await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"])) as CryptoKeyPair);
  const asPub = new Uint8Array((await crypto.subtle.exportKey("raw", eph.publicKey)) as ArrayBuffer);
  const uaKey = await crypto.subtle.importKey("raw", ua, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey } as never, eph.privateKey, 256));
  const ikm = await hkdf(auth, shared, cat(enc.encode("WebPush: info\0"), ua, asPub), 32);
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, cat(plain, new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 16, 0]), new Uint8Array([asPub.length]), asPub, body);
}

/** `Authorization: vapid t=<jwt>, k=<public key>` for the push service that owns `endpoint`. */
export async function vapidHeader(endpoint: string, v: Vapid, nowSec = Math.floor(Date.now() / 1000)): Promise<string> {
  const pub = unb64u(v.publicKey);
  const jwk = { kty: "EC", crv: "P-256", d: v.privateKey, x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)) };
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const head = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: nowSec + 12 * 3600, sub: v.subject })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, enc.encode(`${head}.${claims}`)));
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${v.publicKey}`;
}

/** Sends one message. `gone` = the subscription no longer exists (404/410) and should be deleted. */
export async function sendWebPush(sub: PushSub, payload: string, v: Vapid, f: typeof fetch = fetch): Promise<{ ok: boolean; gone: boolean; status: number; text: string }> {
  const res = await f(sub.endpoint, {
    method: "POST",
    headers: { authorization: await vapidHeader(sub.endpoint, v), "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: "86400" },
    body: await encryptPayload(sub, payload),
  });
  return { ok: res.ok, gone: res.status === 404 || res.status === 410, status: res.status, text: res.ok ? "" : await res.text() };
}
