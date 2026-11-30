import { ApiFailure } from "../api/manifest";
import type { ApiEnv } from "../api/query";
import { authenticate } from "../api/identity";
import { hashPassword } from "../auth/password";
import { logEvent } from "../rpc/exam";
import { storeFor, type StoreEnv } from "../storage/store";

/**
 * Ports of the user-administration edge functions (invite-user, delete-user, update-user-phone, reset-password). They used Supabase Auth's admin API; here the
 * account is a row of `users` (login) next to `profiles`. Like the service role they act without RLS, so every handler checks the caller itself.
 * Each user is ONE batch (account, profile, roles, links): a failure leaves nothing behind, unlike the three separate calls before.
 */
const STUDENT_DOMAIN = "students.helix.internal", STAFF_DOMAIN = "staff.helix.internal";
const syntheticEmail = (loginId: string, kind: "student" | "staff") => `${loginId}@${kind === "student" ? STUDENT_DOMAIN : STAFF_DOMAIN}`;

type Env = ApiEnv & { FILES?: R2Bucket; SUPABASE_BUCKETS?: string; SUPABASE_SERVICE_ROLE_KEY?: string };
const bad = (status: number, error: string) => new ApiFailure(status, "fn_error", error);
const isSuperAdmin = async (db: D1Database, uid: string) => !!(await db.prepare("SELECT 1 AS x FROM profile_roles WHERE profile_id = ? AND role = 'super_admin'").bind(uid).first());

async function admin(req: Request, env: Env) {
  if (!env.DB) throw new ApiFailure(503, "PGRST000", "database not configured");
  const who = await authenticate(req, env);
  if (!(await isSuperAdmin(env.DB, who.uid))) throw bad(403, "forbidden");
  return { db: env.DB, who };
}
const json = async <T>(req: Request): Promise<Partial<T>> => {
  const b = await req.json().catch(() => null);
  if (!b || typeof b !== "object") throw bad(400, "invalid json body");
  return b as Partial<T>;
};

/** D1/SQLite error -> the text the old function showed (Postgres messages), as far as the app displays them. */
const dbMessage = (e: unknown) => {
  const m = String((e as Error)?.message ?? e);
  if (/UNIQUE constraint/i.test(m)) return /users\.email/.test(m) ? "A user with this email address has already been registered" : "duplicate key value violates unique constraint";
  if (/FOREIGN KEY/i.test(m)) return "violates foreign key constraint";
  if (/NOT NULL|CHECK constraint/i.test(m)) return m.replace(/^.*?: /, "");
  return m.replace(/^D1_ERROR: /, "").replace(/: SQLITE_CONSTRAINT.*$/, "");
};

type UserInput = {
  kind: "staff" | "student"; loginId: string; password: string; mustChangePassword: boolean; prefix: string | null; first_name: string; last_name: string; email: string | null;
  national_id: string | null; date_of_birth: string | null; department_id: string | null; roles: string[]; positionTitleIds: string[]; studentRowId?: string;
  guardianStudentIds?: string[]; avatarBase64?: string; teacher_code: string | null; learning_area_id: string | null;
};

/** Best-effort photo upload to the `avatars` bucket (R2, or Supabase while SUPABASE_BUCKETS says so): a failed upload leaves no photo, never blocks the account. */
async function uploadAvatar(env: Env, id: string, base64: string, f: typeof fetch): Promise<string | null> {
  if (!env.FILES) return null;
  try {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    await storeFor(env as ApiEnv & StoreEnv, "avatars", f).put({ bucket: "avatars", path: id }, new Blob([bytes]).stream(), { type: "image/jpeg", upsert: true, size: bytes.length });
    return id;
  } catch { return null; }
}

