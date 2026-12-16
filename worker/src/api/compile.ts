import { embedSelect, innerExists } from "./embed";
import { q, where, type Pred, type Sql } from "./predicate";
import { ApiFailure, columnKind, tableColumns } from "./manifest";
import type { Caller } from "./policy";
import type { SelectRequest } from "./protocol";

/** PostgREST on Supabase caps every response at 1000 rows; keep that behaviour so call sites see the same data. */
export const MAX_ROWS = 1000;

export function compileSelect(req: SelectRequest, pred: Pred, who?: Caller): { rows: Sql | null; count: Sql | null } {
  const table = req.table;
  const known = tableColumns(table);
  const base = where(table, req, pred);
  // `!inner` embeds also filter the parent rows (and the count).
  const inner = who ? (req.embeds ?? []).filter((e) => e.inner).map((e) => innerExists(table, '"__row"', e, who)) : [];
  const w: Sql = inner.length ? { sql: [`(${base.sql})`, ...inner.map((i) => i.sql)].join(" AND "), params: [...base.params, ...inner.flatMap((i) => i.params)] } : base;

  let rows: Sql | null = null;
  if (!req.head) {
    const cols = req.columns === "*" ? [...known.keys()] : req.columns;
    for (const c of cols) columnKind(table, c);
    const order = req.order.map((o) => {
      columnKind(table, o.col);
      const first = o.nullsFirst ?? !o.asc; // Postgres: NULLs sort as largest
      return `${q(o.col)} ${o.asc ? "ASC" : "DESC"} NULLS ${first ? "FIRST" : "LAST"}`;
    });
    const int = (n: number | undefined, d: number) => (n === undefined ? d : Number.isInteger(n) && n >= 0 ? n : (() => { throw new ApiFailure(400, "22023", "bad limit/offset"); })());
    // single()/maybeSingle() read 2 rows so a duplicate is detectable, unless .limit(1) already narrowed it (PostgREST: limit applies first).
    const limit = req.single ? Math.min(2, int(req.limit, 2)) : Math.min(int(req.limit, MAX_ROWS), MAX_ROWS);
    const embeds = who ? (req.embeds ?? []).map((e) => ({ alias: e.alias, ...embedSelect(table, '"__row"', e, who) })) : [];
    if (req.embeds?.length && !who) throw new ApiFailure(400, "PGRST100", "embeds need a caller");
    if (!cols.length && !embeds.length) throw new ApiFailure(400, "PGRST100", "nothing to select");
    rows = {
      sql: `SELECT ${[...cols.map(q), ...embeds.map((e) => `${e.sql} AS ${q(e.alias)}`)].join(", ")} FROM ${q(table)} AS "__row" WHERE ${w.sql}${order.length ? ` ORDER BY ${order.join(", ")}` : ""} LIMIT ${limit} OFFSET ${int(req.offset, 0)}`,
      params: [...embeds.flatMap((e) => e.params), ...w.params],
    };
  }
  const count = req.count || req.head ? { sql: `SELECT COUNT(*) AS c FROM ${q(table)} AS "__row" WHERE ${w.sql}`, params: w.params } : null;
  return { rows, count };
}

// Re-exported so existing importers keep working; the predicate layer lives in ./predicate (breaks the compile <-> embed cycle).
export { andPred, predSql, where, type Pred, type Sql } from "./predicate";
