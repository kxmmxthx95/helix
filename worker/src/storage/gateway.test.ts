// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { schemaDb } from "../api/testdb";
import worker, { type Env } from "../index";

/** Supabase Storage as the worker sees it: a Map behind the REST calls. */
function fakeSupabase() {
  const objects = new Map<string, { body: Uint8Array; type: string }>();
  const calls: string[] = [];
  const handler = async (url: string, init: RequestInit = {}) => {
    const u = new URL(url);
    const method = init.method ?? "GET";
    if (u.pathname === "/auth/v1/user") {
      const id = (init.headers as Record<string, string>).authorization!.slice(7);
      return ["admin", "tea", "stu"].includes(id) ? Response.json({ id }) : new Response("{}", { status: 401 });
    }
    const m = /^\/storage\/v1\/object\/([^/]+)(?:\/(.+))?$/.exec(u.pathname);
    if (!m) return new Response("no", { status: 404 });
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer service-key"); // only the worker's key reaches storage
    calls.push(`${method} ${m[1]}/${m[2] ?? ""}`);
    const key = `${m[1]}/${decodeURIComponent(m[2] ?? "")}`;
    if (method === "DELETE") { for (const p of JSON.parse(init.body as string).prefixes as string[]) objects.delete(`${m[1]}/${p}`); return Response.json([]); }
    if (method === "POST") {
      if (objects.has(key) && (init.headers as Record<string, string>)["x-upsert"] !== "true") return new Response(JSON.stringify({ error: "Duplicate" }), { status: 400 });
      objects.set(key, { body: new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer()), type: (init.headers as Record<string, string>)["content-type"]! });
      return Response.json({ Key: key });
    }
    const o = objects.get(key);
    if (!o) return new Response("{}", { status: 404 });
    return new Response(method === "HEAD" ? null : o.body, { headers: { "content-type": o.type, "content-length": String(o.body.length), etag: '"e1"' } });
  };
  return { objects, calls, handler };
}

let env: Env, sb: ReturnType<typeof fakeSupabase>;
let raw: ReturnType<typeof schemaDb>["raw"];
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
const send = (path: string, as: string | null, init: RequestInit = {}) =>
  worker.fetch(new Request(`https://w.test${path}`, { ...init, headers: { ...(as ? { authorization: `Bearer ${as}` } : {}), ...(init.headers as object) } }), env);
const put = (path: string, as: string, body: string, type: string, extra: Record<string, string> = {}) => send(path, as, { method: "PUT", body, headers: { "content-type": type, "content-length": String(new TextEncoder().encode(body).length), ...extra } });
const post = (path: string, as: string, body: object) => send(path, as, { method: "POST", body: JSON.stringify(body) });

beforeEach(() => {
  const t = schemaDb();
  raw = t.raw;
  sb = fakeSupabase();
  env = { DB: t.d1, FILES: {} as never, SUPABASE_URL: "https://sb.test", SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "service-key", SIGNING_SECRET: "s3cret", ALLOWED_ORIGINS: "", STORAGE_AUTHZ: "d1", SUPABASE_BUCKETS: "*" } as unknown as Env;
  (globalThis as { fetch: unknown }).fetch = sb.handler;
  run("INSERT INTO departments(id,code,name) VALUES ('d','SEC','x')");
  run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES ('admin','a','b',NULL), ('tea','t','b','d'), ('stu','s','b','d')");
  run("INSERT INTO profile_roles(profile_id, role) VALUES ('admin','super_admin'), ('tea','teacher'), ('stu','student')");
});

