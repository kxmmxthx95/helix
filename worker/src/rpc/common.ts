import type { Sql } from "../api/compile";
import { ApiFailure } from "../api/manifest";
import type { Caller } from "../api/policy";

// Shared by index.ts and every RPC module. Kept out of index.ts so the modules do not import their own importer (evaluation order bug: a module-level
// constant built from NOW would see `undefined`).

/** a Postgres `raise exception`: 400 P0001 with the message */
export const fail = (message: string): never => {
  throw new ApiFailure(400, "P0001", message);
};

/** A helper argument that is SQL (a column of the surrounding query), not a value to bind. */
export class Raw {
  constructor(readonly sql: string) {}
}

export const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

/**
 * Ports of the Postgres functions the client calls with supabase.rpc(). Each handler does what the plpgsql did, as the caller
 * (`who` = auth.uid() / the session id), with the same results and the same `raise exception` messages (400 P0001).
 * Reads go straight to D1; every write is ONE batch (a transaction) with the audit context set, and guarded by the state the handler
 * read, so two concurrent calls cannot both win (D1 has no interactive transactions, so `select … for update` becomes "write only if
 * unchanged, else retry").
 */
export interface Ctx {
  who: Caller;
  args: Record<string, unknown>;
  headers: Headers;
  /** rows of a SELECT */
  all<T = Record<string, unknown>>(sql: string, ...p: unknown[]): Promise<T[]>;
  one<T = Record<string, unknown>>(sql: string, ...p: unknown[]): Promise<T | null>;
  /** Several SELECTs in ONE D1 call (D1 serves one call at a time per database, so under load fewer calls is faster). Returns each statement's rows. */
  read(stmts: Sql[]): Promise<Record<string, unknown>[][]>;
  /** ONE transaction: the audit/trigger context (who is acting) is set around the statements. Returns each statement's rows. */
  write(stmts: Sql[]): Promise<Record<string, unknown>[][]>;
  /** SQL for a Postgres SQL helper (can_write_exam_session …), already bound to the caller; `args` are its arguments. */
  helper(name: string, ...args: unknown[]): Sql;
}
export type Rpc = (c: Ctx) => Promise<unknown>;
