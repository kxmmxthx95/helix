// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { schemaDb } from "../api/testdb";
import { hashPassword } from "../auth/password";
import { verifyAccessToken } from "../auth/token";
import { handleFn } from "./index";
import { weakPin } from "./pos";

let raw: ReturnType<typeof schemaDb>["raw"];
let env: any;
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
const rows = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as Record<string, any>[];
const token = (sub: string) => `h.${btoa(JSON.stringify({ sub, session_id: "s" }))}.s`;
const T = "11111111-1111-4111-8111-111111111111";
async function pos(body: object, as?: string) {
  const res = await handleFn(new Request("https://w.test/fn/pos-pin", { method: "POST", headers: as ? { authorization: `Bearer ${token(as)}`, "user-agent": "POS/1" } : {}, body: JSON.stringify(body) }), env, "pos-pin");
  return { status: res.status, body: (await res.json()) as any };
}
beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x", AUTH_JWT_SECRET: "jwt-secret", POS_PIN_SECRET: "pin-secret" };
  vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => Response.json({ id: JSON.parse(atob(((init.headers as Record<string, string>).authorization ?? "").slice(7).split(".")[1]!)).sub }));
  run("INSERT INTO users (id, email) VALUES ('admin', 'admin@staff.helix.internal'), ('teach', 't@staff.helix.internal')");
  run("INSERT INTO profiles(id,first_name,last_name) VALUES ('admin','A','B'), ('teach','T','B')");
  run("INSERT INTO profile_roles(profile_id, role) VALUES ('admin','super_admin'), ('teach','teacher')");
  run("INSERT INTO pos_terminals (id, name) VALUES (?, 'เครื่อง 1')", T);
});
afterEach(() => vi.unstubAllGlobals());

it("weak PINs: repeats and straight runs", () => {
  for (const p of ["000000", "111111", "123456", "654321", "345678"]) expect(weakPin(p)).toBe(true);
  for (const p of ["123457", "135792", "482916"]) expect(weakPin(p)).toBe(false);
});

describe("set_pin", () => {
  it("only org-wide callers; refuses weak / malformed PINs; creates the cashier account on first use and a random PIN when none is given", async () => {
    expect((await pos({ action: "set_pin", terminal_id: T, pin: "482916" }, "teach")).status).toBe(403);
    expect((await pos({ action: "set_pin", terminal_id: T, pin: "123456" }, "admin")).body.error).toContain("เดาง่าย");
    expect((await pos({ action: "set_pin", terminal_id: T, pin: "12" }, "admin")).status).toBe(400);
    expect((await pos({ action: "set_pin", terminal_id: "nope", pin: "482916" }, "admin")).status).toBe(404);
    const r = await pos({ action: "set_pin", terminal_id: T }, "admin");
    expect(r.body.pin).toMatch(/^\d{6}$/);
    expect(weakPin(r.body.pin)).toBe(false);
    const t = rows("SELECT profile_id FROM pos_terminals")[0]!;
    expect(rows("SELECT email FROM users WHERE id = ?", t.profile_id)).toEqual([{ email: `pos-${T}@staff.helix.internal` }]);
    expect(rows("SELECT role FROM profile_roles WHERE profile_id = ?", t.profile_id)).toEqual([{ role: "cashier" }]);
    expect(await pos({ action: "set_pin", terminal_id: T, pin: "482916" }, "admin")).toMatchObject({ body: { pin: "482916" } }); // changing the PIN reuses the account
    expect(rows("SELECT COUNT(*) AS n FROM users WHERE email LIKE 'pos-%'")[0]!.n).toBe(1);
  });
});

