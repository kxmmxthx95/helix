/**
 * Where the bytes of a bucket live: R2 (`FILES`) or Supabase Storage (reached with the service-role key; the worker has already decided who may do what).
 * `SUPABASE_BUCKETS` (comma list, or `*`) names the buckets that stay on Supabase; every other bucket is R2.
 */
export interface StoredObject { size: number | null; type: string; etag: string | null }
export interface ObjectStore {
  head(key: Key): Promise<StoredObject | null>;
  /** null = not found */
  get(key: Key): Promise<{ body: ReadableStream<Uint8Array> | null; meta: StoredObject } | null>;
  put(key: Key, body: ReadableStream<Uint8Array> | null, o: { type: string; upsert: boolean; size: number }): Promise<"ok" | "exists">;
  delete(bucket: string, paths: string[]): Promise<void>;
}
export interface Key { bucket: string; path: string }

export interface StoreEnv { FILES: R2Bucket; SUPABASE_URL: string; SUPABASE_SERVICE_ROLE_KEY?: string; SUPABASE_BUCKETS?: string }
const rk = (k: Key) => `${k.bucket}/${k.path}`;

const r2Meta = (o: R2Object): StoredObject => { const h = new Headers(); o.writeHttpMetadata(h); return { size: o.size, type: h.get("content-type") ?? "", etag: o.httpEtag }; };

export function r2Store(files: R2Bucket): ObjectStore {
  return {
    async head(k) { const o = await files.head(rk(k)); return o ? r2Meta(o) : null; },
    async get(k) {
      const o = await files.get(rk(k));
      return o ? { body: o.body, meta: r2Meta(o) } : null;
    },
    async put(k, body, o) {
      if (!o.upsert && (await files.head(rk(k)))) return "exists";
      await files.put(rk(k), body, { httpMetadata: { contentType: o.type } });
      return "ok";
    },
    async delete(bucket, paths) { await files.delete(paths.map((p) => rk({ bucket, path: p }))); },
  };
}

export function supabaseStore(env: StoreEnv, f: typeof fetch = fetch): ObjectStore {
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("SUPABASE_SERVICE_ROLE_KEY not set");
  const auth = { authorization: `Bearer ${key}`, apikey: key };
  const url = (k: Key) => `${env.SUPABASE_URL}/storage/v1/object/${k.bucket}/${k.path.split("/").map(encodeURIComponent).join("/")}`;
  const meta = (h: Headers): StoredObject => ({ size: h.get("content-length") ? Number(h.get("content-length")) : null, type: h.get("content-type") ?? "", etag: h.get("etag") });
  return {
    async head(k) { const r = await f(url(k), { method: "HEAD", headers: auth }); return r.ok ? meta(r.headers) : null; },
    async get(k) {
      const r = await f(url(k), { headers: auth });
      if (!r.ok) { await r.body?.cancel(); return null; }
      return { body: r.body, meta: meta(r.headers) };
    },
    async put(k, body, o) {
      const r = await f(url(k), { method: "POST", headers: { ...auth, "content-type": o.type, "content-length": String(o.size), "x-upsert": o.upsert ? "true" : "false" }, body, duplex: "half" } as RequestInit);
      if (r.ok) return "ok";
      const text = await r.text();
      if (r.status === 409 || /already exists|Duplicate/i.test(text)) return "exists";
      throw new Error(`storage ${r.status}: ${text.slice(0, 200)}`);
    },
    async delete(bucket, paths) {
      const r = await f(`${env.SUPABASE_URL}/storage/v1/object/${bucket}`, { method: "DELETE", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ prefixes: paths }) });
      if (!r.ok) throw new Error(`storage ${r.status}: ${(await r.text()).slice(0, 200)}`);
    },
  };
}

export function storeFor(env: StoreEnv, bucket: string, f?: typeof fetch): ObjectStore {
  const list = (env.SUPABASE_BUCKETS ?? "").split(",").map((s) => s.trim());
  return list.includes("*") || list.includes(bucket) ? supabaseStore(env, f) : r2Store(env.FILES);
}
