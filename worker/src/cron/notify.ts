import type { Clock } from "./jobs";
import { sendWebPush, type Vapid } from "./push";

/**
 * line-notify-drain (every 5 minutes): the enqueue_* functions that build the day's messages, then the sender that drains `line_notifications`.
 * Same behaviour as the Postgres functions and the line-notify edge function; the system acts (no `_ctx.uid`).
 */
type Db = D1Database;
const FMT = "%Y-%m-%dT%H:%M:%fZ";
const q = <T = Record<string, unknown>>(db: Db, sql: string, ...p: unknown[]) => db.prepare(sql).bind(...p).all<T>().then((r) => r.results ?? []);
const bkk = (c: Clock) => ({ today: new Date(Date.parse(c.iso) + 7 * 3600e3).toISOString().slice(0, 10), time: new Date(Date.parse(c.iso) + 7 * 3600e3).toISOString().slice(11, 19) });
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86400e3).toISOString().slice(0, 10);

/** department_school_day / org_school_day: Monday to Friday and not inside an event that stops students (or staff) from attending; `dept` null = whole-school events only. */
async function schoolDay(db: Db, date: string, forStaff: boolean, dept: string | null): Promise<boolean> {
  if (!(Number(new Date(date + "T00:00:00Z").getUTCDay() || 7) <= 5)) return false;
  const col = forStaff ? "staff_attend" : "students_attend";
  const r = await q<{ n: number }>(db,
    `SELECT COUNT(*) AS n FROM academic_events e WHERE NOT e.${col} AND ?1 BETWEEN e.start_date AND e.end_date
       AND (NOT EXISTS (SELECT 1 FROM academic_event_departments aed WHERE aed.event_id = e.id)
            OR (?2 IS NOT NULL AND EXISTS (SELECT 1 FROM academic_event_departments aed WHERE aed.event_id = e.id AND aed.department_id = ?2)))`, date, dept);
  return r[0]!.n === 0;
}

const ENQUEUE = `INSERT INTO line_notifications (profile_id, message`;

/** enqueue_due_assignment_notifications: scheduled posts whose time has come reach the class's students and their parents once. */
export async function enqueueDueAssignmentNotifications(db: Db, clock: Clock): Promise<void> {
  const items = await q<{ id: string; label: string; due_date: string | null; classroom_id: string; academic_year: number }>(db,
    `SELECT si.id, si.label, si.due_date, ta.classroom_id, ta.academic_year FROM score_items si JOIN teaching_assignments ta ON ta.id = si.teaching_assignment_id
      WHERE si.description IS NOT NULL AND si.publish_at <= ? AND si.notified_at IS NULL`, clock.iso);
  for (const it of items) {
    const msg = `มีงานใหม่: ${it.label}` + (it.due_date ? ` (กำหนดส่ง ${it.due_date.slice(8, 10)}/${it.due_date.slice(5, 7)}/${it.due_date.slice(0, 4)})` : "");
    await db.batch([
      db.prepare(`${ENQUEUE}, score_item_id) SELECT DISTINCT recipient, ?1, ?2 FROM (
          SELECT s.profile_id AS recipient FROM student_classroom_enrollments sce JOIN students s ON s.id = sce.student_id
           WHERE sce.classroom_id = ?3 AND sce.academic_year = ?4 AND s.status = 'studying' AND s.profile_id IS NOT NULL
          UNION
          SELECT g.parent_id FROM student_classroom_enrollments sce JOIN students s ON s.id = sce.student_id JOIN guardianships g ON g.student_id = s.id
           WHERE sce.classroom_id = ?3 AND sce.academic_year = ?4 AND s.status = 'studying') WHERE recipient IS NOT NULL`).bind(msg, it.id, it.classroom_id, it.academic_year),
      db.prepare(`UPDATE score_items SET notified_at = ? WHERE id = ?`).bind(clock.iso, it.id),
    ]);
  }
}