describe("login", () => {
  beforeEach(async () => { await pos({ action: "set_pin", terminal_id: T, pin: "482916" }, "admin"); });
  it("the right PIN gives a session of the terminal's account; the old PIN stops working after a change", async () => {
    const r = await pos({ action: "login", terminal_id: T, pin: "482916" });
    expect(r.body.status).toBe("ok");
    const claims = await verifyAccessToken("jwt-secret", r.body.session.access_token);
    expect(claims?.sub).toBe(rows("SELECT profile_id FROM pos_terminals")[0]!.profile_id);
    expect(rows("SELECT COUNT(*) AS n FROM sessions")[0]!.n).toBe(1);
    await pos({ action: "set_pin", terminal_id: T, pin: "135792" }, "admin");
    expect((await pos({ action: "login", terminal_id: T, pin: "482916" })).body.status).toBe("bad");
    expect((await pos({ action: "login", terminal_id: T, pin: "135792" })).body.status).toBe("ok");
  });
  it("five wrong PINs lock the terminal for 15 minutes, even for the right PIN; a right PIN resets the count", async () => {
    expect((await pos({ action: "login", terminal_id: T, pin: "000001" })).body).toEqual({ status: "bad", attempts_left: 4 });
    expect((await pos({ action: "login", terminal_id: T, pin: "482916" })).body.status).toBe("ok");
    for (const left of [4, 3, 2, 1]) expect((await pos({ action: "login", terminal_id: T, pin: "000001" })).body).toEqual({ status: "bad", attempts_left: left });
    const locked = await pos({ action: "login", terminal_id: T, pin: "000001" });
    expect(locked.body.status).toBe("locked");
    expect(Date.parse(locked.body.locked_until) - Date.now()).toBeGreaterThan(14 * 60_000);
    expect((await pos({ action: "login", terminal_id: T, pin: "482916" })).body.status).toBe("locked");
    run("UPDATE pos_terminal_pin_attempts SET locked_until = '2020-01-01T00:00:00.000Z'");
    expect((await pos({ action: "login", terminal_id: T, pin: "482916" })).body.status).toBe("ok");
  });
  it("malformed input, unknown or inactive terminals are just 'bad'", async () => {
    expect((await pos({ action: "login", terminal_id: T, pin: "abc" })).body).toEqual({ status: "bad" });
    expect((await pos({ action: "login", terminal_id: "22222222-2222-4222-8222-222222222222", pin: "482916" })).body).toEqual({ status: "bad" });
    run("UPDATE pos_terminals SET active = 0");
    expect((await pos({ action: "login", terminal_id: T, pin: "482916" })).body).toEqual({ status: "bad" });
  });
});

describe("lists", () => {
  it("terminal_list / terminal_info are public and say whether a PIN exists; pair_list needs an org-wide login", async () => {
    expect((await pos({ action: "terminal_list" })).body).toEqual({ terminals: [{ id: T, name: "เครื่อง 1", has_pin: false }] });
    expect((await pos({ action: "terminal_info", terminal_id: T })).body).toEqual({ name: "เครื่อง 1", active: true, has_pin: false });
    expect((await pos({ action: "terminal_info", terminal_id: "x" })).status).toBe(404);
    run("UPDATE users SET password_hash = ? WHERE id = 'admin'", await hashPassword("adminpw1"));
    run("UPDATE users SET email = '0811111111@staff.helix.internal', password_hash = ? WHERE id = 'admin'", await hashPassword("adminpw1"));
    expect((await pos({ action: "pair_list", loginId: "0811111111", password: "wrong" })).status).toBe(403);
    expect((await pos({ action: "pair_list", loginId: "0811111111", password: "adminpw1" })).body).toEqual({ terminals: [{ id: T, name: "เครื่อง 1" }] });
    run("UPDATE users SET email = '0822222222@staff.helix.internal', password_hash = ? WHERE id = 'teach'", await hashPassword("pw123456"));
    expect((await pos({ action: "pair_list", loginId: "0822222222", password: "pw123456" })).status).toBe(403); // a teacher is not org-wide
    expect((await pos({ action: "nope" })).status).toBe(400);
  });
});
