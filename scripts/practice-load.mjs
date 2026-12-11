#!/usr/bin/env node
// Load test of the student แบบฝึกหัด page (PracticeHome in src/routes/Practice.tsx) against an API worker bound to the SHADOW D1.
//   API_URL=https://<worker bound to helix-shadow> [FLOW=old|new|batch] node scripts/practice-load.mjs [students=500]
// FLOW=old is the page's former request waterfall (4 chained levels); FLOW=new (default) is three parallel selects + the three rpcs; FLOW=batch is the same selects in ONE /qb call.
// Takes N real shadow students (they have no password hashes), gives them a temporary hash, logs them all in at once, then every student
// loads the page in the same request waterfall the browser uses. Reports p50/p95/max per step and for the whole page, plus status codes.
// Afterwards the hashes, last_sign_in_at and sessions of those users are restored. Shadow only: refuses to run against D1_NAME=helix.
// The worker behind API_URL MUST be bound to the same D1 (the production worker is bound to `helix`, so every login would fail there).
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const API = process.env.API_URL?.replace(/\/$/, "");
if (!API) throw new Error("set API_URL (a worker bound to the shadow D1)");
const DB_NAME = process.env.D1_NAME ?? "helix-shadow";
if (DB_NAME === "helix") throw new Error("refusing to touch the production D1");
const want = Number(process.argv[2] ?? 500);
const worker = new URL("../worker", import.meta.url).pathname;
const bcrypt = createRequire(join(worker, "package.json"))("bcryptjs");
const cfg = process.env.WRANGLER_CONFIG ? ["--config", process.env.WRANGLER_CONFIG] : [];
const d1 = (arg) => execFileSync("npx", ["wrangler", "d1", "execute", DB_NAME, ...cfg, "--remote", "-y", ...arg], { cwd: worker, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20 }).toString();
const q = (sql) => JSON.parse(d1(["--json", "--command", sql])).flatMap((r) => r.results ?? []);
const lit = (s) => (s == null ? "NULL" : `'${String(s).replace(/'/g, "''")}'`);
const pct = (a, p) => a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];
const stats = (ms) => { const a = [...ms].sort((x, y) => x - y); return a.length ? `p50 ${pct(a, 50)}  p95 ${pct(a, 95)}  max ${a.at(-1)} ms` : "-"; };

// Students in a room that has subjects this year (the others load an empty page, which is not the load worth measuring) and no password yet (so restoring NULL is exact).
const rows = q(`SELECT u.id AS uid, u.email, u.last_sign_in_at AS lsi, s.id AS sid FROM students s JOIN users u ON u.id = s.profile_id
  WHERE u.password_hash IS NULL AND EXISTS (SELECT 1 FROM student_classroom_enrollments e JOIN teaching_assignments a ON a.classroom_id = e.classroom_id AND a.academic_year = e.academic_year WHERE e.student_id = s.id) GROUP BY s.id LIMIT ${Math.max(1, Math.floor(want))}`);
if (rows.length === 0) throw new Error("no usable students in " + DB_NAME);
if (rows.length < want) console.log(`only ${rows.length} usable students (asked ${want})`);
const password = "load-" + Math.random().toString(36).slice(2, 10);
const hash = bcrypt.hashSync(password, 10);

// ---- the page's requests (shapes follow src/hooks/usePractice.ts, usePracticeScore.ts, useExams.ts)
const sel = (token, req) => post("/q", token, { filters: [], ors: [], order: [], ...req });
const rpc = (token, name) => post(`/rpc/${name}`, token, {});
async function post(path, token, body) {
  const t = performance.now();
  try {
    const r = await fetch(API + path, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => null);
    const err = j?.error ?? (r.ok ? null : { message: "http " + r.status });
    const q = /query;dur=(\d+)/.exec(r.headers.get("server-timing") ?? "")?.[1]; // time the worker spent waiting for D1 (only /q reports it)
    return { ms: Math.round(performance.now() - t), q: q == null ? null : Number(q), status: r.status, data: j?.data ?? null, err: err ? String(err.message ?? err.code ?? "error").slice(0, 80) : null };
  } catch (e) { return { ms: Math.round(performance.now() - t), status: 0, data: null, err: String(e.cause?.code ?? e.message) }; }
}

