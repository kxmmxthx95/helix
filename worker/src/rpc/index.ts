import { leave } from "./leave";
import helpers from "../../d1/helpers.json";
import type { Sql } from "../api/compile";
import { authenticate } from "../api/identity";
import { ApiFailure } from "../api/manifest";
import type { Caller } from "../api/policy";
import type { ApiResponse } from "../api/protocol";
import type { ApiEnv } from "../api/query";
import { approval } from "./approval";
import { Raw, type Ctx, type Rpc } from "./common";
import { exam } from "./exam";
import { card } from "./card";
import { misc } from "./misc";
import { myScores } from "./my-scores";
import { practiceHome } from "./practice-home";
import { practiceScore } from "./practice-score";
import { plan } from "./plan";
import { pos } from "./pos";
import { seating } from "./seating";
import { teachingDoc } from "./teaching-doc";
import { guidance } from "./guidance";
import { timetable } from "./timetable";
import { timetableActivation } from "./timetable-activation";

const H = helpers as Record<string, { args: number; sql: string }>;
export function helper(name: string, who: Caller, args: unknown[]): Sql {
  const h = H[name];
  if (!h) throw new Error(`no SQL helper ${name}`);
  const params: unknown[] = [];
  const sql = h.sql.replace(/'__A(\d+)__'|__UID__|__SID__/g, (m, i) => {
    const a = i !== undefined ? args[Number(i)] : undefined;
    if (a instanceof Raw) return a.sql;
    params.push(i !== undefined ? a : m === "__UID__" ? who.uid : who.sid);
    return "?";
  });
  return { sql, params };
}

export const REGISTRY: Record<string, Rpc> = { ...leave, ...exam, ...seating, ...approval, ...misc, ...practiceScore, ...practiceHome, ...myScores, ...pos, ...card, ...plan, ...timetable, ...timetableActivation, ...teachingDoc, ...guidance };

export async function handleRpc(req: Request, env: ApiEnv, name: string): Promise<ApiResponse> {
  if (!env.DB) throw new ApiFailure(503, "PGRST000", "database not configured");
  const db = env.DB;
  const fn = REGISTRY[name];
  if (!fn) throw new ApiFailure(404, "PGRST202", `Could not find the function public.${name} in the schema cache`);
  const who = await authenticate(req, env);
  const args = ((await req.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  const ctx: Ctx = {
    who,
    args,
    headers: req.headers,
    all: async (sql, ...p) => ((await db.prepare(sql).bind(...p).all()).results ?? []) as never,
    one: async (sql, ...p) => ((await db.prepare(sql).bind(...p).first()) ?? null) as never,
    read: async (stmts) => (await db.batch(stmts.map((s) => db.prepare(s.sql).bind(...s.params)))).map((r) => (r.results ?? []) as Record<string, unknown>[]),
    write: async (stmts) => {
      const all: Sql[] = [{ sql: "UPDATE _ctx SET uid = ?, sid = ?", params: [who.uid, who.sid] }, ...stmts, { sql: "UPDATE _ctx SET uid = NULL, sid = NULL", params: [] }];
      try {
        const res = await db.batch(all.map((s) => db.prepare(s.sql).bind(...s.params)));
        return res.slice(1, -1).map((r) => (r.results ?? []) as Record<string, unknown>[]);
      } catch (e) {
        if (process.env.RPC_DEBUG) console.error("RPC write failed", e);
        const m = String((e as Error)?.message ?? e);
        const raised = /(?:ABORT|constraint failed)?[^:]*: ?(.*)$/.exec(m);
        if (/UNIQUE constraint/i.test(m)) throw new ApiFailure(409, "23505", "duplicate key value violates unique constraint");
        if (/FOREIGN KEY/i.test(m)) throw new ApiFailure(409, "23503", "violates foreign key constraint");
        if (/NOT NULL constraint/i.test(m)) throw new ApiFailure(400, "23502", "null value in column violates not-null constraint");
        if (/CHECK constraint/i.test(m)) throw new ApiFailure(400, "23514", "new row violates check constraint");
        // a RAISE(ABORT, '…') from a ported trigger is a Postgres `raise exception`
        throw new ApiFailure(400, "P0001", (raised?.[1] ?? m).replace(/^D1_ERROR: /, "").replace(/: SQLITE_CONSTRAINT.*$/, "").trim());
      }
    },
    helper: (n, ...a) => helper(n, who, a),
  };
  return { data: ((await fn(ctx)) ?? null) as never, count: null, error: null };
}

export type { Ctx, Rpc };
