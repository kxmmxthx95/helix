import { describe, expect, it, vi } from "vitest";
import { createWorkerAuth, type WorkerSession } from "./workerAuth";

const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m }; };
const sess = (n: number, exp: number): WorkerSession => ({ access_token: `a${n}`, refresh_token: `r${n}`, token_type: "bearer", expires_in: 3600, expires_at: exp, user: { id: "u", email: "u@students.helix.internal" } });
const jwt = (c: object) => `h.${btoa(JSON.stringify(c))}.s`;
function setup(over: { fetch?: (path: string, body: any, auth?: string) => { status: number; json: unknown } | Promise<{ status: number; json: unknown }>; t?: { v: number } } = {}) {
  const storage = mem(), t = over.t ?? { v: 1_000_000_000_000 };
  const calls: { path: string; body: any; auth?: string }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    const path = url.replace("https://api.test", ""), body = JSON.parse(init.body as string), auth = (init.headers as Record<string, string>).authorization;
    calls.push({ path, body, auth });
    const r = await (over.fetch ?? (() => ({ status: 500, json: {} })))(path, body, auth);
    return new Response(JSON.stringify(r.json), { status: r.status });
  }) as unknown as typeof globalThis.fetch;
  const auth = createWorkerAuth({ baseUrl: "https://api.test/", storage, fetch, now: () => t.v, background: false });
  return { auth, storage, calls, t };
}
const exp = (t: { v: number }, s: number) => Math.floor(t.v / 1000) + s;

describe("signInWithPassword", () => {
  it("stores the session, announces SIGNED_IN, and asks for exactly the email it was given", async () => {
    const { auth, storage, calls, t } = setup({ fetch: () => ({ status: 200, json: { ...sess(1, exp({ v: 1_000_000_000_000 }, 3600)), user: { id: "u", email: "e@x" }, bootstrap: {} } }) });
    const seen: string[] = [];
    auth.onAuthStateChange((e) => seen.push(e));
    const r = await auth.signInWithPassword({ email: "e@x", password: "p" });
    expect(r.error).toBeNull();
    expect(r.data.session?.access_token).toBe("a1");
    expect(calls).toEqual([{ path: "/auth/login", body: { email: "e@x", password: "p" }, auth: undefined }]);
    expect(JSON.parse(storage.m.get("helix-worker-session")!).refresh_token).toBe("r1");
    await Promise.resolve();
    expect(seen).toEqual(["INITIAL_SESSION", "SIGNED_IN"]);
    expect((await auth.getSession()).data.session?.user.id).toBe("u");
    void t;
  });
  it("a wrong password is an error with code invalid_credentials (what the login page tries the next candidate on); a network failure is code unexpected_failure", async () => {
    const wrong = setup({ fetch: () => ({ status: 400, json: { data: null, error: { message: "Invalid login credentials", code: "invalid_credentials", status: 400 } } }) });
    const r = await wrong.auth.signInWithPassword({ email: "e@x", password: "bad" });
    expect(r.error).toMatchObject({ code: "invalid_credentials", status: 400, message: "Invalid login credentials" });
    expect(r.data.session).toBeNull();
    expect((await wrong.auth.getSession()).data.session).toBeNull();
    const down = setup({ fetch: () => { throw new Error("offline"); } });
    expect((await down.auth.signInWithPassword({ email: "e@x", password: "p" })).error).toMatchObject({ code: "unexpected_failure", status: 0 });
  });
});

