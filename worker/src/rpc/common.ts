import { ApiFailure } from "../api/manifest";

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
