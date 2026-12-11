import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/database.types";
import { createDb } from "@/lib/db";
import { createWorkerAuth } from "@/lib/workerAuth";
import api from "@/lib/workerApi.json";

const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!url || !anonKey) {
  throw new Error(
    "Missing VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY. Copy .env.example to .env.local.",
  );
}

const real = createClient<Database>(url, anonKey, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
});

/**
 * Cloudflare migration (docs/cloudflare-migration.md): with VITE_DB_BACKEND=worker, `from()` and `rpc()` go to the API worker for every table /
 * function it serves (src/lib/workerApi.json, kept in sync by a worker test); anything else, and auth / storage / functions / realtime, stay on Supabase.
 * Call sites do not change. The worker's database is a snapshot until cutover, so this is for testing, not for production traffic.
 */
function viaWorker(client: SupabaseClient<Database>, authApi: Pick<SupabaseClient<Database>["auth"], "getSession"> = client.auth): SupabaseClient<Database> {
  const db = createDb({ baseUrl: import.meta.env.VITE_API_URL as string | undefined, getToken: async () => (await authApi.getSession()).data.session?.access_token });
  const read = new Set(api.read), write = new Set(api.write), rpc = new Set(api.rpc), fn = new Set(api.fn);
  const base = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "");
  return new Proxy(client, {
    get(target, key) {
      if (key === "from") {
        return (table: string) => {
          const w = db.from(table as never), s = target.from(table as never);
          return {
            select: (...a: unknown[]) => (read.has(table) ? (w.select as (...x: unknown[]) => unknown)(...a) : (s.select as (...x: unknown[]) => unknown)(...a)),
            insert: (...a: unknown[]) => ((write.has(table) ? w : s).insert as (...x: unknown[]) => unknown)(...a),
            update: (...a: unknown[]) => ((write.has(table) ? w : s).update as (...x: unknown[]) => unknown)(...a),
            upsert: (...a: unknown[]) => ((write.has(table) ? w : s).upsert as (...x: unknown[]) => unknown)(...a),
            delete: (...a: unknown[]) => ((write.has(table) ? w : s).delete as (...x: unknown[]) => unknown)(...a),
          };
        };
      }
      if (key === "auth") return authApi === client.auth ? target.auth : authApi; // VITE_AUTH_BACKEND=worker: the worker's own login (src/lib/workerAuth.ts)
      // not supabase-js: several selects in one request (see db.batch); anything not served by the worker is awaited one by one
      if (key === "batch") return (qs: { request?: unknown }[]) => (qs.every((q) => typeof q.request === "function") ? db.batch(qs as never) : Promise.all(qs));
      if (key === "rpc") return (name: string, ...a: unknown[]) => (rpc.has(name) ? db.rpc(name, a[0] as Record<string, unknown>) : (target.rpc as (...x: unknown[]) => unknown)(name, ...a));
      if (key === "functions") {
        const real = target.functions;
        return {
          ...real,
          invoke: async (name: string, opts?: { body?: unknown }) => {
            if (!fn.has(name) || !base) return real.invoke(name, opts as never);
            const token = (await authApi.getSession()).data.session?.access_token;
            const res = await fetch(`${base}/fn/${name}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(opts?.body ?? {}) });
            // same shape as supabase-js: a non-2xx answer is an error whose `context` is the Response (callers read `context.json().error`)
            if (!res.ok) return { data: null, error: Object.assign(new Error("Edge Function returned a non-2xx status code"), { context: res }) };
            return { data: await res.json(), error: null };
          },
        };
      }
      const v = Reflect.get(target, key, target);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
}

const workerData = import.meta.env.VITE_DB_BACKEND === "worker";
const workerLogin = import.meta.env.VITE_AUTH_BACKEND === "worker";
if (workerLogin && !workerData) throw new Error("VITE_AUTH_BACKEND=worker needs VITE_DB_BACKEND=worker: Supabase would not accept the worker's tokens.");
const apiUrl = import.meta.env.VITE_API_URL as string | undefined;
if (workerLogin && !apiUrl) throw new Error("VITE_AUTH_BACKEND=worker needs VITE_API_URL.");

export const supabase = workerData ? viaWorker(real, workerLogin ? (createWorkerAuth({ baseUrl: apiUrl! }) as never) : real.auth) : real;

/** Several selects in one request when the data comes from the worker, otherwise just awaited together. Pass un-awaited `supabase.from(t).select(...)` builders. */
export const selectBatch = (qs: PromiseLike<unknown>[]): Promise<{ data: unknown; error: { message: string } | null }[]> =>
  workerData ? (supabase as unknown as { batch: typeof selectBatch }).batch(qs) : (Promise.all(qs) as never);
