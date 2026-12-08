import type { Sql } from "../api/compile";
import { NOW, fail } from "./common";
import type { Ctx, Rpc } from "./index";

/**
 * Teaching documents (migration 0019). One document per plan lesson / plan topic, made of pages; a page = a doc template (0018) + the content of its slots.
 * The only write path is teaching_doc_save: it replaces all pages of a document in one transaction, and only if the caller still holds the latest
 * `version` (two teachers saving the same document: the second gets an error instead of silently overwriting the first).
 */

/** ?1 = caller, ?2 = plan lesson id. Teachers and heads of the lesson's department (org-wide roles: any department). Shared with the image bucket rule. */
export const CAN_EDIT_DOC_SQL = `EXISTS (SELECT 1 FROM profile_roles WHERE profile_id = ?1 AND role IN ('super_admin', 'director', 'dept_head', 'dept_director', 'teacher'))
  AND EXISTS (SELECT 1 FROM plan_lessons pl JOIN plan_subjects ps ON ps.id = pl.subject_id WHERE pl.id = ?2
    AND (EXISTS (SELECT 1 FROM profile_roles WHERE profile_id = ?1 AND role IN ('super_admin', 'director')) OR ps.department_id = (SELECT department_id FROM profiles WHERE id = ?1)))`;

const MAX_PAGES = 60;
const MAX_BODY = 300_000;
const MAX_TOTAL = 2_000_000;
const CONFLICT = "เอกสารถูกแก้ไขโดยคนอื่นแล้ว โหลดใหม่ก่อนบันทึก";

const str = (v: unknown) => (typeof v === "string" ? v : "");

async function save(c: Ctx): Promise<unknown> {
  const lessonId = str(c.args.p_lesson_id);
  const topicId = str(c.args.p_topic_id) || null;
  const expected = Number(c.args.p_version);
  const pages = c.args.p_pages;
  if (!Number.isInteger(expected) || expected < 0) fail("เวอร์ชันไม่ถูกต้อง");
  if (!Array.isArray(pages) || pages.length > MAX_PAGES) fail(`เอกสารมีได้ไม่เกิน ${MAX_PAGES} หน้า`);
  if (!(await c.one(`SELECT 1 AS v WHERE ${CAN_EDIT_DOC_SQL}`, c.who.uid, lessonId))) fail("ไม่มีสิทธิ์แก้เอกสารนี้");
  if (topicId && !(await c.one(`SELECT 1 AS v FROM plan_topics WHERE id = ? AND lesson_id = ?`, topicId, lessonId))) fail("หัวข้อไม่อยู่ในบทนี้");

  let total = 0;
  const clean = pages.map((p: { template_id?: unknown; blocks?: unknown }) => {
    const blocks = Object.entries((p.blocks && typeof p.blocks === "object" ? p.blocks : {}) as Record<string, unknown>).flatMap(([slot, body]) => {
      if (typeof body !== "string" || body === "") return [];
      if (slot.length > 64 || body.length > MAX_BODY) fail("เนื้อหาในช่องยาวเกินไป");
      total += body.length;
      return [[slot, body] as const];
    });
    return { template: str(p.template_id), blocks };
  });
  if (total > MAX_TOTAL) fail("เอกสารมีขนาดใหญ่เกินไป");
  const known = new Set((await c.all<{ id: string }>(`SELECT id FROM doc_templates WHERE id IN (${clean.map(() => "?").join(",") || "''"})`, ...clean.map((p) => p.template))).map((r) => r.id));
  if (clean.some((p) => !known.has(p.template))) fail("ไม่พบเทมเพลตของหน้า");

  const doc = await c.one<{ id: string; version: number }>(`SELECT id, version FROM teaching_docs WHERE lesson_id = ? AND ${topicId ? "topic_id = ?" : "topic_id IS NULL"}`, ...(topicId ? [lessonId, topicId] : [lessonId]));
  if (doc ? doc.version !== expected : expected !== 0) return fail(CONFLICT);
  const docId = doc?.id ?? crypto.randomUUID();
  const next = expected + 1;
  const mine: Sql = { sql: `EXISTS (SELECT 1 FROM teaching_docs WHERE id = ? AND version = ?)`, params: [docId, next] };
  const guarded = (sql: string, params: unknown[]): Sql => ({ sql: `${sql}${/ WHERE /.test(sql) ? " AND " : " WHERE "}${mine.sql}`, params: [...params, ...mine.params] });

  const stmts: Sql[] = [
    doc
      ? { sql: `UPDATE teaching_docs SET version = ?, updated_by = ?, updated_at = ${NOW} WHERE id = ? AND version = ? RETURNING version`, params: [next, c.who.uid, docId, expected] }
      : { sql: `INSERT INTO teaching_docs (id, lesson_id, topic_id, version, updated_by) VALUES (?, ?, ?, 1, ?) RETURNING version`, params: [docId, lessonId, topicId, c.who.uid] },
    guarded(`DELETE FROM teaching_doc_blocks WHERE page_id IN (SELECT id FROM teaching_doc_pages WHERE doc_id = ?)`, [docId]),
    guarded(`DELETE FROM teaching_doc_pages WHERE doc_id = ?`, [docId]),
  ];
  clean.forEach((p, i) => {
    const pageId = crypto.randomUUID();
    stmts.push(guarded(`INSERT INTO teaching_doc_pages (id, doc_id, template_id, sort_order) SELECT ?, ?, ?, ?`, [pageId, docId, p.template, i]));
    for (const [slot, body] of p.blocks) stmts.push(guarded(`INSERT INTO teaching_doc_blocks (page_id, slot_id, body) SELECT ?, ?, ?`, [pageId, slot, body]));
  });
  const out = await c.write(stmts);
  if (!out[0]?.length) return fail(CONFLICT); // someone saved between our read and the batch: the guarded statements did nothing
  return { id: docId, version: next };
}

/** Shows or hides a document for students. Does not bump `version`: switching it must not make someone else's open edit fail. */
async function setVisible(c: Ctx): Promise<unknown> {
  const docId = str(c.args.p_doc_id);
  const visible = c.args.p_visible === true || c.args.p_visible === 1;
  const doc = await c.one<{ lesson_id: string }>(`SELECT lesson_id FROM teaching_docs WHERE id = ?`, docId);
  if (!doc) return fail("ไม่พบเอกสาร");
  if (!(await c.one(`SELECT 1 AS v WHERE ${CAN_EDIT_DOC_SQL}`, c.who.uid, doc.lesson_id))) return fail("ไม่มีสิทธิ์แก้เอกสารนี้");
  await c.write([{ sql: `UPDATE teaching_docs SET student_visible = ? WHERE id = ?`, params: [visible ? 1 : 0, docId] }]);
  return { visible };
}

export const teachingDoc: Record<string, Rpc> = { teaching_doc_save: save, teaching_doc_set_visible: setVisible };
