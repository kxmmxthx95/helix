import { compileSelect, type Sql } from "./compile";
import { toApiRow } from "./convert";
import { authenticate } from "./identity";
import { ApiFailure, tableColumns } from "./manifest";
import { selectPredicate, type Caller } from "./policy";
import type { ApiResponse, SelectRequest } from "./protocol";

export interface ApiEnv {
  DB?: D1Database;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
}

const isStr = (v: unknown): v is string => typeof v === "string";

/** Shape-check an untrusted request body. Identifiers are validated against the manifest later, values are always bound. */
function parse(body: unknown): SelectRequest {
  const b = body as Partial<SelectRequest> | null;
  if (!b || !isStr(b.table) || !Array.isArray(b.filters) || !Array.isArray(b.ors) || !Array.isArray(b.order)) throw new ApiFailure(400, "PGRST100", "malformed query");
  if (b.columns !== "*" && !(Array.isArray(b.columns) && b.columns.every(isStr))) throw new ApiFailure(400, "PGRST100", "malformed columns");
  return b as SelectRequest;
}

/** One validated SELECT, compiled under the caller's row-level-security predicate. */
interface Prepared { q: SelectRequest; rows: Sql | null; count: Sql | null }

function prepare(body: unknown, who: Caller): Prepared {
  const q = parse(body);
  tableColumns(q.table); // 404 for unknown tables before anything else
  const pred = selectPredicate(q.table, who);
  if (pred === undefined) throw new ApiFailure(403, "42501", `table ${q.table} is not available through the API yet`);
  return { q, ...compileSelect(q, pred, who) };
}

/** The statements of a prepared SELECT, in the order its results come back. */
const statements = (p: Prepared): Sql[] => [p.rows, p.count].filter((s): s is Sql => s !== null);

/** Rows (and count) of one prepared SELECT -> the API response; `rowRes`/`countRes` are its D1 results in statement order. */
function shape(p: Prepared, results: { results?: Record<string, unknown>[] }[]): ApiResponse {
  const { q } = p;
  const rowRes = p.rows ? results[0]! : null;
  const total = p.count ? Number((p.rows ? results[1]! : results[0]!).results?.[0]?.c ?? 0) : null;
  const data = (rowRes?.results ?? []).map((r) => {
    const out = toApiRow(q.table, r);
    for (const e of q.embeds ?? []) out[e.alias] = typeof r[e.alias] === "string" ? JSON.parse(r[e.alias] as string) : null; // already API-shaped by the SQL
    return out;
  });
  if (q.single) {
    if (data.length === 1) return { data: data[0], count: total, error: null };
    if (data.length === 0 && q.single === "maybe") return { data: null as never, count: total, error: null };
    throw new ApiFailure(406, "PGRST116", "JSON object requested, multiple (or no) rows returned");
  }
  return { data: q.head ? (null as never) : data, count: total, error: null };
}

const run = (db: D1Database, s: Sql) => db.prepare(s.sql).bind(...s.params);

/** `timing` receives milliseconds per stage, surfaced as a Server-Timing header. */
export async function handleSelect(req: Request, env: ApiEnv, timing: Record<string, number> = {}): Promise<ApiResponse> {
  if (!env.DB) throw new ApiFailure(503, "PGRST000", "database not configured");
  let t = Date.now();
  const lap = (name: string) => { const n = Date.now(); timing[name] = n - t; t = n; };
  const who = await authenticate(req, env);
  lap("auth");
  const p = prepare(await req.json().catch(() => null), who);
  const res = await env.DB.batch<Record<string, unknown>>(statements(p).map((s) => run(env.DB!, s)));
  lap("query");
  return shape(p, res);
}

/** Most SELECTs one /qb call may carry: it exists to save D1 round trips for one page, not to run unbounded work in a single call. */
export const MAX_BATCH = 8;

/**
 * Several SELECTs in ONE D1 call (D1 serves one call at a time per database, so a page's time under load is its number of calls).
 * Each query is validated and compiled on its own, under the same row-level security as /q; a query that is malformed or not allowed fails the
 * whole request before anything runs, while a `.single()` that finds the wrong number of rows only fails its own entry.
 */
export async function handleSelectBatch(req: Request, env: ApiEnv, timing: Record<string, number> = {}): Promise<ApiResponse<ApiResponse[]>> {
  if (!env.DB) throw new ApiFailure(503, "PGRST000", "database not configured");
  let t = Date.now();
  const lap = (name: string) => { const n = Date.now(); timing[name] = n - t; t = n; };
  const who = await authenticate(req, env);
  lap("auth");
  const body = (await req.json().catch(() => null)) as { queries?: unknown } | null;
  if (!Array.isArray(body?.queries) || body.queries.length === 0 || body.queries.length > MAX_BATCH) throw new ApiFailure(400, "PGRST100", `a batch carries 1 to ${MAX_BATCH} queries`);
  const prepared = body.queries.map((q) => prepare(q, who));
  const res = await env.DB.batch<Record<string, unknown>>(prepared.flatMap(statements).map((s) => run(env.DB!, s)));
  lap("query");
  let at = 0;
  const data = prepared.map((p) => {
    const mine = res.slice(at, (at += statements(p).length));
    try { return shape(p, mine); } catch (e) { if (e instanceof ApiFailure) return errorBody(e); throw e; }
  });
  return { data, count: null, error: null };
}

export const errorBody = (e: ApiFailure): ApiResponse => ({ data: null, count: null, error: { message: e.message, code: e.code, status: e.status } });
