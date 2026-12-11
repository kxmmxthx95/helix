/** Wire format between src/lib/db.ts and the API worker. Pure types: both sides import this file. */
export type Scalar = string | number | boolean | null;
export type Op = "eq" | "neq" | "gt" | "gte" | "lt" | "lte" | "like" | "ilike" | "is" | "in";

export interface Filter {
  col: string;
  op: Op;
  val: Scalar | Scalar[];
  /** `.not(col, op, val)` */
  neg?: boolean;
}

/** `alias:table!hint!inner(columns, nested…)`; `columns: "count"` is `table(count)`. Filters apply to the embedded rows. */
export interface Embed {
  alias: string;
  table: string;
  hint?: string;
  inner?: boolean;
  columns: "*" | string[] | "count";
  embeds?: Embed[];
  filters?: Filter[];
  ors?: Filter[][];
}

export interface SelectRequest {
  table: string;
  /** "*" or plain column names (embedded selects are not supported yet). */
  columns: "*" | string[];
  embeds?: Embed[];
  filters: Filter[];
  /** Each entry is one `.or(...)`: rows matching ANY filter in it. */
  ors: Filter[][];
  order: { col: string; asc: boolean; nullsFirst?: boolean }[];
  limit?: number;
  offset?: number;
  /** `{ count: "exact" }` */
  count?: boolean;
  /** `{ head: true }`: return only the count. */
  head?: boolean;
  single?: "one" | "maybe";
}

/** POST /qb: several SELECTs in one D1 call; the answer is one ApiResponse per query, in order. */
export interface BatchSelectRequest {
  queries: SelectRequest[];
}

export interface ApiError {
  message: string;
  code: string;
  status: number;
}

export type ApiResponse<T = unknown> = { data: T; count: number | null; error: null } | { data: null; count: null; error: ApiError };

export interface WriteRequest {
  table: string;
  op: "insert" | "update" | "delete" | "upsert";
  /** insert/upsert: one row or many; update: the patch (one object). */
  values?: Record<string, unknown> | Record<string, unknown>[];
  /** update/delete targeting (required: the API never writes without a WHERE). */
  filters: Filter[];
  ors: Filter[][];
  /** upsert: conflict target and whether to skip instead of update */
  onConflict?: string[];
  ignoreDuplicates?: boolean;
  /** `.select(cols)` after the write: return the affected rows */
  returning?: "*" | string[];
  single?: "one" | "maybe";
}