export async function inviteUser(req: Request, env: Env, f: typeof fetch = fetch): Promise<{ inserted: number; skipped: { loginId: string; reason: string }[] }> {
  const { db } = await admin(req, env);
  const { users } = await json<{ users: UserInput[] }>(req);
  if (!Array.isArray(users) || users.length === 0) throw bad(400, "no users");
  const inserted: string[] = [], skipped: { loginId: string; reason: string }[] = [];
  for (const u of users) {
    const id = crypto.randomUUID();
    const avatar = u.avatarBase64 ? await uploadAvatar(env, id, u.avatarBase64, f) : null;
    const roles = u.kind === "student" ? ["student"] : (u.roles ?? []).filter((r) => r !== "dept_head");
    const titles = u.kind === "student" ? [] : (u.positionTitleIds ?? []);
    const stmts = [
      db.prepare("INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)").bind(id, syntheticEmail(u.loginId, u.kind), await hashPassword(u.password)),
      db.prepare(`INSERT INTO profiles (id, prefix, first_name, last_name, email, phone, national_id, date_of_birth, department_id, teacher_code, learning_area_id, avatar_path, must_change_password)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).bind(id, u.prefix, u.first_name, u.last_name, u.email, u.kind === "staff" ? u.loginId : null, u.national_id, u.date_of_birth, u.department_id, u.teacher_code, u.learning_area_id, avatar, u.mustChangePassword ? 1 : 0),
      ...(u.kind === "student" && u.studentRowId ? [db.prepare("UPDATE students SET profile_id = ? WHERE id = ?").bind(id, u.studentRowId)] : []),
      ...roles.map((r) => db.prepare("INSERT INTO profile_roles (profile_id, role, position_title_id) VALUES (?, ?, NULL)").bind(id, r)),
      ...titles.map((t) => db.prepare("INSERT INTO profile_roles (profile_id, role, position_title_id) VALUES (?, 'dept_head', ?)").bind(id, t)),
      ...(u.guardianStudentIds ?? []).map((s) => db.prepare("INSERT INTO guardianships (parent_id, student_id) VALUES (?, ?)").bind(id, s)),
    ];
    try {
      await db.batch(stmts);
      inserted.push(u.loginId);
    } catch (e) {
      skipped.push({ loginId: u.loginId, reason: dbMessage(e) });
    }
  }
  return { inserted: inserted.length, skipped };
}

/** Tables that block deleting a person (ON DELETE RESTRICT), for the message. */
const BLOCKERS: [table: string, columns: string[], label: string][] = [
  ["classroom_homeroom_teachers", ["teacher_id"], "ครูประจำชั้น"], ["teaching_assignments", ["teacher_id"], "ภาระการสอน"], ["exam_sessions", ["teacher_id"], "รอบสอบ"],
  ["exam_questions", ["created_by"], "ข้อสอบ"], ["practice_sets", ["created_by"], "ชุดฝึกหัด"], ["leave_requests", ["profile_id"], "คำขอลา"],
  ["student_leave_requests", ["submitted_by"], "คำขอลาของนักเรียน"], ["attendance_records", ["recorded_by"], "บันทึกเช็กชื่อ"], ["period_attendance_records", ["recorded_by"], "บันทึกเช็กชื่อรายคาบ"],
  ["behavior_records", ["recorded_by"], "บันทึกพฤติกรรม"], ["time_clock_records", ["profile_id", "recorded_by"], "บันทึกเวลาเข้า-ออก"], ["premises_exit_requests", ["profile_id"], "คำขอออกนอกสถานที่"],
  ["employee_status_history", ["changed_by"], "ประวัติสถานะบุคลากร"], ["documents", ["uploaded_by"], "เอกสาร"], ["duty_assignments", ["staff_id", "created_by"], "เวร"],
  ["duty_transfer_requests", ["requester_id", "target_staff_id"], "คำขอแลกเวร"], ["duty_points", ["fixed_staff_id"], "จุดเวร"], ["duty_weekly_template", ["staff_id", "created_by"], "แม่แบบเวรรายสัปดาห์"],
];

export async function deleteUser(req: Request, env: Env): Promise<{ ok: true }> {
  const { db, who } = await admin(req, env);
  const { userId } = await json<{ userId: string }>(req);
  if (!userId) throw bad(400, "missing userId");
  if (userId === who.uid) throw bad(400, "cannot delete yourself");
  try {
    // the account row goes, and with it (ON DELETE CASCADE) the profile and everything that hangs off it
    await db.prepare("DELETE FROM users WHERE id = ?").bind(userId).run();
  } catch (e) {
    const found: string[] = [];
    for (const [table, columns, label] of BLOCKERS)
      for (const col of columns) {
        const n = (await db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = ?`).bind(userId).first<{ n: number }>())?.n ?? 0;
        if (n) { found.push(`${label} ${n} รายการ`); break; }
      }
    if (found.length) throw bad(400, `ลบไม่ได้ เพราะผู้ใช้ยังมีข้อมูลผูกอยู่: ${found.join(", ")} — ย้ายหรือลบข้อมูลเหล่านี้ก่อน`);
    throw bad(400, dbMessage(e));
  }
  return { ok: true };
}

export async function updateUserPhone(req: Request, env: Env): Promise<{ ok: true }> {
  const { db } = await admin(req, env);
  const body = await json<{ userId: string; phone: string | null }>(req);
  const phone = body.phone ? body.phone.replace(/\D/g, "") : null;
  if (!body.userId) throw bad(400, "missing userId");
  if (phone && phone.length !== 10) throw bad(400, "เบอร์โทรต้องเป็นตัวเลข 10 หลัก");
  const isStudent = !!(await db.prepare("SELECT 1 AS x FROM profile_roles WHERE profile_id = ? AND role = 'student'").bind(body.userId).first());
  try {
    if (isStudent) { await db.prepare("UPDATE profiles SET phone = ? WHERE id = ?").bind(phone, body.userId).run(); return { ok: true }; }
    if (!phone) throw bad(400, "บุคลากรต้องมีเบอร์โทร เพราะใช้เป็นรหัสเข้าระบบ");
    // login id (users.email) and profiles.phone change together or not at all
    await db.batch([
      db.prepare("UPDATE users SET email = ? WHERE id = ?").bind(syntheticEmail(phone, "staff"), body.userId),
      db.prepare("UPDATE profiles SET phone = ? WHERE id = ?").bind(phone, body.userId),
    ]);
  } catch (e) {
    if (e instanceof ApiFailure) throw e;
    throw bad(400, /UNIQUE/i.test(String((e as Error).message)) && /users\.email/.test(String((e as Error).message)) ? "เบอร์โทรนี้ถูกใช้เป็นรหัสเข้าระบบแล้ว" : dbMessage(e));
  }
  return { ok: true };
}