/** enqueue_clock_in_reminders: 15 minutes before work starts, a reminder to everyone who must clock in and has not (and is not on approved leave); once per person per day. */
export async function enqueueClockInReminders(db: Db, clock: Clock): Promise<void> {
  const { today, time } = bkk(clock);
  const due = await q<{ id: string; department_id: string; work_start_time: string }>(db,
    `SELECT DISTINCT p.id, p.department_id, ds.work_start_time FROM profiles p JOIN profile_roles pr ON pr.profile_id = p.id CROSS JOIN school_settings ss JOIN department_settings ds ON ds.department_id = p.department_id
      WHERE ss.id = 1 AND p.is_active AND pr.role IN (SELECT value FROM json_each(ss.time_tracking_roles)) AND ds.work_start_time IS NOT NULL
        AND ?1 >= strftime('%H:%M:%S', '2000-01-01 ' || ds.work_start_time, '-15 minutes') AND ?1 < ds.work_start_time
        AND NOT EXISTS (SELECT 1 FROM time_clock_records tc WHERE tc.profile_id = p.id AND tc.date = ?2 AND tc.clock_in_time IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM leave_requests lr WHERE lr.profile_id = p.id AND lr.status = 'approved' AND ?2 BETWEEN lr.start_date AND lr.end_date)`, time, today);
  if (!due.length) return;
  for (const d of due) {
    if (!(await schoolDay(db, today, true, d.department_id))) continue;
    const fresh = await q(db, `INSERT INTO clock_in_reminders (profile_id, date) VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING profile_id`, d.id, today);
    if (fresh.length)
      await db.prepare(`${ENQUEUE}) VALUES (?, ?)`).bind(d.id, `ใกล้ถึงเวลาเข้างาน ${d.work_start_time.slice(0, 5)} น. อย่าลืมเช็คอินก่อนเวลาเพื่อไม่ให้ถูกบันทึกว่าสาย`).run();
  }
}

const counts = (rows: { status: string }[]) => {
  const n = (s: string) => rows.filter((r) => r.status === s).length;
  return { present: n("present"), late: n("late"), absent: n("absent"), leave: n("leave"), total: n("present") + n("late") + n("absent") + n("leave") };
};
const ATTENDANCE_MSG = (what: string, where: string, c: ReturnType<typeof counts>) => `สรุป${what}วันนี้ (${where}): มา ${c.present} สาย ${c.late} ขาด ${c.absent} ลา ${c.leave} (จาก ${c.total} คน)`;
/** staff_daily_status(date): who must clock in, and how it went. */
const STAFF_STATUS = `SELECT DISTINCT p.id AS profile_id, p.department_id,
    CASE WHEN lr.id IS NOT NULL THEN 'leave' WHEN tc.clock_in_time IS NULL THEN 'absent'
         WHEN ds.work_start_time IS NOT NULL AND time(tc.clock_in_time, '+7 hours') > ds.work_start_time THEN 'late' ELSE 'present' END AS status
  FROM profiles p JOIN profile_roles pr ON pr.profile_id = p.id CROSS JOIN school_settings ss LEFT JOIN department_settings ds ON ds.department_id = p.department_id
    LEFT JOIN time_clock_records tc ON tc.profile_id = p.id AND tc.date = ?1
    LEFT JOIN leave_requests lr ON lr.profile_id = p.id AND lr.status = 'approved' AND ?1 BETWEEN lr.start_date AND lr.end_date
 WHERE ss.id = 1 AND p.is_active AND pr.role IN (SELECT value FROM json_each(ss.time_tracking_roles))`;

/** enqueue_attendance_digests: once a day per department and for the whole school, at the configured time, student and staff attendance counts go to the department heads / admins. */
export async function enqueueAttendanceDigests(db: Db, clock: Clock): Promise<void> {
  const { today, time } = bkk(clock);
  for (const staff of [false, true]) {
    const timeCol = staff ? "staff_attendance_digest_time" : "attendance_digest_time", sentCol = staff ? "staff_attendance_digest_last_sent" : "attendance_digest_last_sent";
    const what = staff ? "การเข้างาน" : "การมาเรียน";
    const depts = await q<{ department_id: string; name: string }>(db,
      `SELECT ds.department_id, d.name FROM department_settings ds JOIN departments d ON d.id = ds.department_id
        WHERE ds.${timeCol} IS NOT NULL AND ds.${timeCol} <= ?1 AND (ds.${sentCol} IS NULL OR ds.${sentCol} < ?2)`, time, today);
    for (const d of depts) {
      if (!(await schoolDay(db, today, staff, d.department_id))) continue;
      const rows = staff ? await q<{ status: string }>(db, `SELECT status FROM (${STAFF_STATUS}) WHERE department_id = ?2`, today, d.department_id)
        : await q<{ status: string }>(db, `SELECT ar.status FROM attendance_records ar JOIN classrooms c ON c.id = ar.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id WHERE gl.department_id = ?1 AND ar.date = ?2`, d.department_id, today);
      const c = counts(rows);
      if (c.total > 0)
        await db.batch([
          db.prepare(`${ENQUEUE}) SELECT DISTINCT pr.profile_id, ? FROM profile_roles pr JOIN profiles p ON p.id = pr.profile_id WHERE pr.role IN ('dept_head', 'dept_director') AND p.department_id = ?`).bind(ATTENDANCE_MSG(what, d.name, c), d.department_id),
          db.prepare(`UPDATE department_settings SET ${sentCol} = ? WHERE department_id = ?`).bind(today, d.department_id),
        ]);
    }
    const org = await q(db, `SELECT 1 AS x FROM school_settings WHERE id = 1 AND ${timeCol} IS NOT NULL AND ${timeCol} <= ?1 AND (${sentCol} IS NULL OR ${sentCol} < ?2)`, time, today);
    if (org.length && (await schoolDay(db, today, staff, null))) {
      const rows = staff ? await q<{ status: string }>(db, `SELECT status FROM (${STAFF_STATUS})`, today) : await q<{ status: string }>(db, `SELECT status FROM attendance_records WHERE date = ?`, today);
      const c = counts(rows);
      if (c.total > 0)
        await db.batch([
          db.prepare(`${ENQUEUE}) SELECT DISTINCT pr.profile_id, ? FROM profile_roles pr WHERE pr.role IN ('super_admin', 'director', 'staff')`).bind(ATTENDANCE_MSG(what, "ทั้งโรงเรียน", c)),
          db.prepare(`UPDATE school_settings SET ${sentCol} = ? WHERE id = 1`).bind(today),
        ]);
    }
  }
}

