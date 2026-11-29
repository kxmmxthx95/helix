import { ApiFailure } from "../api/manifest";
import type { ApiEnv } from "../api/query";
import { authenticate } from "../api/identity";
import { hashPassword, verifyPassword } from "../auth/password";
import { startSession, type AuthEnv } from "../auth/routes";

/**
 * pos-pin: POS terminals sign in with a 6-digit PIN. Each pos_terminals row owns one cashier account whose real password is HMAC(POS_PIN_SECRET, terminal:pin),
 * so the account cannot be reached with a short PIN through the normal login, only through `login` here, which counts wrong tries per terminal
 * (5 wrong = locked for 15 minutes). Same actions and replies as the edge function.
 */
type Env = ApiEnv & AuthEnv & { POS_PIN_SECRET?: string };
const ORG_WIDE = ["super_admin", "director", "staff"];
const uuid = /^[0-9a-f-]{36}$/i;
const terminalEmail = (id: string) => `pos-${id}@staff.helix.internal`;
const bad = (status: number, error: string) => new ApiFailure(status, "fn_error", error);

async function derivePassword(env: Env, terminalId: string, pin: string): Promise<string> {
  if (!env.POS_PIN_SECRET) throw new Error("POS_PIN_SECRET not set");
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.POS_PIN_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${terminalId}:${pin}`));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Same digit, or a straight run up/down (123456, 654321): trivially guessable. */
export function weakPin(pin: string): boolean {
  const d = [...pin].map(Number);
  const step = d[1]! - d[0]!;
  return (step === 0 || step === 1 || step === -1) && d.every((x, i) => i === 0 || x - d[i - 1]! === step);
}
function randomPin(): string {
  for (;;) {
    const pin = String(crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000).padStart(6, "0");
    if (!weakPin(pin)) return pin;
  }
}

const isOrgWide = async (db: D1Database, uid: string) => {
  const r = (await db.prepare("SELECT role FROM profile_roles WHERE profile_id = ?").bind(uid).all<{ role: string }>()).results ?? [];
  return r.some((x) => ORG_WIDE.includes(x.role));
};

export async function posPin(req: Request, env: Env): Promise<unknown> {
  if (!env.DB) throw new ApiFailure(503, "PGRST000", "database not configured");
  const db = env.DB;
  const body = (await req.json().catch(() => null)) as Record<string, string | undefined> | null;
  if (!body || typeof body !== "object") throw bad(400, "invalid json body");
  const terminalId = body.terminal_id ?? "";

  switch (body.action) {
    case "terminal_list": {
      const r = (await db.prepare("SELECT id, name, profile_id FROM pos_terminals WHERE active").all<{ id: string; name: string; profile_id: string | null }>()).results ?? [];
      return { terminals: r.map((t) => ({ id: t.id, name: t.name, has_pin: !!t.profile_id })) };
    }
    case "terminal_info": {
      if (!uuid.test(terminalId)) throw bad(404, "not found");
      const t = await db.prepare("SELECT name, active, profile_id FROM pos_terminals WHERE id = ?").bind(terminalId).first<{ name: string; active: number; profile_id: string | null }>();
      if (!t) throw bad(404, "not found");
      return { name: t.name, active: !!t.active, has_pin: !!t.profile_id };
    }
    case "login": {
      const pin = body.pin ?? "";
      if (!uuid.test(terminalId) || !/^\d{6}$/.test(pin)) return { status: "bad" };
      const t = await db.prepare("SELECT active, profile_id FROM pos_terminals WHERE id = ?").bind(terminalId).first<{ active: number; profile_id: string | null }>();
      if (!t || !t.active || !t.profile_id) return { status: "bad" };

      // pos_pin_gate
      await db.prepare("INSERT INTO pos_terminal_pin_attempts (terminal_id) VALUES (?) ON CONFLICT DO NOTHING").bind(terminalId).run();
      const gate = await db.prepare("SELECT locked_until FROM pos_terminal_pin_attempts WHERE terminal_id = ?").bind(terminalId).first<{ locked_until: string | null }>();
      if (gate?.locked_until && gate.locked_until > new Date().toISOString()) return { status: "locked", locked_until: gate.locked_until };

      const user = await db.prepare("SELECT id, email, password_hash, banned_until FROM users WHERE id = ?").bind(t.profile_id).first<{ id: string; email: string; password_hash: string | null; banned_until: string | null }>();
      const ok = (await verifyPassword(await derivePassword(env, terminalId, pin), user?.password_hash ?? null)).ok && !!user && !(user.banned_until && user.banned_until > new Date().toISOString());

      // pos_pin_result
      if (ok) {
        await db.prepare("UPDATE pos_terminal_pin_attempts SET failed_attempts = 0, locked_until = NULL WHERE terminal_id = ?").bind(terminalId).run();
        const s = await startSession(env, user!, req.headers.get("user-agent"));
        return { status: "ok", session: { access_token: s.access_token, refresh_token: s.refresh_token } };
      }
      const n = (await db.prepare("UPDATE pos_terminal_pin_attempts SET failed_attempts = failed_attempts + 1 WHERE terminal_id = ? RETURNING failed_attempts").bind(terminalId).first<{ failed_attempts: number }>())?.failed_attempts ?? 1;
      if (n >= 5) {
        const until = new Date(Date.now() + 15 * 60_000).toISOString();
        await db.prepare("UPDATE pos_terminal_pin_attempts SET failed_attempts = 0, locked_until = ? WHERE terminal_id = ?").bind(until, terminalId).run();
        return { status: "locked", locked_until: until };
      }
      return { status: "bad", attempts_left: 5 - n };
    }
    case "pair_list": {
      const loginId = (body.loginId ?? "").trim();
      const emails = [`${loginId}@staff.helix.internal`];
      const u = await db.prepare("SELECT id, password_hash FROM users WHERE email = ?").bind(emails[0]).first<{ id: string; password_hash: string | null }>();
      const ok = (await verifyPassword(body.password ?? "", u?.password_hash ?? null)).ok;
      if (!u || !ok || !(await isOrgWide(db, u.id))) throw bad(403, "forbidden");
      return { terminals: (await db.prepare("SELECT id, name FROM pos_terminals WHERE active ORDER BY name").all()).results ?? [] };
    }
    case "set_pin": {
      const who = await authenticate(req, env);
      if (!(await isOrgWide(db, who.uid))) throw bad(403, "forbidden");
      const pin = body.pin ?? randomPin();
      if (!/^\d{6}$/.test(pin)) throw bad(400, "PIN ต้องเป็นตัวเลข 6 หลัก");
      if (weakPin(pin)) throw bad(400, "PIN เดาง่ายเกินไป (เลขซ้ำหรือเรียงกัน)");
      if (!uuid.test(terminalId)) throw bad(404, "not found");
      const t = await db.prepare("SELECT name, profile_id FROM pos_terminals WHERE id = ?").bind(terminalId).first<{ name: string; profile_id: string | null }>();
      if (!t) throw bad(404, "not found");
      const hash = await hashPassword(await derivePassword(env, terminalId, pin));
      const reset = db.prepare("INSERT INTO pos_terminal_pin_attempts (terminal_id, failed_attempts, locked_until) VALUES (?, 0, NULL) ON CONFLICT (terminal_id) DO UPDATE SET failed_attempts = 0, locked_until = NULL").bind(terminalId);
      if (t.profile_id) await db.batch([db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(hash, t.profile_id), reset]);
      else {
        const id = crypto.randomUUID();
        try {
          await db.batch([
            db.prepare("INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)").bind(id, terminalEmail(terminalId), hash),
            db.prepare("INSERT INTO profiles (id, first_name, last_name, must_change_password) VALUES (?, ?, 'POS', 0)").bind(id, t.name),
            db.prepare("INSERT INTO profile_roles (profile_id, role, position_title_id) VALUES (?, 'cashier', NULL)").bind(id),
            db.prepare("UPDATE pos_terminals SET profile_id = ? WHERE id = ?").bind(id, terminalId),
            reset,
          ]);
        } catch (e) { throw bad(500, String((e as Error).message ?? "สร้างบัญชีไม่สำเร็จ")); }
      }
      return { pin };
    }
    default:
      throw bad(400, "unknown action");
  }
}
