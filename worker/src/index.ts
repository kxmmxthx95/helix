import { authenticate } from "./api/identity";
import { ApiFailure } from "./api/manifest";
import { errorBody, handleSelect, handleSelectBatch } from "./api/query";
import { handleWrite } from "./api/write";
import { changePassword, login, logout, refresh } from "./auth/routes";
import { runScheduled } from "./cron";
import { handleFn } from "./fn";
import { lineWebhook } from "./fn/line-webhook";
import { AmathRoom } from "./amath/room";
import { UnoRoom } from "./uno/room";
import { HosRoom } from "./hos/room";
import { MakrukRoom } from "./makruk/room";
import { handleRpc } from "./rpc";
import { storageAllowed } from "./storage/authz";
import { storeFor } from "./storage/store";
import { BUCKETS, DEFAULT_MAX_BYTES, sign, validPath, verify } from "./lib";

export { AmathRoom, UnoRoom, HosRoom, MakrukRoom };

export interface Env {
  FILES: R2Bucket;
  /** One Durable Object per A-Math room (wrangler.jsonc `durable_objects`). */
  AMATH?: DurableObjectNamespace;
  /** One Durable Object per UNO room. */
  UNO?: DurableObjectNamespace;
  /** One Durable Object per Thai-checkers room. */
  HOS?: DurableObjectNamespace;
  /** One Durable Object per Thai-chess (makruk) room. */
  MAKRUK?: DurableObjectNamespace;
  /** D1 shadow/primary database. Absent until it is created and bound in wrangler.jsonc. */
  DB?: D1Database;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  SIGNING_SECRET: string;
  /** HMAC key for access tokens issued by /auth/login (wrangler secret put AUTH_JWT_SECRET). */
  AUTH_JWT_SECRET?: string;
  /** Rate Limiting bindings for /auth/login (wrangler.jsonc `ratelimits`). */
  LOGIN_LIMIT?: { limit(o: { key: string }): Promise<{ success: boolean }> };
  LOGIN_IP_LIMIT?: { limit(o: { key: string }): Promise<{ success: boolean }> };
  /** LINE Messaging API channel token and Web Push (VAPID) keys, for the notification drain (wrangler secret put …). */
  LINE_CHANNEL_ACCESS_TOKEN?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  /** Service-role key of the Supabase project: only for uploading to Storage on behalf of the user-admin functions. */
  SUPABASE_SERVICE_ROLE_KEY?: string;
  /** HMAC secret behind the POS terminals' PIN accounts (wrangler secret put POS_PIN_SECRET). */
  POS_PIN_SECRET?: string;
  /** Google Calendar API key for the holiday sync (wrangler secret put GOOGLE_CALENDAR_API_KEY). */
  GOOGLE_CALENDAR_API_KEY?: string;
  /** Groq API key for the exam question assistant (wrangler secret put GROQ_API_KEY). */
  GROQ_API_KEY?: string;
  /** LINE channel secret: signature of the webhook calls (wrangler secret put LINE_CHANNEL_SECRET). */
  LINE_CHANNEL_SECRET?: string;
  /** `d1`: object permissions are decided by the worker from D1 (default: Supabase r2_authz). */
  STORAGE_AUTHZ?: string;
  /** Buckets whose bytes stay in Supabase Storage (comma list, `*` = all); the rest are in R2. */
  SUPABASE_BUCKETS?: string;
  /** Comma-separated browser origins allowed to call the API. */
  ALLOWED_ORIGINS: string;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const key = (bucket: string, path: string) => `${bucket}/${path}`;

/**
 * May the caller do `op` on this object? STORAGE_AUTHZ=d1: decided here from D1 (src/storage/authz.ts; the caller is whoever `authenticate` says).
 * Otherwise Supabase decides (its r2_authz with the caller's own JWT): the mode while data and login are still on Supabase.
 */
async function can(env: Env, req: Request, bucket: string, path: string, op: "read" | "write" | "delete"): Promise<boolean> {
  if (env.STORAGE_AUTHZ === "d1") {
    if (!env.DB) throw new HttpError(503, "database not configured");
    try {
      return await storageAllowed(env.DB, await authenticate(req, env), bucket, path, op);
    } catch (e) {
      if (e instanceof ApiFailure) throw new HttpError(e.status === 401 ? 401 : e.status, e.message);
      throw e;
    }
  }
  const jwt = bearer(req);
  const res = await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/r2_authz`, {
    method: "POST",
    headers: { apikey: env.SUPABASE_ANON_KEY, authorization: `Bearer ${jwt}`, "content-type": "application/json" },
    body: JSON.stringify({ p_bucket: bucket, p_name: path, p_op: op }),
  });
  if (res.status === 401) throw new HttpError(401, "invalid or expired session");
  return res.ok && (await res.json()) === true;
}

function bearer(req: Request): string {
  const m = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "");
  if (!m) throw new HttpError(401, "missing bearer token");
  return m[1]!;
}

/** `/o/<bucket>/<path…>` → validated parts. */
function parseObject(url: URL) {
  const rest = url.pathname.slice("/o/".length);
  const slash = rest.indexOf("/");
  if (slash < 1) throw new HttpError(404, "not found");
  const bucket = rest.slice(0, slash);
  let path: string;
  try {
    path = rest
      .slice(slash + 1)
      .split("/")
      .map(decodeURIComponent)
      .join("/");
  } catch {
    throw new HttpError(400, "bad path");
  }
  const rule = BUCKETS[bucket];
  if (!rule) throw new HttpError(404, "unknown bucket");
  if (!validPath(path)) throw new HttpError(400, "bad path");
  return { bucket, path, rule };
}

const encodePath = (p: string) => p.split("/").map(encodeURIComponent).join("/");

async function readObject(req: Request, env: Env, url: URL): Promise<Response> {
  const { bucket, path, rule } = parseObject(url);
  const download = url.searchParams.get("download") ?? "";
  if (!rule.public) {
    const ok = await verify(env.SIGNING_SECRET, bucket, path, Number(url.searchParams.get("exp")), download, url.searchParams.get("sig") ?? "");
    if (!ok) throw new HttpError(403, "invalid or expired link");
  }
  const store = storeFor(env, bucket);
  const key = { bucket, path };
  const found = req.method === "HEAD" ? await store.head(key).then((m) => (m ? { body: null, meta: m } : null)) : await store.get(key);
  if (!found) throw new HttpError(404, "object not found");

  const h = new Headers();
  const type = found.meta.type;
  if (type) h.set("content-type", type);
  if (found.meta.size !== null) h.set("content-length", String(found.meta.size));
  if (found.meta.etag) h.set("etag", found.meta.etag);
  // A public object asked for with ?v=<updated_at> (avatars, banners, product photos: re-uploads overwrite the path but change v) can never change under that URL.
  const forever = rule.immutable || (rule.public && url.searchParams.has("v"));
  h.set("cache-control", forever ? "public, max-age=31536000, immutable" : rule.public ? "public, max-age=3600" : "private, no-store");
  h.set("x-content-type-options", "nosniff");
  // Anything a browser could run as a page is served as a download, never inline.
  if (download || /^(text\/html|image\/svg)/.test(type)) {
    h.set("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(download || path.split("/").pop()!)}`);
  }
  if (found.meta.etag && req.headers.get("if-none-match") === found.meta.etag) return new Response(null, { status: 304, headers: h });
  return new Response(found.body, { headers: h });
}

