// @vitest-environment node
// Static guard for the hand-written SQL of the RPC ports: every table.column they write must exist in the generated schema
// (a wrong name only fails at runtime, on a code path a unit test may not reach).
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import columns from "../../d1/columns.json";

const cols = columns as Record<string, { col: string }[]>;
const has = (t: string, c: string) => !!cols[t]?.some((x) => x.col === c);
const files = readdirSync(new URL(".", import.meta.url)).filter((f) => /^[a-z]+\.ts$/.test(f) && f !== "index.ts");

describe("RPC SQL writes only existing columns", () => {
  for (const f of files) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    it(f, () => {
      const bad: string[] = [];
      for (const m of src.matchAll(/INSERT (?:OR IGNORE )?INTO (\w+) \(([^)]+)\)/g)) {
        if (m[1] === "_ctx" || !cols[m[1]!]) continue;
        for (const c of m[2]!.split(",").map((x) => x.trim().replace(/"/g, ""))) if (!has(m[1]!, c)) bad.push(`INSERT ${m[1]}.${c}`);
      }
      for (const m of src.matchAll(/UPDATE (\w+)(?: AS \w+)? SET ((?:[^`;]|\$\{[^}]*\})+?)(?: FROM | WHERE |`)/g)) {
        if (m[1] === "_ctx" || !cols[m[1]!]) continue;
        for (const a of m[2]!.matchAll(/(?:^|,)\s*(?:\w+\.)?(\w+) = /g)) if (!has(m[1]!, a[1]!)) bad.push(`UPDATE ${m[1]}.${a[1]}`);
      }
      expect(bad).toEqual([]);
    });
  }
});
