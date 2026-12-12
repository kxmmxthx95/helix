#!/usr/bin/env node
// Load test of the student สอบออนไลน์ (TakeExam / AttemptRunner in src/routes/Exams.tsx) against an API worker bound to the SHADOW D1.
//   API_URL=https://<worker bound to helix-shadow> node scripts/exam-load.mjs [students=600]
// Builds a throwaway exam room (LOADTEST) targeted at every shadow class that has students (a temporary teaching assignment where a class has
// none), gives those real shadow students a temporary password, logs them all in at once, then runs three bursts, every student at once:
//   start  = open the exam page: start_exam_attempt, then claim + paper with saved answers (what the app does); RAMP_MS spreads arrivals
//   save   = the about-once-a-minute answer sync; SPREAD_MS spreads it (and the submit) like the app's jitter
//   submit = the deadline submit, with the gradebook on (one column per class must come out)
// Afterwards everything it made is deleted and the users' hashes, last_sign_in_at and sessions are restored. Shadow only.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const API = process.env.API_URL?.replace(/\/$/, "");
if (!API) throw new Error("set API_URL (a worker bound to the shadow D1)");
const DB_NAME = process.env.D1_NAME ?? "helix-shadow";
if (DB_NAME === "helix") throw new Error("refusing to touch the production D1");
const want = Number(process.argv[2] ?? 600);
const QUESTIONS = 30;
const RAMP = Number(process.env.RAMP_MS ?? 0); // students arrive over this many ms (0 = all in the same instant)
const SPREAD = Number(process.env.SPREAD_MS ?? 0); // save / submit spread (the app: 15 s for the deadline submit)
const worker = new URL("../worker", import.meta.url).pathname;
const bcrypt = createRequire(join(worker, "package.json"))("bcryptjs");
const d1 = (arg) => {
  try { return execFileSync("npx", ["wrangler", "d1", "execute", DB_NAME, "--remote", "-y", ...arg], { cwd: worker, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20 }).toString(); }
  catch (e) { throw new Error(`wrangler d1 failed: ${String(e.stderr ?? "").replace(/\x1b\[[0-9;]*m/g, "").slice(-600)} ${String(e.stdout ?? "").slice(-600)}`); }
};
const q = (sql) => JSON.parse(d1(["--json", "--command", sql])).flatMap((r) => r.results ?? []);
const lit = (s) => (s == null ? "NULL" : `'${String(s).replace(/'/g, "''")}'`);
const pct = (a, p) => a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];
const stats = (ms) => { const a = [...ms].sort((x, y) => x - y); return a.length ? `p50 ${pct(a, 50)}  p95 ${pct(a, 95)}  max ${a.at(-1)} ms` : "-"; };
const dir = mkdtempSync(join(tmpdir(), "examload-"));
const sqlFile = (name, text) => { const f = join(dir, name); writeFileSync(f, text); return f; };

const S = "loadtest-session";
const rows = q(`SELECT u.id AS uid, u.email, u.last_sign_in_at AS lsi, s.id AS sid, e.classroom_id AS room, e.academic_year AS year FROM students s JOIN users u ON u.id = s.profile_id
  JOIN student_classroom_enrollments e ON e.student_id = s.id AND e.created_at = (SELECT MAX(created_at) FROM student_classroom_enrollments WHERE student_id = s.id)
  WHERE u.password_hash IS NULL GROUP BY s.id LIMIT ${Math.max(1, Math.floor(want))}`);
if (rows.length < want) console.log(`only ${rows.length} usable students (asked ${want})`);
const rooms = [...new Map(rows.map((r) => [`${r.room}|${r.year}`, { room: r.room, year: r.year }])).values()];
const teacher = q(`SELECT profile_id AS id FROM profile_roles WHERE role = 'teacher' LIMIT 1`)[0].id;
const subject = q(`SELECT id FROM subjects LIMIT 1`)[0].id;
const qs = q(`SELECT id FROM exam_questions q WHERE question_type = 'multiple_choice' AND EXISTS (SELECT 1 FROM exam_question_choices c WHERE c.question_id = q.id AND c.is_correct) ORDER BY random() LIMIT ${QUESTIONS}`).map((r) => r.id);