describe("refresh", () => {
  const t = { v: 1_000_000_000_000 };
  it("getSession keeps a fresh session as is and refreshes one that is about to expire, once, even for concurrent callers", async () => {
    const s = setup({ t, fetch: async (path) => (path === "/auth/refresh" ? { status: 200, json: { ...sess(2, exp(t, 3600)) } } : { status: 500, json: {} }) });
    s.storage.setItem("helix-worker-session", JSON.stringify(sess(1, exp(t, 3600))));
    const a = createWorkerAuth({ baseUrl: "https://api.test", storage: s.storage, fetch: (async (_u: string, i: RequestInit) => { s.calls.push({ path: "/auth/refresh", body: JSON.parse(i.body as string) }); return new Response(JSON.stringify(sess(2, exp(t, 3600))), { status: 200 }); }) as never, now: () => t.v, background: false });
    expect((await a.getSession()).data.session?.access_token).toBe("a1");
    expect(s.calls).toHaveLength(0);
    t.v += 3500_000; // 100 s left: inside the 120 s margin
    const seen: string[] = [];
    a.onAuthStateChange((e) => seen.push(e));
    const [x, y] = await Promise.all([a.getSession(), a.getSession()]);
    expect(x.data.session?.access_token).toBe("a2");
    expect(y.data.session?.access_token).toBe("a2");
    expect(s.calls).toEqual([{ path: "/auth/refresh", body: { refresh_token: "r1" } }]);
    expect(seen).toContain("TOKEN_REFRESHED");
    t.v = 1_000_000_000_000;
  });
  it("a revoked refresh token signs the user out; a server error or being offline does not", async () => {
    const t2 = { v: 1_000_000_000_000 };
    const mk = (reply: () => Response | never) => {
      const storage = mem(); storage.setItem("helix-worker-session", JSON.stringify(sess(1, exp(t2, 60))));
      return { storage, auth: createWorkerAuth({ baseUrl: "https://api.test", storage, fetch: (async () => reply()) as never, now: () => t2.v, background: false }) };
    };
    const revoked = mk(() => new Response(JSON.stringify({ error: { code: "invalid_grant", message: "Invalid Refresh Token", status: 400 } }), { status: 400 }));
    const events: string[] = []; revoked.auth.onAuthStateChange((e) => events.push(e));
    expect((await revoked.auth.getSession()).data.session).toBeNull();
    expect(revoked.storage.m.has("helix-worker-session")).toBe(false);
    expect(events).toContain("SIGNED_OUT");
    expect((await mk(() => new Response("{}", { status: 503 })).auth.getSession()).data.session?.access_token).toBe("a1");
    expect((await mk(() => { throw new Error("offline"); }).auth.getSession()).data.session?.access_token).toBe("a1");
  });
  it("uses what another tab already stored instead of refreshing again", async () => {
    const t3 = { v: 1_000_000_000_000 };
    const storage = mem(); storage.setItem("helix-worker-session", JSON.stringify(sess(1, exp(t3, 60))));
    const fetchMock = vi.fn();
    const auth = createWorkerAuth({ baseUrl: "https://api.test", storage, fetch: fetchMock as never, now: () => t3.v, background: false });
    storage.setItem("helix-worker-session", JSON.stringify(sess(9, exp(t3, 3600)))); // the other tab won
    expect((await auth.getSession()).data.session?.access_token).toBe("a9");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("signOut, updateUser, setSession", () => {
  const t = { v: 1_000_000_000_000 };
  const signedIn = () => {
    const storage = mem(), calls: { path: string; body: any; auth?: string }[] = [];
    storage.setItem("helix-worker-session", JSON.stringify(sess(1, exp(t, 3600))));
    const fetch = (async (u: string, i: RequestInit) => { calls.push({ path: u.replace("https://api.test", ""), body: JSON.parse(i.body as string), auth: (i.headers as Record<string, string>).authorization }); return new Response('{"ok":true}', { status: 200 }); }) as never;
    return { storage, calls, auth: createWorkerAuth({ baseUrl: "https://api.test", storage, fetch, now: () => t.v, background: false }) };
  };
  it("signOut(others) keeps this session; signOut() ends it locally even if the server cannot be reached", async () => {
    const s = signedIn();
    await s.auth.signOut({ scope: "others" });
    expect(s.calls).toEqual([{ path: "/auth/logout", body: { scope: "others" }, auth: "Bearer a1" }]);
    expect((await s.auth.getSession()).data.session?.access_token).toBe("a1");
    await s.auth.signOut();
    expect((await s.auth.getSession()).data.session).toBeNull();
    s.storage.setItem("helix-worker-session", JSON.stringify(sess(1, exp(t, 3600))));
    const off2 = createWorkerAuth({ baseUrl: "https://api.test", storage: s.storage, fetch: (async () => { throw new Error("offline"); }) as never, now: () => t.v, background: false });
    expect((await off2.signOut()).error).toMatchObject({ code: "unexpected_failure" });
    expect((await off2.getSession()).data.session).toBeNull();
  });
  it("updateUser passes GoTrue's error codes through; setSession reads the user and expiry from the token", async () => {
    const t4 = { v: 1_000_000_000_000 };
    const storage = mem(); storage.setItem("helix-worker-session", JSON.stringify(sess(1, exp(t4, 3600))));
    const auth = createWorkerAuth({ baseUrl: "https://api.test", storage, fetch: (async () => new Response(JSON.stringify({ error: { code: "same_password", message: "New password should be different from the old password.", status: 422 } }), { status: 422 })) as never, now: () => t4.v, background: false });
    expect((await auth.updateUser({ password: "x" })).error).toMatchObject({ code: "same_password", status: 422 });
    const e = exp(t4, 1800);
    const r = await auth.setSession({ access_token: jwt({ sub: "pos-1", email: "pos@staff.helix.internal", exp: e }), refresh_token: "rr" });
    expect(r.data.session).toMatchObject({ refresh_token: "rr", expires_at: e, expires_in: 1800, user: { id: "pos-1", email: "pos@staff.helix.internal" } });
    expect((await auth.setSession({ access_token: "garbage", refresh_token: "x" })).error).toMatchObject({ code: "bad_jwt" });
  });
  it("without a session updateUser fails with GoTrue's 'session missing'", async () => {
    const { auth } = setup();
    expect((await auth.updateUser({ password: "x" })).error).toMatchObject({ code: "session_not_found", status: 401 });
  });
});
