/**
 * The part of supabase.auth the app uses (getSession, onAuthStateChange, signInWithPassword, signOut, updateUser, setSession), on the worker's own login
 * (/auth/login, /auth/refresh, /auth/logout, /auth/password; docs/cloudflare-migration.md phase 5). The session lives in localStorage, is refreshed shortly
 * before it expires (one tab at a time: Web Locks, with a re-check of what another tab already stored), and tabs follow each other through `storage` events.
 */
export interface WorkerSession {
  access_token: string;
  refresh_token: string;
  token_type: "bearer";
  expires_in: number;
  expires_at: number; // seconds
  user: { id: string; email: string };
}
export type AuthEvent = "INITIAL_SESSION" | "SIGNED_IN" | "SIGNED_OUT" | "TOKEN_REFRESHED" | "USER_UPDATED";
export type AuthError = Error & { code: string; status: number; name: "AuthApiError" };
type Listener = (event: AuthEvent, session: WorkerSession | null) => void;

export interface WorkerAuthOptions {
  baseUrl: string;
  storage?: Pick<Storage, "getItem" | "setItem" | "removeItem">;
  fetch?: typeof fetch;
  now?: () => number;
  /** refresh this long before expiry (ms) */
  margin?: number;
  /** false in tests: no timers / window listeners */
  background?: boolean;
}

const KEY = "helix-worker-session";
const authError = (message: string, code: string, status: number): AuthError => Object.assign(new Error(message), { code, status, name: "AuthApiError" as const });

