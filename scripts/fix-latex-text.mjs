// Dry-run: find exam question prompts / choices whose LaTeX was stored as plain text and plan the
// conversion to inline_equation nodes. Reads prod D1 (read-only SELECTs); writes only to OUT dir.
//   node scripts/fix-latex-text.mjs [outDir]   -> dry-run-report.json + updates.sql in outDir (default: os tmpdir), NOT applied.
// Apply by hand once the report looks right: note `wrangler d1 time-travel info helix`, then run updates.sql in chunks
// (each UPDATE is guarded by the old JSON, so a question edited meanwhile is skipped).
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const OUT = process.argv[2] ?? tmpdir();
const katex = createRequire(REPO + "/")("katex");

// ---- conversion ---------------------------------------------------------------------------
// An equation is a maximal run of non-Thai characters that contains a backslash. Edge whitespace,
// a leading ":" and a trailing "?" stay as text. "°" becomes ^\circ (what the editor's formula button stores).
const RUN = /[^฀-๿]+/g;
const eq = (tex) => ({ type: "inline_equation", texExpression: tex, children: [{ text: "" }] });

export function splitText(node) {
  const s = node.text;
  const out = [];
  let last = 0;
  const push = (text) => { if (text) out.push({ ...node, text }); };
  for (const m of s.matchAll(RUN)) {
    if (!m[0].includes("\\")) continue;
    const lead = /^[\s:：]*/.exec(m[0])[0];
    const trail = /[\s?]*$/.exec(m[0].slice(lead.length))[0];
    const tex = m[0].slice(lead.length, m[0].length - trail.length).replace(/°/g, "^\\circ");
    if (!tex) continue;
    push(s.slice(last, m.index + lead.length));
    out.push(eq(tex));
    last = m.index + m[0].length - trail.length;
  }
  if (!out.length) return null;
  push(s.slice(last));
  return out;
}

/** Returns the converted document, or null when nothing changed. */
export function convertDoc(doc) {
  let changed = false;
  const walk = (children) => children.flatMap((n) => {
    if (typeof n.text === "string") {
      const parts = splitText(n);
      if (parts) { changed = true; return withTextNeighbours(parts); }
      return [n];
    }
    if (n.type === "inline_equation" || n.type === "equation") return [n];
    return [{ ...n, children: walk(n.children ?? []) }];
  });
  const next = walk(doc);
  return changed ? next : null;
}

// Slate wants a text leaf on both sides of an inline void element.
function withTextNeighbours(parts) {
  const res = [];
  parts.forEach((p, i) => {
    if (p.type && (i === 0 || res[res.length - 1].type)) res.push({ text: "" });
    res.push(p);
  });
  if (res[res.length - 1].type) res.push({ text: "" });
  return res;
}

// ---- self-check ---------------------------------------------------------------------------
{
  const t = (s) => convertDoc([{ type: "p", children: [{ text: s }] }])?.[0].children.map((c) => c.texExpression ?? c.text);
  assert.deepEqual(t("จงหาค่าของ \\sin 150°"), ["จงหาค่าของ ", "\\sin 150^\\circ", ""]);
  assert.deepEqual(t("\\frac{3}{5}"), ["", "\\frac{3}{5}", ""]);
  assert.deepEqual(t("ตอบ \\frac{1}{2}?"), ["ตอบ ", "\\frac{1}{2}", "?"]);
  assert.deepEqual(t("อัตราส่วนของ \\frac{2}{3} : \\frac{4}{5} คือ"), ["อัตราส่วนของ ", "\\frac{2}{3} : \\frac{4}{5}", " คือ"]);
  assert.equal(t("ไม่มีสูตร"), undefined);
  assert.equal(t('a "quoted" thing'), undefined);
}

// ---- dry run ------------------------------------------------------------------------------
if (process.argv[1] === fileURLToPath(import.meta.url)) await main();

function d1(sql) {
  const raw = execFileSync("npx", ["wrangler", "d1", "execute", "helix", "--remote", "--json", "--command", sql], { cwd: REPO + "/worker", maxBuffer: 256 * 1024 * 1024 }).toString();
  return JSON.parse(raw.slice(raw.indexOf("[")))[0].results;
}

async function fetchAll(table, col, extra) {
  const rows = [];
  let last = "";
  for (;;) {
    const page = d1(`SELECT id, ${extra}${col} AS doc FROM ${table} t WHERE id > '${last}' AND EXISTS (SELECT 1 FROM json_tree(t.${col}) j WHERE j.key = 'text' AND j.type = 'text' AND instr(j.value, char(92)) > 0) ORDER BY id LIMIT 400`);
    rows.push(...page);
    if (page.length < 400) return rows;
    last = page[page.length - 1].id;
  }
}

async function main() {
  const targets = [
    ["exam_questions", "prompt_json", ""],
    ["exam_question_choices", "label_json", "question_id, "],
  ];
  const sql = [];
  const report = { tables: {}, katexFailures: [], samples: [] };
  for (const [table, col, extra] of targets) {
    const rows = await fetchAll(table, col, extra);
    let changed = 0;
    for (const r of rows) {
      const before = JSON.parse(r.doc);
      const after = convertDoc(before);
      if (!after) continue;
      changed++;
      const exprs = [];
      JSON.stringify(after, (k, v) => (k === "texExpression" ? (exprs.push(v), v) : v));
      for (const e of exprs) {
        try { katex.renderToString(e, { throwOnError: true }); } catch (err) { report.katexFailures.push({ table, id: r.id, tex: e, err: String(err.message).slice(0, 120) }); }
      }
      const q = (s) => "'" + s.replace(/'/g, "''") + "'";
      sql.push(`UPDATE ${table} SET ${col} = ${q(JSON.stringify(after))} WHERE id = ${q(r.id)} AND ${col} = ${q(r.doc)};`);
      if (report.samples.length < 12 && (table === "exam_questions" || report.samples.length % 2)) report.samples.push({ table, id: r.id, before: r.doc, after: JSON.stringify(after) });
    }
    report.tables[table] = { candidates: rows.length, wouldChange: changed };
  }
  writeFileSync(OUT + "/updates.sql", sql.join("\n") + "\n");
  writeFileSync(OUT + "/dry-run-report.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ tables: report.tables, katexFailures: report.katexFailures.length, updates: sql.length }, null, 2));
}
