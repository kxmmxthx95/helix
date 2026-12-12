import { supabase } from "@/lib/supabase";

/**
 * Buckets served by the Cloudflare files-worker (VITE_R2_BUCKETS="avatars,banners,…").
 * Anything not listed — notably `subject-covers` — stays on Supabase Storage, so each bucket can be flipped
 * (and rolled back) on its own. Same four calls the app already makes, same result shapes.
 */
const base = (import.meta.env.VITE_STORAGE_URL as string | undefined)?.replace(/\/$/, "");
const list = (v: string | undefined) => new Set((v ?? "").split(",").map((s) => s.trim()).filter(Boolean));
const r2Buckets = list(import.meta.env.VITE_R2_BUCKETS as string | undefined);
/**
 * Buckets whose bytes stay in Supabase Storage but whose uploads, deletes and signed links go through the worker (VITE_GATEWAY_BUCKETS="*" or a list): the worker decides
 * who may (from D1), so Supabase Auth is no longer involved. Public files are still read straight from Supabase.
 */
const gatewayBuckets = list(import.meta.env.VITE_GATEWAY_BUCKETS as string | undefined);
const viaWorker = (bucket: string) => !!base && (r2Buckets.has(bucket) || gatewayBuckets.has("*") || gatewayBuckets.has(bucket));
const supabasePublicUrl = (bucket: string, path: string) => `${import.meta.env.VITE_SUPABASE_URL}/storage/v1/object/public/${bucket}/${path.split("/").map(encodeURIComponent).join("/")}`;

type Err = { message: string };
/** Discriminated like supabase-js, so `if (error) throw error` narrows `data`. */
type Result<T> = { data: T; error: null } | { data: null; error: Err };
export interface BucketApi {
  upload(path: string, body: Blob | File, opts?: { upsert?: boolean; contentType?: string; cacheControl?: string }): Promise<Result<{ path: string }>>;
  remove(paths: string[]): Promise<Result<unknown>>;
  getPublicUrl(path: string): { data: { publicUrl: string } };
  createSignedUrl(path: string, expiresIn: number, opts?: { download?: string | boolean }): Promise<Result<{ signedUrl: string }>>;
}

const objectUrl = (bucket: string, path: string) => `${base}/o/${bucket}/${path.split("/").map(encodeURIComponent).join("/")}`;

async function authHeader(): Promise<Record<string, string>> {
  const { data } = await supabase.auth.getSession();
  return data.session ? { authorization: `Bearer ${data.session.access_token}` } : {};
}

async function call<T>(res: Response): Promise<Result<T>> {
  if (res.ok) return { data: (await res.json()) as T, error: null };
  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  return { data: null, error: { message: body?.error ?? `storage error ${res.status}` } };
}

function r2Bucket(bucket: string, publicDirect: boolean): BucketApi {
  return {
    async upload(path, body, opts) {
      const res = await fetch(objectUrl(bucket, path), {
        method: "PUT",
        headers: { ...(await authHeader()), "content-type": opts?.contentType ?? (body as File).type ?? "application/octet-stream", ...(opts?.upsert ? { "x-upsert": "true" } : {}) },
        body,
      });
      return call<{ path: string }>(res);
    },
    async remove(paths) {
      const res = await fetch(`${base}/remove`, { method: "POST", headers: { ...(await authHeader()), "content-type": "application/json" }, body: JSON.stringify({ bucket, paths }) });
      return call<{ deleted: string[] }>(res);
    },
    getPublicUrl: (path) => ({ data: { publicUrl: publicDirect ? supabasePublicUrl(bucket, path) : objectUrl(bucket, path) } }),
    async createSignedUrl(path, expiresIn, opts) {
      const download = typeof opts?.download === "string" ? opts.download : undefined;
      const res = await fetch(`${base}/sign`, { method: "POST", headers: { ...(await authHeader()), "content-type": "application/json" }, body: JSON.stringify({ bucket, path, expiresIn, download }) });
      return call<{ signedUrl: string }>(res);
    },
  };
}

export const storage = {
  from: (bucket: string): BucketApi => (viaWorker(bucket) ? r2Bucket(bucket, !r2Buckets.has(bucket)) : supabase.storage.from(bucket)),
  /** Upload with a progress callback (supabase-js has none, so XHR to the same endpoint it would call: the worker's when the bucket goes through it). */
  async uploadWithProgress(bucket: string, path: string, file: File, onProgress?: (pct: number) => void): Promise<void> {
    const { data } = await supabase.auth.getSession();
    const token = data.session?.access_token;
    if (!token) throw new Error("หมดเวลาเข้าสู่ระบบ");
    await new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error("อัพโหลดไม่สำเร็จ")));
      xhr.onerror = () => reject(new Error("อัพโหลดไม่สำเร็จ"));
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(Math.round((e.loaded / e.total) * 100));
      if (viaWorker(bucket)) {
        xhr.open("PUT", objectUrl(bucket, path));
        xhr.setRequestHeader("Authorization", `Bearer ${token}`);
        xhr.setRequestHeader("Content-Type", file.type || "application/octet-stream");
        xhr.send(file);
      } else {
        const form = new FormData();
        form.append("cacheControl", "3600");
        form.append("", file);
        xhr.open("POST", `${import.meta.env.VITE_SUPABASE_URL}/storage/v1/object/${bucket}/${path}`);
        xhr.setRequestHeader("Authorization", `Bearer ${token}`);
        xhr.setRequestHeader("apikey", import.meta.env.VITE_SUPABASE_ANON_KEY);
        xhr.send(form);
      }
    });
  },
};