// one teaching assignment per class (an existing one, else a temporary LOADTEST one), one approved topic set per assignment
const existing = new Map(q(`SELECT classroom_id || '|' || academic_year AS k, MIN(id) AS id, MIN(subject_id) AS subject FROM teaching_assignments GROUP BY 1`).map((r) => [r.k, r]));
const tas = rooms.map((r, i) => {
  const e = existing.get(`${r.room}|${r.year}`);
  return e ? { id: e.id, subject: e.subject, temp: false } : { id: `loadtest-ta-${i}`, subject, temp: true, ...r };
});
const setup = [
  "UPDATE _ctx SET fixing = 1;", // seed rows directly, as the tests do (no validation triggers)
  ...tas.filter((t) => t.temp).map((t) => `INSERT INTO teaching_assignments (id, subject_id, classroom_id, academic_year, periods_per_week) VALUES (${lit(t.id)}, ${lit(t.subject)}, ${lit(t.room)}, ${t.year}, 1);`),
  ...tas.map((t, i) => `INSERT INTO exam_topic_sets (id, teacher_id, subject_id, approval_status, teaching_assignment_id) VALUES ('loadtest-ts-${i}', ${lit(teacher)}, ${lit(t.subject)}, 'approved', ${lit(t.id)});`),
  `INSERT INTO exam_sessions (id, subject_id, teacher_id, title, opens_at, closes_at, duration_minutes, max_attempts, shuffle_questions, shuffle_choices, sync_to_gradebook, strict_mode, is_enabled, topic_set_id)
     VALUES ('${S}', ${lit(tas[0].subject)}, ${lit(teacher)}, 'LOADTEST', strftime('%Y-%m-%dT%H:%M:%fZ','now','-5 minutes'), strftime('%Y-%m-%dT%H:%M:%fZ','now','+2 hours'), 90, 1, 1, 1, 1, 0, 1, 'loadtest-ts-0');`,
  ...tas.map((t, i) => `INSERT INTO exam_session_targets (session_id, teaching_assignment_id) VALUES ('${S}', ${lit(t.id)});\nINSERT INTO exam_session_sets (session_id, topic_set_id, subject_id) VALUES ('${S}', 'loadtest-ts-${i}', ${lit(t.subject)});`),
  ...qs.map((id, i) => `INSERT INTO exam_session_questions (session_id, question_id, position, points) VALUES ('${S}', ${lit(id)}, ${i + 1}, 1);`),
  "UPDATE _ctx SET fixing = 1;",
  "UPDATE exam_topic_sets SET approval_status = 'approved' WHERE id LIKE 'loadtest-ts-%';", // an insert trigger makes them drafts
  "UPDATE _ctx SET fixing = 0;",
].join("\n").replace(/\nINSERT/g, "\nUPDATE _ctx SET fixing = 1;\nINSERT"); // the field-setting triggers reset fixing after each row they fix
const cleanup = [
  "UPDATE _ctx SET fixing = 1;",
  `DELETE FROM student_item_scores WHERE score_item_id IN (SELECT gradebook_item_id FROM exam_session_sets WHERE session_id = '${S}');`,
  `DELETE FROM score_items WHERE id IN (SELECT gradebook_item_id FROM exam_session_sets WHERE session_id = '${S}') OR label = 'LOADTEST';`,
  `DELETE FROM exam_attempt_answers WHERE attempt_id IN (SELECT id FROM exam_attempts WHERE session_id = '${S}');`,
  `DELETE FROM exam_attempt_events WHERE attempt_id IN (SELECT id FROM exam_attempts WHERE session_id = '${S}');`,
  `DELETE FROM exam_security_events WHERE session_id = '${S}';`,
  `DELETE FROM exam_attempts WHERE session_id = '${S}';`,
  `DELETE FROM exam_session_questions WHERE session_id = '${S}';`,
  `DELETE FROM exam_session_sets WHERE session_id = '${S}';`,
  `DELETE FROM exam_session_targets WHERE session_id = '${S}';`,
  `DELETE FROM exam_code_state WHERE session_id = '${S}';`,
  `DELETE FROM exam_session_codes WHERE session_id = '${S}';`,
  `DELETE FROM exam_sessions WHERE id = '${S}';`,
  `DELETE FROM exam_topic_sets WHERE id LIKE 'loadtest-ts-%';`,
  `DELETE FROM teaching_assignments WHERE id LIKE 'loadtest-ta-%';`,
  "UPDATE _ctx SET fixing = 0;",
].join("\n").replace(/\nDELETE/g, "\nUPDATE _ctx SET fixing = 1;\nDELETE");

const password = "load-" + Math.random().toString(36).slice(2, 10);
const hash = bcrypt.hashSync(password, 10);

