import type { Sql } from "../api/compile";
import { predSql } from "../api/compile";
import { selectPredicate, type Caller } from "../api/policy";
import { Raw } from "../rpc/common";
import { helper } from "../rpc";

/**
 * Who may read / write / delete which object. Ported from the Postgres function r2_authz (the 11 buckets) and the storage.objects policies of the two buckets that
 * had their own (subject-documents, subject-covers); same answers, decided from D1 instead of Supabase Auth + RLS. Anything unknown or malformed is "no".
 * `path` is the object name; "folders" are all its segments but the last (storage.foldername).
 */
export type Op = "read" | "write" | "delete";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (s: string | undefined) => (s !== undefined && UUID.test(s) ? s.toLowerCase() : null);

/** SQL template: Sql values are embedded (with their parameters), everything else is bound. */
function T(parts: TemplateStringsArray, ...vals: unknown[]): Sql {
  let sql = parts[0]!;
  const params: unknown[] = [];
  vals.forEach((v, i) => {
    if (v && typeof v === "object" && "sql" in v && "params" in v) { sql += (v as Sql).sql; params.push(...(v as Sql).params); } else { sql += "?"; params.push(v); }
    sql += parts[i + 1]!;
  });
  return { sql, params };
}

export async function storageAllowed(db: D1Database, who: Caller, bucket: string, path: string, op: Op): Promise<boolean> {
  if (!who.uid || !["read", "write", "delete"].includes(op)) return false;
  const H = (name: string, ...args: unknown[]) => helper(name, who, args);
  const uid = who.uid;
  const f = path.split("/").slice(0, -1);
  const ask = async (e: Sql): Promise<boolean> => !!(await db.prepare(`SELECT (${e.sql}) AS ok`).bind(...e.params).first<{ ok: number | null }>())?.ok;
  const any = async (...parts: (Sql | boolean)[]) => { for (const p of parts) if (typeof p === "boolean" ? p : await ask(p)) return true; return false; };
  const col = (c: string) => new Raw(c);
  // r2_authz and the storage policies run as the caller, so every table they read is read through that table's own select policy (no policy: no rows)
  const vis = (table: string, alias: string): Sql => {
    const p = selectPredicate(table, who);
    const w = p === undefined ? { sql: "0", params: [] } : predSql(p);
    return { sql: `(SELECT * FROM ${table} AS "__row" WHERE ${w.sql}) ${alias}`, params: w.params };
  };

  switch (bucket) {
    case "assignment-attachments":
    case "assignment-submissions": {
      const item = uuid(f[0]);
      if (!item) return false;
      const readable = T`EXISTS (SELECT 1 FROM ${vis("score_items", "si")} WHERE si.id = ${item} AND ${H("can_read_teaching_assignment", col("si.teaching_assignment_id"))})`;
      const writable = T`EXISTS (SELECT 1 FROM ${vis("score_items", "si")} WHERE si.id = ${item} AND ${H("can_write_teaching_assignment", col("si.teaching_assignment_id"))})`;
      if (op === "read") return ask(readable);
      if (bucket === "assignment-attachments") return ask(writable);
      const student = uuid(f[1]);
      if (!student) return false;
      return any(T`${student} IN (SELECT id FROM ${vis("students", "s")} WHERE profile_id = ${uid})`, writable);
    }
    case "avatars": {
      if (op === "read") return true;
      const notStudent = T`NOT ${H("is_student")}`;
      if (op === "delete") return path === uid && (await ask(notStudent));
      return any(path === uid ? notStudent : false, H("can_manage_users"), path.startsWith("students/") ? H("can_manage") : false);
    }
    case "banners":
      return op === "read" || path === uid;
    case "card-slips": {
      if (op === "delete") return false;
      if (op === "read" && (await ask(H("is_org_wide")))) return true;
      const student = uuid(f[0]);
      if (!student) return false;
      return any(T`${student} IN (SELECT student_id FROM ${vis("guardianships", "g")} WHERE parent_id = ${uid})`,
        T`${student} IN (SELECT s.id FROM ${vis("students", "s")} JOIN ${vis("departments", "d")} ON d.id = s.department_id WHERE s.profile_id = ${uid} AND d.code = 'SEC')`);
    }
    case "employee-documents": {
      if (op === "read" && f[0] === uid) return true;
      const person = uuid(f[0]);
      return !!person && ask(H("can_manage_hr_of", person));
    }
    case "exam-question-images": {
      if (op === "read") return true;
      const q = uuid(f[0]);
      return !!q && ask(T`EXISTS (SELECT 1 FROM ${vis("exam_questions", "q")} WHERE q.id = ${q} AND ${H("can_write_bank_row", col("q.subject_id"), col("q.plan_topic_id"))})`);
    }
    case "leave-attachments": {
      if (op !== "read") return f[0] === uid;
      if (f[0] === uid) return true;
      const person = uuid(f[0]);
      return any(person ? T`${H("can_manage")} AND (${H("is_org_wide")} OR ${person} IN (SELECT id FROM ${vis("profiles", "p")} WHERE department_id = ${H("auth_department")}))` : false,
        T`EXISTS (SELECT 1 FROM ${vis("student_leave_requests", "r")} WHERE r.attachment_path = ${path})`);
    }
    case "pos-products":
    case "school-assets":
      return op === "read" || ask(H("is_org_wide"));
    case "tuition-invoices": {
      if (op === "delete") return false;
      if (op === "write") return ask(H("is_org_wide"));
      const student = uuid(f[0]);
      return any(H("is_org_wide"), student ? T`${student} IN (SELECT id FROM ${vis("students", "s")} WHERE profile_id = ${uid})` : false, student ? T`${student} IN (SELECT student_id FROM ${vis("guardianships", "g")} WHERE parent_id = ${uid})` : false);
    }
    case "subject-covers":
      return op === "read" || ask(H("_can_write_subject_cover", path));
    case "subject-documents": {
      // lesson documents live under <topic uuid>/…; documents for a task under tasks/<task uuid>/<teacher uuid>/…
      const topic = uuid(f[0]);
      const task = f[0] === "tasks" ? uuid(f[1]) : null, taskTeacher = f[0] === "tasks" ? uuid(f[2]) : null;
      const writeTopic = T`(${H("can_write_doc_lesson_id", topic)} OR ${H("can_write_doc_topic", topic)})`;
      if (op === "write") return any(writeTopic, taskTeacher === uid && task ? H("doc_task_targets", task, uid) : false);
      if (op === "delete") return any(writeTopic, taskTeacher === uid);
      return any(
        T`(${H("can_read_doc_lesson_id", topic)} OR ${H("can_read_doc_topic", topic)}) AND (${writeTopic} OR EXISTS (SELECT 1 FROM ${vis("doc_files", "f")} WHERE f.file_path = ${path} AND f.review_status = 'approved'))`,
        taskTeacher ? T`${taskTeacher} = ${uid} OR ${H("can_review_teacher", taskTeacher)}` : false,
        T`EXISTS (SELECT 1 FROM ${vis("doc_files", "f")} WHERE f.file_path = ${path} AND ${H("can_review_teacher", col("f.uploaded_by"))})`,
      );
    }
    default:
      return false;
  }
}