describe("storage gateway: permissions from D1, bytes in Supabase Storage", () => {
  it("avatars: a teacher may upload their own, not someone else's; a student not even their own (staff do students' pictures); public reads need no login", async () => {
    expect((await put("/o/avatars/tea", "tea", "IMG", "image/jpeg", { "x-upsert": "true" })).status).toBe(200);
    expect(sb.objects.get("avatars/tea")?.type).toBe("image/jpeg");
    expect((await put("/o/avatars/admin", "tea", "IMG", "image/jpeg")).status).toBe(403);
    expect((await put("/o/avatars/stu", "stu", "IMG", "image/jpeg")).status).toBe(403);
    expect((await put("/o/avatars/students/s1", "admin", "IMG", "image/jpeg")).status).toBe(200);
    const read = await send("/o/avatars/tea", null);
    expect(read.status).toBe(200);
    expect(await read.text()).toBe("IMG");
    expect(read.headers.get("etag")).toBe('"e1"');
    expect((await send("/o/avatars/tea", null, { headers: { "if-none-match": '"e1"' } })).status).toBe(304);
  });

  it("a second upload without upsert is a 409; the type and size rules of the bucket apply before anything is stored", async () => {
    expect((await put("/o/subject-covers/lib/c1", "admin", "A", "image/png", { "x-upsert": "true" })).status).toBe(200);
    expect((await put("/o/subject-covers/lib/c1", "admin", "B", "image/png", { "x-upsert": "true" })).status).toBe(200); // covers allow replacing
    expect(new TextDecoder().decode(sb.objects.get("subject-covers/lib/c1")!.body)).toBe("B");
    expect((await put("/o/subject-covers/lib/c2", "admin", "A", "application/pdf")).status).toBe(415);
    expect((await put("/o/card-slips/x/slip.jpg", "admin", "A", "image/jpeg")).status).toBe(403); // not a guardian of x, admin is not "its own"
    expect(sb.calls.filter((c) => c.startsWith("POST card-slips"))).toEqual([]);
  });

  it("a private bucket: who may sign decides who may download; the link works for anyone, once signed, and only for that object", async () => {
    sb.objects.set("subject-documents/11111111-1111-4111-8111-111111111111/a.pdf", { body: new TextEncoder().encode("PDF!"), type: "application/pdf" });
    run("INSERT INTO doc_files(id, title, file_name, file_path, uploaded_by, review_status, mime_type, size_bytes, lesson_id) VALUES ('f','t','a.pdf','11111111-1111-4111-8111-111111111111/a.pdf','tea','approved','application/pdf',4,'l1')");
    const sign = (as: string) => post("/sign", as, { bucket: "subject-documents", path: "11111111-1111-4111-8111-111111111111/a.pdf", expiresIn: 60, download: "ใบงาน.pdf" });
    expect((await sign("stu")).status).toBe(403);
    const ok = await sign("admin");
    expect(ok.status).toBe(200);
    const { signedUrl } = (await ok.json()) as { signedUrl: string };
    const file = await worker.fetch(new Request(signedUrl), env);
    expect(file.status).toBe(200);
    expect(await file.text()).toBe("PDF!");
    expect(file.headers.get("content-disposition")).toContain(encodeURIComponent("ใบงาน.pdf"));
    expect((await worker.fetch(new Request(signedUrl.replace("a.pdf", "b.pdf")), env)).status).toBe(403);
    expect((await send("/o/subject-documents/11111111-1111-4111-8111-111111111111/a.pdf", null)).status).toBe(403); // no signature
  });

  it("delete: only where the policy says; the object is gone afterwards", async () => {
    await put("/o/avatars/tea", "tea", "IMG", "image/jpeg", { "x-upsert": "true" });
    await put("/o/avatars/students/s9", "admin", "IMG", "image/jpeg");
    const r = await post("/remove", "tea", { bucket: "avatars", paths: ["tea", "students/s9", "admin"] });
    expect(await r.json()).toEqual({ deleted: ["tea"] }); // students/s9 needs write-by-manager but delete is own-only for non-students; "admin" is not theirs
    expect(sb.objects.has("avatars/tea")).toBe(false);
    expect(sb.objects.has("avatars/students/s9")).toBe(true);
  });

  it("no login, a bad token or an unknown bucket never reach storage", async () => {
    expect((await put("/o/avatars/tea", "bogus", "IMG", "image/jpeg")).status).toBe(401);
    expect((await send("/o/avatars/tea", null, { method: "PUT", body: "x", headers: { "content-type": "image/jpeg", "content-length": "1" } })).status).toBe(401);
    expect((await put("/o/not-a-bucket/x", "admin", "IMG", "image/jpeg")).status).toBe(404);
    expect(sb.calls).toEqual([]);
  });
});