const samples = {}; // step -> [{ms, status, err}]
const note = (step, r) => { (samples[step] ??= []).push(r); return r; };

async function login(email) {
  const t = performance.now();
  try {
    const r = await fetch(`${API}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
    const j = await r.json().catch(() => null);
    return { ms: Math.round(performance.now() - t), status: r.status, err: r.ok ? null : String(j?.error?.code ?? "http " + r.status), token: j?.access_token ?? null };
  } catch (e) { return { ms: Math.round(performance.now() - t), status: 0, err: String(e.cause?.code ?? e.message), token: null }; }
}

/** One student opening the page: the same waterfall as PracticeHome. Returns total ms to "page ready", or null if a step failed. */
async function page(token, studentId) {
  const t0 = performance.now();
  const ok = (r) => r.status === 200 && !r.err;
  const enr = note("1 classroom", await sel(token, { table: "student_classroom_enrollments", columns: ["classroom_id", "academic_year", "created_at"], filters: [{ col: "student_id", op: "eq", val: studentId }], order: [{ col: "created_at", asc: false }], limit: 1 }));
  const room = enr.data?.[0];
  if (!ok(enr) || !room) return null;
  const ta = (columns, extra = []) => sel(token, { table: "teaching_assignments", columns, filters: [{ col: "classroom_id", op: "eq", val: room.classroom_id }, { col: "academic_year", op: "eq", val: room.academic_year }, ...extra] });
  const [subj, links] = await Promise.all([ta(["subject_id"]).then((r) => note("2 subjects taught", r)), ta(["subject_id", "plan_group_id"], [{ col: "plan_group_id", op: "is", val: null, neg: true }]).then((r) => note("2 subject links", r))]);
  if (!ok(subj) || !ok(links)) return null;
  const subjectIds = [...new Set((subj.data ?? []).map((x) => x.subject_id))];
  if (subjectIds.length === 0) return Math.round(performance.now() - t0);
  const [, sets] = await Promise.all([
    sel(token, { table: "subjects", columns: "*", filters: [{ col: "id", op: "in", val: subjectIds }] }).then((r) => note("3 subjects", r)),
    sel(token, { table: "practice_sets", columns: "*", filters: [{ col: "is_teacher_curated", op: "eq", val: true }], ors: [[{ col: "subject_id", op: "in", val: subjectIds }, { col: "subject_id", op: "is", val: null }]], order: [{ col: "created_at", asc: false }] }).then((r) => note("3 practice_sets (RLS)", r)),
    rpc(token, "practice_score_mine").then((r) => note("3 rpc score_mine", r)),
    rpc(token, "practice_lesson_hidden_mine").then((r) => note("3 rpc lesson_hidden", r)),
    rpc(token, "practice_topic_hidden_mine").then((r) => note("3 rpc topic_hidden", r)),
  ]);
  if (!ok(sets)) return null;
  const topicIds = [...new Set((sets.data ?? []).map((s) => s.topic_id).filter(Boolean))];
  const setIds = (sets.data ?? []).map((s) => s.id);
  const fin = [];
  if (topicIds.length) {
    fin.push(
      sel(token, { table: "plan_topics", columns: ["id", "name", "sort_order"], filters: [{ col: "id", op: "in", val: topicIds }], embeds: [{ alias: "plan_lessons", table: "plan_lessons", columns: ["id", "name", "sort_order", "subject_id"], embeds: [{ alias: "plan_subjects", table: "plan_subjects", columns: ["name"] }, { alias: "plan_lesson_subjects", table: "plan_lesson_subjects", columns: ["subject_id"] }] }] }).then((r) => note("4 plan_topics", r)),
      sel(token, { table: "practice_sets", columns: ["id", "topic_id"], filters: [{ col: "topic_id", op: "in", val: topicIds }, { col: "is_teacher_curated", op: "eq", val: true }], embeds: [{ alias: "practice_set_questions", table: "practice_set_questions", columns: "count" }] }).then((r) => note("4 question counts", r)),
    );
  }
  if (setIds.length) fin.push(sel(token, { table: "practice_attempts", columns: ["set_id"], filters: [{ col: "student_id", op: "eq", val: studentId }, { col: "status", op: "eq", val: "submitted" }, { col: "set_id", op: "in", val: setIds }] }).then((r) => note("4 tried sets", r)));
  const done = await Promise.all(fin);
  return done.every(ok) ? Math.round(performance.now() - t0) : null;
}

/** What PracticeHome does now: three selects (room, sets with topics+counts, tried) and the three rpcs, all at once. Total = the slowest of the selects. */
async function pageNew(token, studentId) {
  const ok = (r) => r.status === 200 && !r.err;
  const lessons = { alias: "plan_lessons", table: "plan_lessons", columns: ["id", "name", "sort_order", "subject_id"], embeds: [{ alias: "plan_subjects", table: "plan_subjects", columns: ["name"] }, { alias: "plan_lesson_subjects", table: "plan_lesson_subjects", columns: ["subject_id"] }] };
  const t0 = performance.now();
  const [room, sets, tried] = await Promise.all([
    sel(token, { table: "student_classroom_enrollments", columns: ["classroom_id", "academic_year"], filters: [{ col: "student_id", op: "eq", val: studentId }], order: [{ col: "created_at", asc: false }], limit: 1, embeds: [{ alias: "classrooms", table: "classrooms", columns: [], embeds: [{ alias: "teaching_assignments", table: "teaching_assignments", columns: ["academic_year", "subject_id", "plan_group_id"], embeds: [{ alias: "subjects", table: "subjects", columns: "*" }] }] }] }).then((r) => note("A room (1 request)", r)),
    sel(token, { table: "practice_sets", columns: "*", filters: [{ col: "is_teacher_curated", op: "eq", val: true }], order: [{ col: "created_at", asc: false }], embeds: [{ alias: "practice_set_questions", table: "practice_set_questions", columns: "count" }, { alias: "topic", table: "plan_topics", columns: ["id", "name", "sort_order"], embeds: [lessons] }] }).then((r) => note("A sets+topics+counts", r)),
    sel(token, { table: "practice_attempts", columns: ["set_id"], filters: [{ col: "student_id", op: "eq", val: studentId }, { col: "status", op: "eq", val: "submitted" }] }).then((r) => note("A tried sets", r)),
    rpc(token, "practice_score_mine").then((r) => note("A rpc score_mine", r)),
    rpc(token, "practice_lesson_hidden_mine").then((r) => note("A rpc lesson_hidden", r)),
    rpc(token, "practice_topic_hidden_mine").then((r) => note("A rpc topic_hidden", r)),
  ]);
  return [room, sets, tried].every(ok) ? Math.round(performance.now() - t0) : null;
}

/** What PracticeHome does with /qb: the three selects in one request (one D1 call) and the three rpcs. */
async function pageBatch(token, studentId) {
  const lessons = { alias: "plan_lessons", table: "plan_lessons", columns: ["id", "name", "sort_order", "subject_id"], embeds: [{ alias: "plan_subjects", table: "plan_subjects", columns: ["name"] }, { alias: "plan_lesson_subjects", table: "plan_lesson_subjects", columns: ["subject_id"] }] };
  const queries = [
    { table: "student_classroom_enrollments", columns: ["classroom_id", "academic_year"], filters: [{ col: "student_id", op: "eq", val: studentId }], ors: [], order: [{ col: "created_at", asc: false }], limit: 1, embeds: [{ alias: "classrooms", table: "classrooms", columns: [], embeds: [{ alias: "teaching_assignments", table: "teaching_assignments", columns: ["academic_year", "subject_id", "plan_group_id"], embeds: [{ alias: "subjects", table: "subjects", columns: "*" }] }] }] },
    { table: "practice_sets", columns: "*", filters: [{ col: "is_teacher_curated", op: "eq", val: true }], ors: [], order: [{ col: "created_at", asc: false }], embeds: [{ alias: "practice_set_questions", table: "practice_set_questions", columns: "count" }, { alias: "topic", table: "plan_topics", columns: ["id", "name", "sort_order"], embeds: [lessons] }] },
    { table: "practice_attempts", columns: ["set_id"], filters: [{ col: "student_id", op: "eq", val: studentId }, { col: "status", op: "eq", val: "submitted" }], ors: [], order: [] },
  ];
  const t0 = performance.now();
  const [sels] = await Promise.all([
    post("/qb", token, { queries }).then((r) => note("B /qb (3 selects, 1 call)", r)),
    rpc(token, "practice_score_mine").then((r) => note("B rpc score_mine", r)),
    rpc(token, "practice_lesson_hidden_mine").then((r) => note("B rpc lesson_hidden", r)),
    rpc(token, "practice_topic_hidden_mine").then((r) => note("B rpc topic_hidden", r)),
  ]);
  return sels.status === 200 && !sels.err ? Math.round(performance.now() - t0) : null;
}


const dir = mkdtempSync(join(tmpdir(), "practiceload-"));
const sqlFile = (name, text) => { const f = join(dir, name); writeFileSync(f, text); return f; };
const uidList = rows.map((r) => lit(r.uid)).join(",");
try {
  d1(["--file", sqlFile("seed.sql", rows.map((r) => `UPDATE users SET password_hash = ${lit(hash)} WHERE id = ${lit(r.uid)};`).join("\n"))]);
  console.log(`${rows.length} real shadow students given a temporary password (${DB_NAME})`);

  const t0 = performance.now();
  const logins = await Promise.all(rows.map((r) => login(r.email)));
  const by = {};
  for (const l of logins) { const k = `${l.status}${l.err ? " " + l.err : ""}`; by[k] = (by[k] ?? 0) + 1; }
  console.log(`login x${rows.length} at once: ${Math.round(performance.now() - t0)} ms total | ${stats(logins.map((l) => l.ms))} | ${JSON.stringify(by)}`);
  const live = rows.map((r, i) => ({ ...r, token: logins[i].token })).filter((r) => r.token);
  if (live.length === 0) throw new Error("no login succeeded: is API_URL a worker bound to " + DB_NAME + "?");

  const t1 = performance.now();
  const totals = await Promise.all(live.map((r) => ({ old: page, batch: pageBatch }[process.env.FLOW] ?? pageNew)(r.token, r.sid)));
  const wall = Math.round(performance.now() - t1);
  const okTotals = totals.filter((x) => x != null);
  console.log(`\npage load (${process.env.FLOW ?? "new"} flow) x${live.length} at once: ${wall} ms wall | ${okTotals.length} completed, ${totals.length - okTotals.length} failed`);
  console.log(`whole page (waterfall)      ${stats(okTotals)}`);
  for (const step of Object.keys(samples).sort()) {
    const s = samples[step], codes = {};
    for (const r of s) { const k = `${r.status}${r.err ? " " + r.err : ""}`; codes[k] = (codes[k] ?? 0) + 1; }
    const dq = s.filter((r) => r.q != null).map((r) => r.q);
    console.log(`${step.padEnd(27)} ${stats(s.map((r) => r.ms))} | ${JSON.stringify(codes)}${dq.length ? " | in D1: " + stats(dq) : ""}`);
  }
  const allQ = Object.values(samples).flat().filter((r) => r.q != null).map((r) => r.q);
  console.log(`D1 wait over all ${allQ.length} /q requests: ${stats(allQ)}`);
} finally {
  try {
    d1(["--file", sqlFile("restore.sql", [
      `DELETE FROM sessions WHERE user_id IN (${uidList});`,
      ...rows.map((r) => `UPDATE users SET password_hash = NULL, last_sign_in_at = ${lit(r.lsi)} WHERE id = ${lit(r.uid)};`),
    ].join("\n"))]);
    console.log("\npasswords, last_sign_in_at and sessions restored");
  } catch { console.log("\nCLEANUP FAILED: set password_hash = NULL and delete sessions for these users in " + DB_NAME + ":\n" + rows.map((r) => r.uid).join(" ")); }
  rmSync(dir, { recursive: true, force: true });
}
