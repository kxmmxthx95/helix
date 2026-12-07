// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiEnv } from "../api/query";
import { schemaDb } from "../api/testdb";
import { handleRpc } from "./index";

let raw: ReturnType<typeof schemaDb>["raw"];
let env: ApiEnv;
const run = (sql: string, ...p: unknown[]) => raw.prepare(sql).run(...(p as never[]));
const rows = (sql: string, ...p: unknown[]) => raw.prepare(sql).all(...(p as never[])) as Record<string, any>[];
function ins(table: string, v: Record<string, unknown>) {
  const cols = raw.prepare(`SELECT name, type, "notnull" nn, dflt_value d, pk FROM pragma_table_info('${table}')`).all() as { name: string; type: string; nn: number; d: unknown; pk: number }[];
  const row: Record<string, unknown> = { ...v };
  for (const c of cols) if (!(c.name in row) && c.nn && c.d === null && !c.pk) row[c.name] = /INT|REAL|NUM/i.test(c.type) ? 1 : "x";
  run(`INSERT INTO ${table} (${Object.keys(row).join(",")}) VALUES (${Object.keys(row).map(() => "?").join(",")})`, ...Object.values(row));
}
let n = 0;
async function rpc(name: string, sub: string, args: object = {}) {
  vi.stubGlobal("fetch", async () => Response.json({ id: sub }));
  const res = await handleRpc(new Request("https://w/rpc", { method: "POST", headers: { authorization: `Bearer t${++n}` }, body: JSON.stringify(args) }), env, name);
  return res.data as any;
}
const items = (ta: string) => rows("SELECT label, max_score m, kind, mirror_key k FROM score_items WHERE teaching_assignment_id = ? ORDER BY label", ta);
const link = () => rpc("set_plan_link", "t1", { p_assignment: "ta1", p_mates: ["ta2"] });

beforeEach(() => {
  const t = schemaDb({ rules: true });
  raw = t.raw;
  env = { DB: t.d1, SUPABASE_URL: "x", SUPABASE_ANON_KEY: "x" };
  run("INSERT INTO departments(id,code,name) VALUES ('d','SEC','x')");
  run("INSERT INTO profiles(id,first_name,last_name,department_id) VALUES ('t1','t1','L','d')");
  ins("grade_levels", { id: "g", department_id: "d" });
  for (const c of ["c1", "c2", "c3"]) ins("classrooms", { id: c, grade_level_id: "g", name: c });
  ins("subjects", { id: "sb", department_id: "d", subject_type: "basic", name_th: "คณิตศาสตร์พื้นฐาน" });
  ins("plan_subjects", { id: "ps", department_id: "d", name: "คณิตศาสตร์" });
  ins("academic_terms", { id: "term", department_id: "d", academic_year: 2569, term_type: "term1", status: "active" });
  for (const [id, room] of [["ta1", "c1"], ["ta2", "c2"], ["ta3", "c3"]] as const) ins("teaching_assignments", { id, teacher_id: "t1", classroom_id: room, subject_id: "sb", academic_year: 2569, term: 1 });
  run("UPDATE teaching_assignments SET score_collect_pct = 70, score_exam_pct = 30, split_exam_items = 1 WHERE id = 'ta1'");
});
afterEach(() => vi.unstubAllGlobals());

