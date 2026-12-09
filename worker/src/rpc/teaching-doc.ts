import type { Sql } from "../api/compile";
import { NOW, fail } from "./common";
import type { Ctx, Rpc } from "./index";

/**
 * Teaching documents: one per plan lesson / plan topic, a single flowing Plate document in `body` (migration 0023).
 * The only write path is teaching_doc_save: it replaces the body, and only if the caller still holds the latest `version`
 * (two teachers saving the same document: the second gets an error instead of silently overwriting the first).
 */

/** ?1 = caller, ?2 = plan lesson id. Teachers and heads of the lesson's department (org-wide roles: any department). Shared with the image bucket rule. */
export const CAN_EDIT_DOC_SQL = `EXISTS (SELECT 1 FROM profile_roles WHERE profile_id = ?1 AND role IN ('super_admin', 'director', 'dept_head', 'dept_director', 'teacher'))
  AND EXISTS (SELECT 1 FROM plan_lessons pl JOIN plan_subjects ps ON ps.id = pl.subject_id WHERE pl.id = ?2
    AND (EXISTS (SELECT 1 FROM profile_roles WHERE profile_id = ?1 AND role IN ('super_admin', 'director')) OR ps.department_id = (SELECT department_id FROM profiles WHERE id = ?1)))`;

const MAX_BODY = 1_000_000; // bytes (UTF-8): Thai is 3 bytes a character, a D1 row tops out at 2 MB
const CONFLICT = "เอกสารถูกแก้ไขโดยคนอื่นแล้ว โหลดใหม่ก่อนบันทึก";

const str = (v: unknown) => (typeof v === "string" ? v : "");

async function save(c: Ctx): Promise<unknown> {
  const lessonId = str(c.args.p_lesson_id);
  const topicId = str(c.args.p_topic_id) || null;
  const expected = Number(c.args.p_version);
  const body = c.args.p_body;
  if (!Number.isInteger(expected) || expected < 0) fail("เวอร์ชันไม่ถูกต้อง");
  if (typeof body !== "string") return fail("เนื้อหาไม่ถูกต้อง");
  if (new TextEncoder().encode(body).length > MAX_BODY) fail("เอกสารมีขนาดใหญ่เกินไป (เกิน 1 MB) แบ่งเป็นหลายหัวข้อ");
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { /* checked below */ }
  if (!Array.isArray(parsed)) fail("เนื้อหาไม่ถูกต้อง");
  // Pictures live in the image bucket; a data: URL would put megabytes into the row.
  if (body.includes('"url":"data:')) fail("รูปยังอัปโหลดไม่เสร็จ ลองบันทึกอีกครั้ง");
  if (!(await c.one(`SELECT 1 AS v WHERE ${CAN_EDIT_DOC_SQL}`, c.who.uid, lessonId))) fail("ไม่มีสิทธิ์แก้เอกสารนี้");
  if (topicId && !(await c.one(`SELECT 1 AS v FROM plan_topics WHERE id = ? AND lesson_id = ?`, topicId, lessonId))) fail("หัวข้อไม่อยู่ในบทนี้");

  const doc = await c.one<{ id: string; version: number }>(`SELECT id, version FROM teaching_docs WHERE lesson_id = ? AND ${topicId ? "topic_id = ?" : "topic_id IS NULL"}`, ...(topicId ? [lessonId, topicId] : [lessonId]));
  if (doc ? doc.version !== expected : expected !== 0) return fail(CONFLICT);
  const docId = doc?.id ?? crypto.randomUUID();
  const next = expected + 1;
  const stmt: Sql = doc
    ? { sql: `UPDATE teaching_docs SET body = ?, version = ?, updated_by = ?, updated_at = ${NOW} WHERE id = ? AND version = ? RETURNING version`, params: [body, next, c.who.uid, docId, expected] }
    : { sql: `INSERT INTO teaching_docs (id, lesson_id, topic_id, version, updated_by, body) VALUES (?, ?, ?, 1, ?, ?) RETURNING version`, params: [docId, lessonId, topicId, c.who.uid, body] };
  const out = await c.write([stmt]);
  if (!out[0]?.length) return fail(CONFLICT); // someone saved between our read and the write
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