async function upload(req: Request, env: Env, url: URL): Promise<Response> {
  const { bucket, path, rule } = parseObject(url);
  const size = Number(req.headers.get("content-length"));
  if (!Number.isFinite(size) || size <= 0) throw new HttpError(411, "content-length required");
  if (size > (rule.maxBytes ?? DEFAULT_MAX_BYTES)) throw new HttpError(413, "file too large");
  const type = req.headers.get("content-type") ?? "application/octet-stream";
  if (rule.mimes && !rule.mimes.includes(type.split(";")[0]!.trim())) throw new HttpError(415, "file type not allowed");
  if (!(await can(env, req, bucket, path, "write"))) throw new HttpError(403, "not allowed");
  const upsert = rule.upsert === true && req.headers.get("x-upsert") === "true";
  if ((await storeFor(env, bucket).put({ bucket, path }, req.body, { type, upsert, size })) === "exists") throw new HttpError(409, "The resource already exists");
  return Response.json({ path });
}

async function remove(req: Request, env: Env): Promise<Response> {
  const { bucket, paths } = (await req.json()) as { bucket: string; paths: string[] };
  if (!BUCKETS[bucket] || !Array.isArray(paths) || paths.length > 100) throw new HttpError(400, "bad request");
  const deleted: string[] = [];
  for (const p of paths) {
    if (typeof p === "string" && validPath(p) && (await can(env, req, bucket, p, "delete"))) deleted.push(p);
  }
  if (deleted.length) await storeFor(env, bucket).delete(bucket, deleted);
  return Response.json({ deleted });
}