const MAX_ATTEMPTS = 5, WINDOW_MS = 15 * 60 * 1000;
/** Self-service reset: national id + date of birth prove who the person is; 5 failures per login id per 15 minutes; refused while a strict exam is open for the student. */
export async function resetPassword(req: Request, env: Env): Promise<{ success: true }> {
  if (!env.DB) throw new ApiFailure(503, "PGRST000", "database not configured");
  const db = env.DB;
  const body = await json<{ loginId: string; nationalId: string; dateOfBirth: string; newPassword: string }>(req);
  const { loginId, dateOfBirth, newPassword } = body;
  const nationalId = body.nationalId?.replace(/[\s-]/g, "").toUpperCase();
  if (!loginId || !nationalId || !dateOfBirth || !newPassword) throw bad(400, "missing fields");
  if (newPassword.length < 6 || newPassword.length > 72) throw bad(400, "ตั้งรหัสผ่านไม่สำเร็จ ลองใหม่อีกครั้ง");

  const attempt = await db.prepare("SELECT attempt_count, first_attempt_at FROM password_reset_attempts WHERE login_id = ?").bind(loginId).first<{ attempt_count: number; first_attempt_at: string }>();
  const expired = !!attempt && Date.now() - Date.parse(attempt.first_attempt_at) > WINDOW_MS;
  if (attempt && !expired && attempt.attempt_count >= MAX_ATTEMPTS) throw new ApiFailure(429, "fn_error", "ลองผิดหลายครั้งเกินไป กรุณาลองใหม่ภายหลัง");
  const fail = async () => {
    await (!attempt || expired
      ? db.prepare("INSERT INTO password_reset_attempts (login_id, attempt_count, first_attempt_at) VALUES (?1, 1, ?2) ON CONFLICT (login_id) DO UPDATE SET attempt_count = 1, first_attempt_at = ?2").bind(loginId, new Date().toISOString())
      : db.prepare("UPDATE password_reset_attempts SET attempt_count = attempt_count + 1 WHERE login_id = ?1").bind(loginId)).run();
  };

  let target = (await db.prepare("SELECT id FROM profiles WHERE phone = ? AND national_id = ? AND date_of_birth = ?").bind(loginId, nationalId, dateOfBirth).first<{ id: string }>())?.id;
  if (!target) {
    const s = await db.prepare("SELECT profile_id, date_of_birth FROM students WHERE student_code = ? AND profile_id IS NOT NULL").bind(loginId).first<{ profile_id: string; date_of_birth: string | null }>();
    if (s) {
      const p = await db.prepare("SELECT id, date_of_birth FROM profiles WHERE id = ? AND national_id = ?").bind(s.profile_id, nationalId).first<{ id: string; date_of_birth: string | null }>();
      if (p && (s.date_of_birth === dateOfBirth || p.date_of_birth === dateOfBirth)) target = p.id;
    }
  }
  if (!target) { await fail(); throw bad(400, "ข้อมูลไม่ถูกต้อง"); }

  // exam_blocks_reset(): a strict exam in progress or open for this student (and it logs 'reset_blocked')
  const student = await db.prepare("SELECT id FROM students WHERE profile_id = ?").bind(target).first<{ id: string }>();
  if (student) {
    const now = new Date().toISOString();
    const sessions = (await db.prepare(
      `SELECT es.id FROM exam_sessions es WHERE es.strict_mode AND (
         EXISTS (SELECT 1 FROM exam_attempts ea WHERE ea.session_id = es.id AND ea.student_id = ?1 AND ea.status = 'in_progress')
         OR (?2 BETWEEN es.opens_at AND es.closes_at AND EXISTS (SELECT 1 FROM exam_session_targets est JOIN teaching_assignments ta ON ta.id = est.teaching_assignment_id
               JOIN student_classroom_enrollments sce ON sce.classroom_id = ta.classroom_id AND sce.academic_year = ta.academic_year WHERE est.session_id = es.id AND sce.student_id = ?1)))`,
    ).bind(student.id, now).all<{ id: string }>()).results ?? [];
    if (sessions.length) {
      await db.batch(sessions.map((s) => { const l = logEvent(req, s.id, null, student.id, "reset_blocked"); return db.prepare(l.sql).bind(...l.params); }));
      throw new ApiFailure(403, "fn_error", "ช่วงสอบไม่สามารถรีเซ็ตรหัสผ่านเองได้ กรุณาติดต่อครู");
    }
  }

  await db.batch([
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").bind(await hashPassword(newPassword), target),
    db.prepare("DELETE FROM password_reset_attempts WHERE login_id = ?").bind(loginId),
  ]);
  return { success: true };
}