describe("score items shared by linked classes", () => {
  it("linking copies the items and ratio into an empty class, pairs same-named items in a class that has its own, never overwrites", async () => {
    ins("score_items", { id: "i1", teaching_assignment_id: "ta1", kind: "collect", label: "ใบงาน 1", max_score: 10 });
    ins("score_items", { id: "i2", teaching_assignment_id: "ta1", kind: "exam", label: "กลางภาค", max_score: 20 });
    ins("score_items", { id: "o1", teaching_assignment_id: "ta3", kind: "collect", label: "ใบงาน 1", max_score: 5 });
    ins("score_items", { id: "o2", teaching_assignment_id: "ta3", kind: "collect", label: "อื่น ๆ", max_score: 5 });
    await rpc("set_plan_link", "t1", { p_assignment: "ta1", p_mates: ["ta2", "ta3"] });
    expect(items("ta2")).toEqual(expect.arrayContaining([{ label: "ใบงาน 1", m: 10, kind: "collect", k: "i1" }, { label: "กลางภาค", m: 20, kind: "exam", k: "i2" }]));
    expect(rows("SELECT score_collect_pct c, split_exam_items s FROM teaching_assignments WHERE id = 'ta2'")).toEqual([{ c: 70, s: 1 }]);
    expect(items("ta3")).toEqual(expect.arrayContaining([{ label: "ใบงาน 1", m: 5, kind: "collect", k: "i1" }, { label: "อื่น ๆ", m: 5, kind: "collect", k: null }]));
    expect(rows("SELECT score_collect_pct c FROM teaching_assignments WHERE id = 'ta3'")).toEqual([{ c: null }]);
  });

  describe("after linking", () => {
    beforeEach(async () => { await link(); });

    it("a new item in either class appears in the other; items stay separate rows", () => {
      ins("score_items", { id: "n1", teaching_assignment_id: "ta2", kind: "collect", label: "ใบงาน 2", max_score: 8 });
      expect(items("ta1")).toEqual([{ label: "ใบงาน 2", m: 8, kind: "collect", k: "n1" }]);
      expect(items("ta2")).toEqual([{ label: "ใบงาน 2", m: 8, kind: "collect", k: "n1" }]);
    });

    it("edits follow, except a max_score below a score already entered in the other class", () => {
      ins("score_items", { id: "n1", teaching_assignment_id: "ta1", kind: "collect", label: "A", max_score: 10 });
      run("UPDATE score_items SET label = 'B', max_score = 12 WHERE id = 'n1'");
      expect(items("ta2")).toEqual([{ label: "B", m: 12, kind: "collect", k: "n1" }]);
      const mate = rows("SELECT id FROM score_items WHERE teaching_assignment_id = 'ta2'")[0].id;
      ins("students", { id: "s1" });
      ins("student_item_scores", { score_item_id: mate, student_id: "s1", score: 9 });
      run("UPDATE score_items SET label = 'C', max_score = 8 WHERE id = 'n1'");
      expect(items("ta2")).toEqual([{ label: "C", m: 12, kind: "collect", k: "n1" }]);
    });

    it("deleting removes the other class's item only when nothing hangs on it", () => {
      ins("score_items", { id: "n1", teaching_assignment_id: "ta1", kind: "collect", label: "A", max_score: 10 });
      ins("score_items", { id: "n2", teaching_assignment_id: "ta1", kind: "collect", label: "B", max_score: 10 });
      const keep = rows("SELECT id FROM score_items WHERE teaching_assignment_id = 'ta2' AND label = 'B'")[0].id;
      ins("students", { id: "s1" });
      ins("student_item_scores", { score_item_id: keep, student_id: "s1", score: 3 });
      run("DELETE FROM score_items WHERE teaching_assignment_id = 'ta1'");
      expect(items("ta1")).toEqual([]);
      expect(items("ta2").map((x) => x.label)).toEqual(["B"]);
    });

    it("the ratio follows; unlinking leaves each class its own copy", () => {
      ins("score_items", { id: "n1", teaching_assignment_id: "ta1", kind: "collect", label: "A", max_score: 10 });
      run("UPDATE teaching_assignments SET score_collect_pct = 60, score_exam_pct = 40, split_exam_items = 0 WHERE id = 'ta2'");
      expect(rows("SELECT score_collect_pct c, split_exam_items s FROM teaching_assignments WHERE id = 'ta1'")).toEqual([{ c: 60, s: 0 }]);
      run("UPDATE teaching_assignments SET plan_group_id = NULL");
      run("DELETE FROM score_items WHERE teaching_assignment_id = 'ta1'");
      expect(items("ta2").length).toBe(1);
    });
  });
});