async function post(path, token, body) {
  const t = performance.now();
  try {
    const r = await fetch(API + path, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => null);
    const err = j?.error ?? (r.ok ? null : { message: "http " + r.status });
    const dur = /(?:rpc|query);dur=(\d+)/.exec(r.headers.get("server-timing") ?? "")?.[1];
    return { ms: Math.round(performance.now() - t), w: dur == null ? null : Number(dur), status: r.status, data: j?.data ?? null, err: err ? String(err.message ?? err.code ?? "error").slice(0, 80) : null };
  } catch (e) { return { ms: Math.round(performance.now() - t), status: 0, data: null, err: String(e.cause?.code ?? e.message) }; }
}
const sel = (token, req) => post("/q", token, { filters: [], ors: [], order: [], ...req });
const rpc = (token, name, args) => post(`/rpc/${name}`, token, args);
const samples = {};
const note = (step, r) => { (samples[step] ??= []).push(r); return r; };
const ok = (r) => r.status === 200 && !r.err;

async function login(email) {
  const t = performance.now();
  try {
    const r = await fetch(`${API}/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
    const j = await r.json().catch(() => null);
    return { ms: Math.round(performance.now() - t), status: r.status, err: r.ok ? null : String(j?.error?.code ?? "http " + r.status), token: j?.access_token ?? null };
  } catch (e) { return { ms: Math.round(performance.now() - t), status: 0, err: String(e.cause?.code ?? e.message), token: null }; }
}

/** TakeExam + AttemptGuard + AttemptRunner mounting (what the app does): start, then claim + paper (with saved answers). */
async function open(st) {
  if (RAMP) await new Promise((r) => setTimeout(r, Math.random() * RAMP));
  const t0 = performance.now();
  const start = note("2 start_exam_attempt", await rpc(st.token, "start_exam_attempt", { p_session_id: S }));
  if (!ok(start) || start.data?.refused) return null;
  const a = start.data;
  const [claim, paper] = await Promise.all([
    rpc(st.token, "claim_exam_attempt", { p_attempt_id: a.id }).then((r) => note("3 claim", r)),
    rpc(st.token, "exam_attempt_paper", { p_attempt_id: a.id }).then((r) => note("3 paper (+ saved answers)", r)),
  ]);
  if (![claim, paper].every(ok)) return null;
  st.attempt = a.id;
  const choices = new Map();
  for (const c of paper.data.choices) choices.set(c.question_id, [...(choices.get(c.question_id) ?? []), c.id]);
  st.answers = paper.data.questions.map((x) => { const cs = choices.get(x.id) ?? []; return { question_id: x.id, choice_id: cs[Math.floor(Math.random() * cs.length)] ?? null, short_answer: null }; });
  return Math.round(performance.now() - t0);
}

/** Like the app: each request may be spread over SPREAD ms (sync / deadline jitter); a failed submit retries 3 times with backoff. */
async function spread(fn) { if (SPREAD) await new Promise((r) => setTimeout(r, Math.random() * SPREAD)); return fn(); }
let retries = 0;
async function withRetry(fn) {
  let r = await fn();
  for (let n = 0; n < 3 && !ok(r); n++) { retries++; await new Promise((res) => setTimeout(res, 2000 * 2 ** n + Math.random() * 3000)); r = await fn(); }
  return r;
}

function report(title, totals, wall) {
  const good = totals.filter((x) => x != null);
  console.log(`\n${title}: ${wall} ms wall | ${good.length} ok, ${totals.length - good.length} failed | per student ${stats(good)}`);
}
function steps(prefix) {
  for (const step of Object.keys(samples).filter((k) => k.startsWith(prefix)).sort()) {
    const s = samples[step], codes = {};
    for (const r of s) { const k = `${r.status}${r.err ? " " + r.err : ""}`; codes[k] = (codes[k] ?? 0) + 1; }
    const w = s.filter((r) => r.w != null).map((r) => r.w);
    console.log(`  ${step.padEnd(28)} ${stats(s.map((r) => r.ms))} | ${JSON.stringify(codes)}${w.length ? " | in worker: " + stats(w) : ""}`);
  }
}

const uidList = rows.map((r) => lit(r.uid)).join(",");
try {
  d1(["--file", sqlFile("setup.sql", setup)]);
  console.log(`LOADTEST room: ${tas.length} classes (${tas.filter((t) => t.temp).length} temporary assignments), ${qs.length} questions, gradebook on`);
  d1(["--file", sqlFile("seed.sql", rows.map((r) => `UPDATE users SET password_hash = ${lit(hash)} WHERE id = ${lit(r.uid)};`).join("\n"))]);

  let t = performance.now();
  const logins = await Promise.all(rows.map((r) => login(r.email)));
  const by = {};
  for (const l of logins) { const k = `${l.status}${l.err ? " " + l.err : ""}`; by[k] = (by[k] ?? 0) + 1; }
  console.log(`login x${rows.length}: ${Math.round(performance.now() - t)} ms | ${stats(logins.map((l) => l.ms))} | ${JSON.stringify(by)}`);
  const live = rows.map((r, i) => ({ ...r, token: logins[i].token })).filter((r) => r.token);

  t = performance.now();
  const opened = await Promise.all(live.map(open));
  report(`START x${live.length} over ${RAMP} ms (open the exam page)`, opened, Math.round(performance.now() - t));
  steps("2 "); steps("3 ");
  const inExam = live.filter((s) => s.attempt);

  t = performance.now();
  const saved = await Promise.all(inExam.map((s) => spread(() => rpc(s.token, "save_exam_answers", { p_attempt_id: s.attempt, p_answers: s.answers.slice(0, QUESTIONS / 2) })).then((r) => note("4 save_exam_answers", r))));
  report(`SAVE burst x${inExam.length} (minute sync, spread ${SPREAD} ms)`, saved.map((r) => (ok(r) ? r.ms : null)), Math.round(performance.now() - t));
  steps("4 ");

  t = performance.now();
  const sent = await Promise.all(inExam.map((s) => spread(() => withRetry(() => rpc(s.token, "submit_exam_attempt", { p_attempt_id: s.attempt, p_answers: s.answers }))).then((r) => note("5 submit_exam_attempt (after retries)", r))));
  console.log(`  submit retries: ${retries}`);
  report(`SUBMIT burst x${inExam.length} (deadline, spread ${SPREAD} ms, retries, gradebook on)`, sent.map((r) => (ok(r) ? r.ms : null)), Math.round(performance.now() - t));
  steps("5 ");

  const [chk] = q(`SELECT (SELECT COUNT(*) FROM exam_attempts WHERE session_id = '${S}' AND status = 'submitted') AS submitted,
    (SELECT COUNT(*) FROM exam_attempts WHERE session_id = '${S}') AS attempts,
    (SELECT COUNT(DISTINCT gradebook_item_id) FROM exam_session_sets WHERE session_id = '${S}') AS columns,
    (SELECT COUNT(*) FROM score_items WHERE label = 'LOADTEST') AS score_items,
    (SELECT COUNT(*) FROM (SELECT teaching_assignment_id FROM score_items WHERE label = 'LOADTEST' GROUP BY 1 HAVING COUNT(*) > 1)) AS classes_with_two_columns,
    (SELECT COUNT(*) FROM score_items si WHERE label = 'LOADTEST' AND mirror_key IS NOT NULL AND id NOT IN (SELECT gradebook_item_id FROM exam_session_sets WHERE session_id = '${S}' AND gradebook_item_id IS NOT NULL)) AS not_linked_mirrors,
    (SELECT COUNT(*) FROM score_items si WHERE label = 'LOADTEST' AND id NOT IN (SELECT gradebook_item_id FROM exam_session_sets WHERE session_id = '${S}' AND gradebook_item_id IS NOT NULL)) AS not_linked,
    (SELECT COUNT(*) FROM student_item_scores WHERE score_item_id IN (SELECT gradebook_item_id FROM exam_session_sets WHERE session_id = '${S}')) AS scores`);
  console.log(`\ncheck: ${JSON.stringify(chk)} (classes ${tas.length}; score_items must equal columns: no duplicate column per class; a class whose term is not open gets none)`);
} finally {
  try {
    d1(["--file", sqlFile("cleanup.sql", cleanup)]);
    d1(["--file", sqlFile("restore.sql", [
      `DELETE FROM sessions WHERE user_id IN (${uidList});`,
      ...rows.map((r) => `UPDATE users SET password_hash = NULL, last_sign_in_at = ${lit(r.lsi)} WHERE id = ${lit(r.uid)};`),
    ].join("\n"))]);
    console.log("\nLOADTEST rows deleted; passwords, last_sign_in_at and sessions restored");
  } catch (e) { console.log("\nCLEANUP FAILED (" + e.message.slice(0, 200) + "): run the cleanup by hand in " + DB_NAME + "; users: " + rows.map((r) => r.uid).join(" ")); }
  rmSync(dir, { recursive: true, force: true });
}
