// @vitest-environment node
// Client login (src/lib/workerAuth.ts) + data client (src/lib/db.ts) against the real worker and the generated schema: sign in, use the token, refresh, change password, sign out.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDb } from "../../../src/lib/db";
import { createWorkerAuth } from "../../../src/lib/workerAuth";
import { hashPassword } from "../auth/password";
import { schemaDb } from "../api/testdb";
import worker, { type Env } from "../index";

let raw: ReturnType<typeof schemaDb>["raw"];
let env: Env;
let t: { v: number };
const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };
const client = () => {
  const auth = createWorkerAuth({ baseUrl: "https://api.test", storage: mem(), fetch: ((u: string, i: RequestInit) => worker.fetch(new Request(u, i), env)) as never, now: () => t.v, background: false });
  const db = createDb({ baseUrl: "https://api.test", getToken: async () => (await auth.getSession()).data.session?.access_token });
  return { auth, db };
};

beforeEach(async () => {
  const s = schemaDb();
  raw = s.raw;
  t = { v: Date.now() };
  env = { DB: s.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x", AUTH_JWT_SECRET: "e2e-secret-e2e-secret-e2e-secret", ALLOWED_ORIGINS: "" } as unknown as Env;
  raw.exec("INSERT INTO departments(id,code,name) VALUES ('d','SEC','x')");
  raw.prepare("INSERT INTO users (id, email, password_hash) VALUES ('u1', '12345@students.helix.internal', ?)").run(...([await hashPassword("pw-one-1")] as never[]));
  raw.exec("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES ('u1','น้อง','หนึ่ง','d'); INSERT INTO profile_roles(profile_id, role) VALUES ('u1','student')");
  vi.stubGlobal("fetch", (u: string, i: RequestInit) => worker.fetch(new Request(u, i), env));
});
afterEach(() => vi.unstubAllGlobals());

describe("worker login, end to end", () => {
  it("signs in, reads and writes own data with the token, and a wrong password / signed-out client cannot", async () => {
    const { auth, db } = client();
    expect((await auth.signInWithPassword({ email: "12345@students.helix.internal", password: "nope" })).error?.code).toBe("invalid_credentials");
    expect((await db.from("profiles").select("*").eq("id", "u1").single()).error).toMatchObject({ status: 401 });
    expect((await auth.signInWithPassword({ email: "12345@students.helix.internal", password: "pw-one-1" })).error).toBeNull();
    const me = await db.from("profiles").select("first_name, must_change_password").eq("id", "u1").single();
    expect(me.data).toMatchObject({ first_name: "น้อง" });
    const upd = await db.from("profiles").update({ must_change_password: false }).eq("id", "u1").select("must_change_password").single();
    expect(upd.error).toBeNull();
    expect(upd.data).toEqual({ must_change_password: false });
    await auth.signOut();
    expect((await db.from("profiles").select("*").eq("id", "u1").single()).error).toMatchObject({ status: 401 });
  });

  it("the token is refreshed before it expires and keeps working; a signed-out session's refresh token is dead", async () => {
    const { auth, db } = client();
    await auth.signInWithPassword({ email: "12345@students.helix.internal", password: "pw-one-1" });
    const first = (await auth.getSession()).data.session!;
    t.v += 3500_000; // 100 s of the hour left: the next getSession refreshes
    const second = (await auth.getSession()).data.session!;
    expect(second.refresh_token).not.toBe(first.refresh_token); // rotated (the access token can be identical within the same second)
    expect((await db.from("profiles").select("id").eq("id", "u1").single()).error).toBeNull();
    await auth.signOut();
    const r = await worker.fetch(new Request("https://api.test/auth/refresh", { method: "POST", body: JSON.stringify({ refresh_token: second.refresh_token }) }), env);
    expect(r.status).toBe(400);
  });

  it("changing the password: the new one logs in, the old one does not, 'same password' is the GoTrue error", async () => {
    const { auth } = client();
    await auth.signInWithPassword({ email: "12345@students.helix.internal", password: "pw-one-1" });
    expect((await auth.updateUser({ password: "pw-one-1" })).error).toMatchObject({ code: "same_password" });
    expect((await auth.updateUser({ password: "pw-two-2" })).error).toBeNull();
    const other = client().auth;
    expect((await other.signInWithPassword({ email: "12345@students.helix.internal", password: "pw-one-1" })).error?.code).toBe("invalid_credentials");
    expect((await other.signInWithPassword({ email: "12345@students.helix.internal", password: "pw-two-2" })).error).toBeNull();
  });

  it("'sign out other sessions' ends the others and keeps this one", async () => {
    const a = client().auth, b = client().auth;
    await a.signInWithPassword({ email: "12345@students.helix.internal", password: "pw-one-1" });
    await b.signInWithPassword({ email: "12345@students.helix.internal", password: "pw-one-1" });
    await b.signOut({ scope: "others" });
    t.v += 3500_000;
    expect((await a.getSession()).data.session).toBeNull(); // a's refresh token was revoked
    expect((await b.getSession()).data.session).not.toBeNull();
  });
});
