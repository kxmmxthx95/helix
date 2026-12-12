#!/usr/bin/env node
// How long the student แบบฝึกหัด page's requests take for ONE real account, and how long the worker waited for D1 (Server-Timing `query;dur`).
//   LOGIN_ID=<student code> PASSWORD=… [API_URL=https://helix-files.adah.workers.dev] node scripts/practice-timing.mjs [rounds=5]
// Read-only apart from the login itself (it adds a session row and sets last_sign_in_at, as any login does); the session is closed at the end.
// One user is not a burst: run it while a class has the page open (or once quietly for the baseline) and compare. Nothing is written to the account's data.
// The password is read from the environment and never printed. Use a test student account.
const API = (process.env.API_URL ?? "https://helix-files.adah.workers.dev").replace(/\/$/, "");
const { LOGIN_ID, PASSWORD } = process.env;
if (!LOGIN_ID || !PASSWORD) throw new Error("set LOGIN_ID and PASSWORD (a student account)");
const rounds = Number(process.argv[2] ?? 5);

const post = async (path, body, token) => {
  const t = performance.now();
  const r = await fetch(API + path, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => null);
  return { status: r.status, ms: Math.round(performance.now() - t), q: /query;dur=(\d+)/.exec(r.headers.get("server-timing") ?? "")?.[1], json: j };
};
const sel = (token, q) => post("/q", { filters: [], ors: [], order: [], ...q }, token);
const pct = (a, p) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor((p / 100) * a.length))];

const login = await post("/auth/login", { loginId: LOGIN_ID, password: PASSWORD, studentOnly: true });
const token = login.json?.access_token;
if (!token) throw new Error(`login failed (${login.status}): ${login.json?.error?.code ?? "no token"}`);
try {
  const uid = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).sub;
  const me = await sel(token, { table: "students", columns: ["id"], filters: [{ col: "profile_id", op: "eq", val: uid }] });
  const studentId = me.json?.data?.[0]?.id;
  if (!studentId) throw new Error("this account is not a student: the page needs one");

  // The page's requests (src/lib/practiceHome.ts and the three score rpcs), as the browser sends them.
  const lessons = { alias: "plan_lessons", table: "plan_lessons", columns: ["id", "name", "sort_order", "subject_id"], embeds: [{ alias: "plan_subjects", table: "plan_subjects", columns: ["name"] }, { alias: "plan_lesson_subjects", table: "plan_lesson_subjects", columns: ["subject_id"] }] };
  const queries = [
    { table: "student_classroom_enrollments", columns: ["classroom_id", "academic_year"], filters: [{ col: "student_id", op: "eq", val: studentId }], ors: [], order: [{ col: "created_at", asc: false }], limit: 1, embeds: [{ alias: "classrooms", table: "classrooms", columns: [], embeds: [{ alias: "teaching_assignments", table: "teaching_assignments", columns: ["academic_year", "subject_id", "plan_group_id"], embeds: [{ alias: "subjects", table: "subjects", columns: ["id", "code", "name_th", "learning_area_id", "cover_path", "cover_focus_x", "cover_focus_y", "updated_at"] }] }] }] },
    { table: "practice_sets", columns: "*", filters: [{ col: "is_teacher_curated", op: "eq", val: true }], ors: [], order: [{ col: "created_at", asc: false }], embeds: [{ alias: "practice_set_questions", table: "practice_set_questions", columns: "count" }, { alias: "topic", table: "plan_topics", columns: ["id", "name", "sort_order"], embeds: [lessons] }] },
    { table: "practice_attempts", columns: ["set_id"], filters: [{ col: "student_id", op: "eq", val: studentId }, { col: "status", op: "eq", val: "submitted" }], ors: [], order: [] },
  ];
  const steps = { "/qb (3 selects, 1 D1 call)": [], "rpc score_mine": [], "rpc lesson_hidden": [], "rpc topic_hidden": [] };
  const inD1 = [], pages = [];
  let bytes = 0;
  for (let i = 0; i < rounds; i++) {
    const t0 = performance.now();
    const [b, s, l, tp] = await Promise.all([post("/qb", { queries }, token), post("/rpc/practice_score_mine", {}, token), post("/rpc/practice_lesson_hidden_mine", {}, token), post("/rpc/practice_topic_hidden_mine", {}, token)]);
    pages.push(Math.round(performance.now() - t0));
    for (const [k, r] of Object.entries({ "/qb (3 selects, 1 D1 call)": b, "rpc score_mine": s, "rpc lesson_hidden": l, "rpc topic_hidden": tp })) {
      if (r.status !== 200) throw new Error(`${k} answered ${r.status}`);
      steps[k].push(r.ms);
    }
    inD1.push(Number(b.q));
    bytes = JSON.stringify(b.json).length;
  }
  const row = (name, a) => console.log(`${name.padEnd(28)} p50 ${pct(a, 50)}  max ${Math.max(...a)} ms`);
  console.log(`${rounds} rounds, API ${API}`);
  row("whole page (all 4 at once)", pages);
  for (const [k, a] of Object.entries(steps)) row(k, a);
  row("/qb waited in D1", inD1);
  console.log(`/qb response ${bytes} bytes`);
  console.log("Server-Timing is only sent by /qb and /q; the rpcs show total time only.");
} finally {
  await post("/auth/logout", { scope: "local" }, token); // close the session this run opened
}