async function signUrl(req: Request, env: Env, url: URL): Promise<Response> {
  const b = (await req.json()) as { bucket: string; path: string; expiresIn: number; download?: string };
  if (!BUCKETS[b.bucket] || !validPath(b.path)) throw new HttpError(400, "bad request");
  if (!(await can(env, req, b.bucket, b.path, "read"))) throw new HttpError(403, "not allowed");
  if (!(await storeFor(env, b.bucket).head({ bucket: b.bucket, path: b.path }))) throw new HttpError(404, "Object not found");
  const exp = Math.floor(Date.now() / 1000) + Math.min(Math.max(Math.floor(b.expiresIn) || 60, 1), 7 * 86400);
  const download = b.download ?? "";
  const sig = await sign(env.SIGNING_SECRET, b.bucket, b.path, exp, download);
  const qs = `exp=${exp}&sig=${sig}${download ? `&download=${encodeURIComponent(download)}` : ""}`;
  return Response.json({ signedUrl: `${url.origin}/o/${b.bucket}/${encodePath(b.path)}?${qs}` });
}

/**
 * GET /amath|/uno|/hos|/makruk?code=ABCDE[&create=1] as a WebSocket. Browsers cannot set Authorization on a WebSocket, so the access token rides in
 * Sec-WebSocket-Protocol ("amath, <token>") instead of the URL (URLs end up in logs). The DO only ever sees the verified uid and name.
 */
async function gameSocket(proto: "amath" | "uno" | "hos" | "makruk", ns: DurableObjectNamespace | undefined, req: Request, env: Env, url: URL): Promise<Response> {
  if (!ns || !env.DB) throw new HttpError(503, "game not configured");
  if (req.headers.get("upgrade") !== "websocket") throw new HttpError(426, "websocket required");
  const origin = req.headers.get("origin");
  if (origin && !env.ALLOWED_ORIGINS.split(",").includes(origin)) throw new HttpError(403, "origin not allowed");
  const token = (req.headers.get("sec-websocket-protocol") ?? "").split(",").map((x) => x.trim()).find((x) => x && x !== proto);
  const code = url.searchParams.get("code") ?? "";
  if (!token || !/^[A-Z0-9]{5}$/.test(code)) throw new HttpError(400, "bad request");
  const { uid } = await authenticate(new Request(req.url, { headers: { authorization: `Bearer ${token}` } }), env);
  const p = await env.DB.prepare("SELECT first_name, last_name, avatar_path, updated_at FROM profiles WHERE id = ? AND is_active = 1").bind(uid).first<{ first_name: string; last_name: string; avatar_path: string | null; updated_at: string }>();
  if (!p) throw new HttpError(403, "not allowed");
  const headers = new Headers(req.headers);
  headers.set("x-uid", uid);
  headers.set("x-name", `${p.first_name} ${p.last_name.slice(0, 1)}`.trim().slice(0, 40));
  // "<avatar_path>?v=<updated_at>": the client rebuilds the public URL (same cache-bust as avatarUrl); header must be a clean ASCII value
  if (p.avatar_path && /^[\w-]+$/.test(p.avatar_path)) headers.set("x-avatar", `${p.avatar_path}?v=${encodeURIComponent(p.updated_at)}`.slice(0, 120));
  else headers.delete("x-avatar"); // never trust a client-sent header
  headers.set("x-create", url.searchParams.get("create") === "1" ? "1" : "0");
  return ns.get(ns.idFromName(code)).fetch(new Request(req.url, { headers }));
}