export function createWorkerAuth(opts: WorkerAuthOptions) {
  const base = opts.baseUrl.replace(/\/$/, "");
  const f = opts.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const now = opts.now ?? Date.now;
  const margin = opts.margin ?? 120_000;
  const storage = opts.storage ?? (typeof localStorage !== "undefined" ? localStorage : undefined);
  const listeners = new Set<Listener>();
  let session: WorkerSession | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let chain: Promise<unknown> = Promise.resolve(); // serializes refreshes inside this tab when Web Locks do not exist

  const read = (): WorkerSession | null => {
    try { const v = storage?.getItem(KEY); return v ? (JSON.parse(v) as WorkerSession) : null; } catch { return null; }
  };
  session = read();
  const emit = (e: AuthEvent, s: WorkerSession | null) => listeners.forEach((l) => { try { l(e, s); } catch (err) { console.error(err); } });
  const persist = (s: WorkerSession | null) => {
    session = s;
    try { if (s) storage?.setItem(KEY, JSON.stringify(s)); else storage?.removeItem(KEY); } catch { /* private mode: memory only */ }
    schedule();
  };
  const needsRefresh = (s: WorkerSession) => s.expires_at * 1000 - now() < margin;

  function schedule() {
    clearTimeout(timer);
    if (opts.background === false || !session) return;
    const wait = Math.max(5_000, session.expires_at * 1000 - now() - margin);
    timer = setTimeout(() => { void refresh().catch(() => undefined); }, Math.min(wait, 2 ** 31 - 1));
  }

  async function post(path: string, body: unknown, token?: string): Promise<{ ok: boolean; status: number; json: any }> {
    const res = await f(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    return { ok: res.ok, status: res.status, json: await res.json().catch(() => null) };
  }
  const failure = (r: { status: number; json: any }) => authError(r.json?.error?.message ?? r.json?.error ?? "Request failed", r.json?.error?.code ?? "unexpected_failure", r.status);
  const toSession = (j: any): WorkerSession => ({ access_token: j.access_token, refresh_token: j.refresh_token, token_type: "bearer", expires_in: j.expires_in, expires_at: j.expires_at, user: { id: j.user.id, email: j.user.email } });

  /** Refresh once even when several callers (and tabs) ask at the same time. */
  function refresh(): Promise<WorkerSession | null> {
    const job = async (): Promise<WorkerSession | null> => {
      const stored = read() ?? session; // another tab may have refreshed while we waited for the lock
      if (!stored) return null;
      if (!needsRefresh(stored)) { if (stored.access_token !== session?.access_token) persist(stored); return stored; }
      let r;
      try { r = await post("/auth/refresh", { refresh_token: stored.refresh_token }); } catch { return session; } // offline: keep what we have, try again later
      if (!r.ok) {
        if (r.json?.error?.code === "invalid_grant" || r.json?.error?.code === "user_banned") { persist(null); emit("SIGNED_OUT", null); return null; }
        return session; // server trouble: not a reason to sign anyone out
      }
      persist(toSession(r.json));
      emit("TOKEN_REFRESHED", session);
      return session;
    };
    const locks = typeof navigator !== "undefined" ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
    if (locks && opts.background !== false) return locks.request(KEY + "-refresh", job) as unknown as Promise<WorkerSession | null>;
    const run = chain.then(job, job);
    chain = run.catch(() => undefined);
    return run;
  }

  if (opts.background !== false && typeof window !== "undefined") {
    window.addEventListener("storage", (e) => {
      if (e.key !== KEY) return;
      const before = session, after = read();
      session = after;
      schedule();
      emit(!after ? "SIGNED_OUT" : !before ? "SIGNED_IN" : "TOKEN_REFRESHED", after);
    });
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && session && needsRefresh(session)) void refresh().catch(() => undefined); });
  }
  schedule();

  return {
    async getSession() {
      if (session && needsRefresh(session)) await refresh();
      return { data: { session }, error: null };
    },
    onAuthStateChange(cb: Listener) {
      listeners.add(cb);
      queueMicrotask(() => { if (listeners.has(cb)) cb("INITIAL_SESSION", session); });
      return { data: { subscription: { id: String(listeners.size), unsubscribe: () => { listeners.delete(cb); } } } };
    },
    async signInWithPassword({ email, password }: { email: string; password: string }) {
      let r;
      try { r = await post("/auth/login", { email, password }); } catch (e) { return { data: { user: null, session: null }, error: authError(e instanceof Error ? e.message : "network error", "unexpected_failure", 0) }; }
      if (!r.ok) return { data: { user: null, session: null }, error: failure(r) };
      persist(toSession(r.json));
      emit("SIGNED_IN", session);
      return { data: { user: session!.user, session }, error: null };
    },
    /** scope "others" keeps this session and ends the rest; "local" / "global" end this one (global: all of them). */
    async signOut(o?: { scope?: "local" | "others" | "global" }) {
      const scope = o?.scope ?? "global";
      const s = session;
      let error: AuthError | null = null;
      if (s) {
        try { const r = await post("/auth/logout", { scope: scope === "global" ? "global" : scope }, s.access_token); if (!r.ok && r.status !== 401) error = failure(r); } catch (e) { error = authError(e instanceof Error ? e.message : "network error", "unexpected_failure", 0); }
      }
      if (scope !== "others") { persist(null); emit("SIGNED_OUT", null); }
      return { error };
    },
    async updateUser({ password }: { password: string }) {
      const s = (await this.getSession()).data.session;
      if (!s) return { data: { user: null }, error: authError("Auth session missing!", "session_not_found", 401) };
      let r;
      try { r = await post("/auth/password", { password }, s.access_token); } catch (e) { return { data: { user: null }, error: authError(e instanceof Error ? e.message : "network error", "unexpected_failure", 0) }; }
      if (!r.ok) return { data: { user: null }, error: failure(r) };
      emit("USER_UPDATED", session);
      return { data: { user: s.user }, error: null };
    },
    /** For a login made elsewhere (the POS PIN): tokens in, session out (expiry and user are read from the token). */
    async setSession({ access_token, refresh_token }: { access_token: string; refresh_token: string }) {
      let c: { sub: string; email?: string; exp: number };
      try { c = JSON.parse(atob(access_token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))); } catch { return { data: { user: null, session: null }, error: authError("Invalid token", "bad_jwt", 400) }; }
      persist({ access_token, refresh_token, token_type: "bearer", expires_in: Math.max(0, c.exp - Math.floor(now() / 1000)), expires_at: c.exp, user: { id: c.sub, email: c.email ?? "" } });
      emit("SIGNED_IN", session);
      return { data: { user: session!.user, session }, error: null };
    },
  };
}
export type WorkerAuth = ReturnType<typeof createWorkerAuth>;