const DUTIES = `SELECT cht.classroom_id AS classroom_id, NULL AS schedule_entry_id, 'เช็คชื่อเข้าแถว ' || gl.name || '/' || c.name AS label
    FROM classroom_homeroom_teachers cht JOIN classrooms c ON c.id = cht.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id
   WHERE cht.teacher_id = ?1 AND cht.academic_year = (SELECT MAX(x.academic_year) FROM classroom_homeroom_teachers x WHERE x.classroom_id = cht.classroom_id)
  UNION ALL
  SELECT NULL, se.id, 'คาบ ' || se.period_no || ' ' || gl.name || '/' || c.name
    FROM schedule_entries se JOIN teaching_assignments ta ON ta.id = se.teaching_assignment_id JOIN classrooms c ON c.id = ta.classroom_id JOIN grade_levels gl ON gl.id = c.grade_level_id
   WHERE ta.teacher_id = ?1 AND se.day_of_week = CAST(strftime('%u', ?2) AS INTEGER) AND EXISTS (SELECT 1 FROM timetable_entry_spans sp WHERE sp.entry_id = se.id AND sp.valid_from <= ?2 AND (sp.valid_until IS NULL OR ?2 < sp.valid_until)) AND ta.academic_year = (SELECT MAX(y.academic_year) FROM teaching_assignments y WHERE y.teacher_id = ?1)`;

/** enqueue_cover_digests: 06:30 (today) and 16:00 (tomorrow): admins hear about leave duties still without a confirmed cover; in the morning each cover is reminded. Once per day and slot. */
export async function enqueueCoverDigests(db: Db, clock: Clock): Promise<void> {
  const { today, time } = bkk(clock);
  let slot: "evening" | "morning", date: string;
  if (time >= "16:00") { slot = "evening"; date = addDays(today, 1); } else if (time >= "06:30") { slot = "morning"; date = today; } else return;
  if (!(await q(db, `INSERT INTO cover_digest_runs (run_date, slot) VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING slot`, today, slot)).length) return;
  if (!(await schoolDay(db, date, true, null))) return;

  const leaves = await q<{ profile_id: string; first_name: string }>(db,
    `SELECT lr.profile_id, p.first_name FROM leave_requests lr JOIN profiles p ON p.id = lr.profile_id WHERE lr.status = 'approved' AND ?1 BETWEEN lr.start_date AND lr.end_date ORDER BY lr.id`, date);
  const uncovered: string[] = [];
  for (const lr of leaves)
    for (const d of await q<{ classroom_id: string | null; schedule_entry_id: string | null; label: string }>(db, DUTIES, lr.profile_id, date)) {
      const covered = await q(db, `SELECT 1 AS x FROM attendance_covers ac WHERE ac.date = ?1 AND ac.status = 'confirmed' AND ac.classroom_id IS ?2 AND ac.schedule_entry_id IS ?3`, date, d.classroom_id, d.schedule_entry_id);
      if (!covered.length) uncovered.push(`${lr.first_name} (${d.label})`);
    }
  if (uncovered.length)
    await db.prepare(`${ENQUEUE}) SELECT DISTINCT pr.profile_id, ? FROM profile_roles pr WHERE pr.role IN ('super_admin', 'director', 'staff')`)
      .bind(`ยังไม่มีครูแทนเช็คชื่อ${slot === "evening" ? "พรุ่งนี้" : "วันนี้"} ${uncovered.length} รายการ: ${uncovered.join(", ")}`).run();
  if (slot === "morning")
    await db.prepare(`${ENQUEUE}) SELECT ac.cover_staff_id, 'วันนี้คุณต้องเช็คชื่อแทน: ' || group_concat(
          CASE WHEN ac.classroom_id IS NOT NULL THEN 'เช็คชื่อเข้าแถว ' || gl.name || '/' || c.name ELSE 'คาบ ' || se.period_no || ' ' || gl.name || '/' || c.name END, ', ')
        FROM attendance_covers ac JOIN leave_requests lr ON lr.id = ac.leave_request_id LEFT JOIN schedule_entries se ON se.id = ac.schedule_entry_id
          LEFT JOIN teaching_assignments ta ON ta.id = se.teaching_assignment_id JOIN classrooms c ON c.id = COALESCE(ac.classroom_id, ta.classroom_id) JOIN grade_levels gl ON gl.id = c.grade_level_id
       WHERE ac.date = ? AND ac.status = 'confirmed' AND lr.status = 'approved' GROUP BY ac.cover_staff_id`).bind(date).run();
}