export default {
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    await runScheduled(controller.cron, env);
  },
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const origin = req.headers.get("origin");
    const cors = new Headers({ vary: "origin" });
    if (origin && env.ALLOWED_ORIGINS.split(",").includes(origin)) {
      cors.set("access-control-allow-origin", origin);
      cors.set("access-control-allow-methods", "GET,HEAD,PUT,POST,OPTIONS");
      cors.set("access-control-allow-headers", "authorization,content-type,x-upsert,if-none-match");
      cors.set("access-control-max-age", "86400");
      cors.set("access-control-expose-headers", "server-timing, x-now");
    }
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    let res: Response;
    try {
      if (req.method === "GET" && url.pathname === "/amath") return await gameSocket("amath", env.AMATH, req, env, url);
      if (req.method === "GET" && url.pathname === "/uno") return await gameSocket("uno", env.UNO, req, env, url);
      if (req.method === "GET" && url.pathname === "/hos") return await gameSocket("hos", env.HOS, req, env, url);
      if (req.method === "GET" && url.pathname === "/makruk") return await gameSocket("makruk", env.MAKRUK, req, env, url);
      if ((req.method === "GET" || req.method === "HEAD") && url.pathname.startsWith("/o/")) res = await readObject(req, env, url);
      else if (req.method === "PUT" && url.pathname.startsWith("/o/")) res = await upload(req, env, url);
      else if (req.method === "POST" && url.pathname === "/remove") res = await remove(req, env);
      else if (req.method === "POST" && url.pathname === "/sign") res = await signUrl(req, env, url);
      else if (req.method === "POST" && url.pathname === "/auth/login") res = await login(req, env);
      else if (req.method === "POST" && url.pathname === "/auth/refresh") res = await refresh(req, env);
      else if (req.method === "POST" && url.pathname === "/auth/logout") res = await logout(req, env);
      else if (req.method === "POST" && url.pathname === "/auth/password") res = await changePassword(req, env);
      else if (req.method === "POST" && url.pathname === "/w") res = Response.json(await handleWrite(req, env));
      else if (req.method === "POST" && url.pathname === "/line-webhook") res = await lineWebhook(req, env);
      else if (req.method === "POST" && url.pathname.startsWith("/fn/")) res = await handleFn(req, env, url.pathname.slice(4));
      else if (req.method === "POST" && url.pathname.startsWith("/rpc/")) {
        const t0 = Date.now();
        res = Response.json(await handleRpc(req, env, url.pathname.slice(5)));
        res.headers.set("server-timing", `rpc;dur=${Date.now() - t0}`); // the whole function: auth and every D1 call it makes
      }
      else if (req.method === "POST" && (url.pathname === "/q" || url.pathname === "/qb")) {
        const timing: Record<string, number> = {};
        res = Response.json(await (url.pathname === "/q" ? handleSelect : handleSelectBatch)(req, env, timing));
        res.headers.set("server-timing", Object.entries(timing).map(([k, v]) => `${k};dur=${v}`).join(", "));
      }
      else throw new HttpError(404, "not found");
    } catch (e) {
      if (e instanceof ApiFailure) {
        res = Response.json(errorBody(e), { status: e.status });
        cors.set("x-now", String(Date.now()));
        cors.forEach((v, k) => res.headers.set(k, v));
        return res;
      }
      if (!(e instanceof HttpError)) console.error(e);
      res = Response.json({ error: e instanceof HttpError ? e.message : "internal error" }, { status: e instanceof HttpError ? e.status : 500 });
    }
    cors.set("x-now", String(Date.now())); // server time in ms: the app's exam clock follows it (src/lib/serverClock.ts)
    cors.forEach((v, k) => res.headers.set(k, v));
    return res;
  },
};
