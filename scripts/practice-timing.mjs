#!/usr/bin/env node
// How long the student แบบฝึกหัด page's requests take for ONE real account, and how long the worker spent in each (Server-Timing `rpc;dur` / `query;dur`).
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
  return { status: r.status, ms: Math.round(performance.now() - t), q: /(?:query|rpc);dur=(\d+)/.exec(r.headers.get("server-timing") ?? "")?.[1], json: j };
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

  // The page's requests (practice_home and the three score rpcs), as the browser sends them.
  const steps = { "rpc practice_home": [], "rpc score_mine": [], "rpc lesson_hidden": [], "rpc topic_hidden": [] };
  const inWorker = [], pages = [];
  let bytes = 0;
  for (let i = 0; i < rounds; i++) {
    const t0 = performance.now();
    const rs = await Promise.all([post("/rpc/practice_home", { p_student_id: studentId }, token), post("/rpc/practice_score_mine", {}, token), post("/rpc/practice_lesson_hidden_mine", {}, token), post("/rpc/practice_topic_hidden_mine", {}, token)]);
    pages.push(Math.round(performance.now() - t0));
    Object.keys(steps).forEach((k, j) => {
      if (rs[j].status !== 200) throw new Error(`${k} answered ${rs[j].status}`);
      steps[k].push(rs[j].ms);
    });
    inWorker.push(Number(rs[0].q));
    bytes = JSON.stringify(rs[0].json).length;
  }
  const row = (name, a) => console.log(`${name.padEnd(28)} p50 ${pct(a, 50)}  max ${Math.max(...a)} ms`);
  console.log(`${rounds} rounds, API ${API}`);
  row("whole page (all 4 at once)", pages);
  for (const [k, a] of Object.entries(steps)) row(k, a);
  row("practice_home in the worker", inWorker);
  console.log(`practice_home response ${bytes} bytes`);
  console.log("The worker sends Server-Timing from the deploy that added practice_home; before that the column shows NaN.");
} finally {
  await post("/auth/logout", { scope: "local" }, token); // close the session this run opened
}
