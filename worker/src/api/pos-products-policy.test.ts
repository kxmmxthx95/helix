// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiEnv } from "./query";
import type { WriteRequest } from "./protocol";
import { schemaDb } from "./testdb";
import { handleWrite } from "./write";

// Who may change the POS catalogue: school-wide staff do everything; a cashier only adds products.
let raw: ReturnType<typeof schemaDb>["raw"];
let env: ApiEnv;
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
const names = () => (raw.prepare("SELECT name FROM pos_products ORDER BY name").all() as { name: string }[]).map((r) => r.name);

beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" };
  run("INSERT INTO departments(id,code,name) VALUES ('d','A','A')");
  for (const id of ["cashier", "boss", "teacher"]) run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES (?,?,'L','d')", id, id);
  run("INSERT INTO profile_roles(profile_id,role) VALUES ('cashier','cashier'),('boss','super_admin'),('teacher','teacher')");
  run("INSERT INTO pos_products(id,code,name,price) VALUES ('p1','P-000001','Milk',12)");
  vi.stubGlobal("fetch", async (_u: string, init: RequestInit) => Response.json({ id: ((init.headers as Record<string, string>).authorization ?? "").slice(7) }));
});
afterEach(() => vi.unstubAllGlobals());

async function write(as: string, r: Partial<WriteRequest>) {
  const body = { table: "pos_products", filters: [], ors: [], ...r } as WriteRequest;
  try {
    await handleWrite(new Request("https://w.test/w", { method: "POST", headers: { authorization: `Bearer ${as}` }, body: JSON.stringify(body) }), env, { writable: new Set(["pos_products"]) });
    return 200;
  } catch (e: any) {
    return e.status as number;
  }
}

describe("pos_products writes", () => {
  it("a cashier and school-wide staff can add a product, a teacher cannot", async () => {
    expect(await write("cashier", { op: "insert", values: { name: "Pen", price: 5 } })).toBe(200);
    expect(await write("boss", { op: "insert", values: { name: "Ink", price: 9 } })).toBe(200);
    expect(await write("teacher", { op: "insert", values: { name: "Nope", price: 1 } })).not.toBe(200);
    expect(names()).toEqual(["Ink", "Milk", "Pen"]);
    // the code is generated: next after the highest, P-000001 is taken
    expect((raw.prepare("SELECT code FROM pos_products ORDER BY code").all() as { code: string }[]).map((r) => r.code)).toEqual(["P-000001", "P-000002", "P-000003"]);
  });

  it("a cashier cannot edit an existing product", async () => {
    await write("cashier", { op: "update", values: { price: 99 }, filters: [{ col: "id", op: "eq", val: "p1" }] });
    expect((raw.prepare("SELECT price FROM pos_products WHERE id = 'p1'").get() as { price: number }).price).toBe(12);
    await write("boss", { op: "update", values: { price: 15 }, filters: [{ col: "id", op: "eq", val: "p1" }] });
    expect((raw.prepare("SELECT price FROM pos_products WHERE id = 'p1'").get() as { price: number }).price).toBe(15);
  });
});