export interface NotifyEnv { LINE_CHANNEL_ACCESS_TOKEN?: string; VAPID_PUBLIC_KEY?: string; VAPID_PRIVATE_KEY?: string; VAPID_SUBJECT?: string }

/** line-notify: claim up to 100 pending rows (atomically, so overlapping runs never double-send) and deliver each over LINE and as web push; a row is "sent" if either channel got it through. */
export async function drainLineNotifications(db: Db, env: NotifyEnv, clock: Clock, f: typeof fetch = fetch): Promise<number> {
  const vapid: Vapid | null = env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY ? { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT ?? "mailto:admin@example.com" } : null;
  const pending = await q<{ id: string; profile_id: string; message: string }>(db,
    `UPDATE line_notifications SET status = 'sending' WHERE id IN (SELECT id FROM line_notifications WHERE status = 'pending' ORDER BY created_at LIMIT 100) RETURNING id, profile_id, message`);
  for (const row of pending) {
    const errors: string[] = [];
    let delivered = false;
    const profile = (await q<{ line_user_id: string | null; line_notifications_enabled: number }>(db, `SELECT line_user_id, line_notifications_enabled FROM profiles WHERE id = ?`, row.profile_id))[0];
    if (!profile?.line_user_id) errors.push("no line_user_id");
    else if (!profile.line_notifications_enabled) errors.push("line disabled");
    else {
      try {
        const res = await f("https://api.line.me/v2/bot/message/push", {
          method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}` },
          body: JSON.stringify({ to: profile.line_user_id, messages: [{ type: "text", text: row.message }] }),
        });
        if (res.ok) delivered = true; else errors.push(`line: ${await res.text()}`);
      } catch (e) { errors.push(`line: ${(e as Error).message}`); }
    }
    if (vapid) {
      const subs = await q<{ id: string; endpoint: string; p256dh: string; auth: string }>(db, `SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE profile_id = ?`, row.profile_id);
      if (!subs.length) errors.push("no push subscription");
      for (const sub of subs) {
        try {
          const r = await sendWebPush(sub, JSON.stringify({ title: "Helix", body: row.message }), vapid, f);
          if (r.ok) delivered = true;
          else if (r.gone) await db.prepare(`DELETE FROM push_subscriptions WHERE id = ?`).bind(sub.id).run();
          else errors.push(`push: ${r.status} ${r.text}`);
        } catch (e) { errors.push(`push: ${(e as Error).message}`); }
      }
    }
    await (delivered
      ? db.prepare(`UPDATE line_notifications SET status = 'sent', sent_at = ? WHERE id = ?`).bind(clock.iso, row.id)
      : db.prepare(`UPDATE line_notifications SET status = 'error', error = ? WHERE id = ?`).bind(errors.join("; ") || "no channel", row.id)).run();
  }
  return pending.length;
}

/** The whole every-5-minutes job, in the order of the pg_cron command. */
export async function lineNotifyDrain(db: Db, env: NotifyEnv, clock: Clock, f: typeof fetch = fetch) {
  await enqueueDueAssignmentNotifications(db, clock);
  await enqueueAttendanceDigests(db, clock);
  await enqueueCoverDigests(db, clock);
  await enqueueClockInReminders(db, clock);
  return drainLineNotifications(db, env, clock, f);
}
