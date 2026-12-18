// Test helper only: a D1Database look-alike over node:sqlite, so the real handler runs against the real generated schema.
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

interface RawDb {
  exec(sql: string): void;
  prepare(sql: string): { all(...p: never[]): unknown[]; get(...p: never[]): unknown; run(...p: never[]): unknown };
}
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (file: string) => RawDb };

export function sqliteD1(file?: string, opts: { rollback?: boolean } = {}): { d1: D1Database; raw: RawDb } {
  const raw = new DatabaseSync(file ?? ":memory:");
  const stmt = (sql: string, params: unknown[] = []) => ({
    bind: (...p: unknown[]) => stmt(sql, p),
    all: async () => ({ results: raw.prepare(sql).all(...(params as never[])) }),
    first: async () => raw.prepare(sql).get(...(params as never[])) ?? null,
    run: async () => ({ meta: raw.prepare(sql).run(...(params as never[])) }),
  });
  const d1 = {
    prepare: (sql: string) => stmt(sql),
    // D1 runs a batch as one transaction: all statements apply or none do.
    // D1 runs one batch at a time; the queue gives concurrent callers of this single connection the same behaviour
    batch: (list: ReturnType<typeof stmt>[]) => {
      const run = queue.then(() => batchNow(list));
      queue = run.then(() => undefined, () => undefined);
      return run;
    },
  };
  let queue: Promise<void> = Promise.resolve();
  const batchNow = async (list: ReturnType<typeof stmt>[]) => {
      // inside a transaction the test opened itself (to look at the state after several calls and then undo them all), a batch is a savepoint
      const nested = (raw as unknown as { isTransaction?: boolean }).isTransaction === true;
      raw.exec(nested ? "SAVEPOINT batch" : "BEGIN");
      try {
        const out = [];
        for (const s of list) out.push(await s.all());
        raw.exec(nested ? "RELEASE batch" : opts.rollback ? "ROLLBACK" : "COMMIT"); // rollback: tests that run real writes against a copy of the real data
        return out;
      } catch (e) {
        raw.exec(nested ? "ROLLBACK TO batch; RELEASE batch" : "ROLLBACK");
        throw e;
      }
  };
  return { d1: d1 as unknown as D1Database, raw };
}

/** Empty database with the full generated schema (foreign keys off so fixtures stay small). */
/** `rules: true` also loads the ported validation / field-setting triggers (fixtures must then obey the real business rules). */
export function schemaDb(opts: { rules?: boolean } = {}) {
  const t = sqliteD1();
  t.raw.exec("PRAGMA foreign_keys = OFF");
  t.raw.exec(readFileSync(new URL("../../d1/schema.sql", import.meta.url), "utf8"));
  // As in production: triggers come after the data. Tests insert fixtures directly, so they are loaded here, before the API writes.
  for (const f of opts.rules ? ["triggers.sql", "triggers-validate.sql", "triggers-set.sql", "triggers-after.sql", "triggers-timetable.sql", "triggers-activation.sql", "triggers-external.sql", "triggers-sports.sql", "triggers-score-link.sql", "migrations/0030_leave_rules.sql", "migrations/0032_lock_answered_exam_questions.sql"] : ["triggers.sql"]) t.raw.exec(readFileSync(new URL(`../../d1/${f}`, import.meta.url), "utf8"));
  return t;
}
