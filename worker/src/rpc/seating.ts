import { NOW, Raw, fail } from "./common";
import type { Ctx, Rpc } from "./index";
import type { Sql } from "../api/compile";

/** Exam room and seating RPCs (rooms of a session, desk grid, special seats, clash detection between sessions sharing a room). */

const uuid = (c: Ctx, k: string) => String(c.args[k] ?? "");
const DENIED = "ไม่มีสิทธิ์จัดผังที่นั่ง";
async function mayWrite(c: Ctx, session: string) {
  const h = c.helper("can_write_exam_session", session);
  return !!(await c.one<{ v: number }>(`SELECT ${h.sql} AS v`, ...h.params))?.v;
}
const loggedIn = (c: Ctx) => c.who.uid || fail("ต้องเข้าสู่ระบบ");

/** exam_room_conflict_seats: desks of OTHER sessions in that room whose time overlaps this session. */
async function conflictSeats(c: Ctx, session: string, room: string | null) {
  const s = await c.one<{ opens_at: string | null; closes_at: string | null }>(`SELECT opens_at, closes_at FROM exam_sessions WHERE id = ?`, session);
  if (!room || !s?.opens_at || !s.closes_at) return [];
  const dept = c.helper("auth_department"), org = c.helper("is_org_wide");
  const scope = await c.one(`SELECT 1 AS v FROM rooms r WHERE r.id = ? AND (r.department_id = ${dept.sql} OR ${org.sql})`, room, ...dept.params, ...org.params);
  if (!scope) return [];
  return c.all<{ session_id: string; title: string; opens_at: string; student_name: string; student_code: string; seat_row: number; seat_col: number; seat_rows: number; seat_cols: number }>(
    `SELECT es.id AS session_id, es.title, es.opens_at, trim(COALESCE(st.prefix, '') || st.first_name || ' ' || st.last_name) AS student_name, st.student_code,
            seat.seat_row, seat.seat_col, sr.seat_rows, sr.seat_cols
     FROM exam_session_rooms sr JOIN exam_sessions es ON es.id = sr.session_id
       JOIN exam_session_seats seat ON seat.session_room_id = sr.id JOIN students st ON st.id = seat.student_id
     WHERE sr.room_id = ? AND sr.seat_rows IS NOT NULL AND es.id <> ? AND es.opens_at IS NOT NULL AND es.opens_at < ? AND es.closes_at > ?
     ORDER BY es.opens_at, es.id, seat.seat_row, seat.seat_col`, room, session, s.closes_at, s.opens_at);
}

export const seating: Record<string, Rpc> = {
  /** One row per session the caller may manage: rooms, desk capacity, how many of the roster are seated, whether rooms clash with other sessions. */
  async exam_seating_status(c) {
    loggedIn(c);
    const w = c.helper("can_write_exam_session", new Raw("es.id"));
    const rows = await c.all<Record<string, unknown>>(
      `WITH s AS (SELECT es.id, es.opens_at, es.closes_at FROM exam_sessions es WHERE es.id IN (SELECT value FROM json_each(?)) AND ${w.sql}),
        rooms AS (SELECT s.id AS sid, COUNT(*) AS total, SUM(sr.room_id IS NULL) AS no_room, SUM(sr.seat_rows IS NULL) AS no_grid, COALESCE(SUM(sr.seat_rows * sr.seat_cols), 0) AS cells
                  FROM s JOIN exam_session_rooms sr ON sr.session_id = s.id GROUP BY s.id),
        special AS (SELECT s.id AS sid, COUNT(*) AS n FROM s JOIN exam_session_special_seats x ON x.session_id = s.id GROUP BY s.id),
        clashes AS (SELECT DISTINCT s.id AS sid FROM s
           JOIN exam_session_rooms sr ON sr.session_id = s.id AND sr.room_id IS NOT NULL
           JOIN exam_session_rooms o ON o.room_id = sr.room_id AND o.session_id <> s.id
           JOIN exam_sessions oe ON oe.id = o.session_id
           WHERE s.opens_at IS NOT NULL AND s.closes_at IS NOT NULL AND oe.opens_at IS NOT NULL AND oe.opens_at < s.closes_at AND oe.closes_at > s.opens_at
             AND (NOT (oe.opens_at = s.opens_at AND oe.closes_at = s.closes_at)
                  OR EXISTS (SELECT 1 FROM exam_session_seats a JOIN exam_session_seats b ON b.seat_row = a.seat_row AND b.seat_col = a.seat_col WHERE a.session_room_id = sr.id AND b.session_room_id = o.id)
                  OR EXISTS (SELECT 1 FROM exam_session_special_seats a JOIN exam_session_special_seats b ON b.special_no = a.special_no WHERE a.session_room_id = sr.id AND b.session_room_id = o.id))),
        latest AS (SELECT student_id, classroom_id, academic_year, ROW_NUMBER() OVER (PARTITION BY student_id, academic_year ORDER BY created_at DESC) AS rn FROM student_classroom_enrollments),
        ros AS (SELECT DISTINCT s.id AS sid, e.student_id FROM s JOIN exam_session_targets t ON t.session_id = s.id JOIN teaching_assignments ta ON ta.id = t.teaching_assignment_id
           JOIN latest e ON e.rn = 1 AND e.academic_year = ta.academic_year AND e.classroom_id = ta.classroom_id
           JOIN students st ON st.id = e.student_id AND st.status = 'studying'),
        placed AS (SELECT r.sid, r.student_id FROM ros r WHERE EXISTS (SELECT 1 FROM exam_session_seats x WHERE x.session_id = r.sid AND x.student_id = r.student_id)
           OR EXISTS (SELECT 1 FROM exam_session_special_seats x WHERE x.session_id = r.sid AND x.student_id = r.student_id))
       SELECT s.id AS session_id, COALESCE(rooms.total, 0) AS rooms_total, COALESCE(rooms.no_room, 0) AS rooms_no_room, COALESCE(rooms.no_grid, 0) AS rooms_no_grid,
              (clashes.sid IS NOT NULL) AS clash, COALESCE(rooms.cells, 0) + COALESCE(special.n, 0) AS capacity,
              (SELECT COUNT(*) FROM ros WHERE ros.sid = s.id) AS roster, (SELECT COUNT(*) FROM placed WHERE placed.sid = s.id) AS seated
       FROM s LEFT JOIN rooms ON rooms.sid = s.id LEFT JOIN special ON special.sid = s.id LEFT JOIN clashes ON clashes.sid = s.id`,
      JSON.stringify(Array.isArray(c.args.p_sessions) ? c.args.p_sessions : []), ...w.params);
    return rows.map((r) => ({ ...r, clash: !!r.clash }));
  },

  async exam_room_conflict_seats(c) {
    loggedIn(c);
    const session = uuid(c, "p_session");
    if (!(await mayWrite(c, session))) fail(DENIED);
    return conflictSeats(c, session, (c.args.p_room as string | null) ?? null);
  },

  /** Appends a room slot (number = highest + 1) to the session; returns its id. */
  async add_exam_session_room(c) {
    const session = uuid(c, "p_session");
    if (!(await mayWrite(c, session))) fail(DENIED);
    for (let i = 0; i < 3; i++) {
      const id = crypto.randomUUID();
      try {
        await c.write([{ sql: `INSERT INTO exam_session_rooms (id, session_id, position) SELECT ?, ?, COALESCE(MAX(position), 0) + 1 FROM exam_session_rooms WHERE session_id = ?`, params: [id, session, session] }]);
        return id;
      } catch (e: any) {
        if (e?.code !== "23505") throw e; // two callers took the same number: try again
      }
    }
    return fail("ลองใหม่อีกครั้ง");
  },

  /** A numbered (1-10) special desk in a room slot: the lowest number free in the room and not used by an overlapping exam in the same room. */
  async add_exam_special_seat(c) {
    loggedIn(c);
    const r = await c.one<{ id: string; session_id: string; room_id: string | null; opens_at: string | null; closes_at: string | null }>(
      `SELECT sr.id, sr.session_id, sr.room_id, es.opens_at, es.closes_at FROM exam_session_rooms sr JOIN exam_sessions es ON es.id = sr.session_id WHERE sr.id = ?`, uuid(c, "p_room_row"));
    if (!r || !(await mayWrite(c, r.session_id))) fail(DENIED);
    for (let i = 0; i < 3; i++) {
      const n = await c.one<{ n: number }>(
        `SELECT n FROM _seq WHERE n BETWEEN 1 AND 10
           AND NOT EXISTS (SELECT 1 FROM exam_session_special_seats x WHERE x.session_room_id = ?1 AND x.special_no = _seq.n)
           AND NOT EXISTS (SELECT 1 FROM exam_session_special_seats x JOIN exam_session_rooms xr ON xr.id = x.session_room_id JOIN exam_sessions es ON es.id = x.session_id
                           WHERE ?2 IS NOT NULL AND xr.room_id = ?2 AND x.session_id <> ?3 AND x.special_no = _seq.n AND ?4 IS NOT NULL AND ?5 IS NOT NULL
                             AND es.opens_at IS NOT NULL AND es.closes_at IS NOT NULL AND es.opens_at < ?5 AND es.closes_at > ?4)
         ORDER BY n LIMIT 1`, r!.id, r!.room_id, r!.session_id, r!.opens_at, r!.closes_at);
      if (!n) fail("ไม่มีหมายเลขที่นั่งพิเศษว่างในห้องนี้ (สูงสุด 10 ที่)");
      const id = crypto.randomUUID();
      try {
        await c.write([{ sql: `INSERT INTO exam_session_special_seats (id, session_id, session_room_id, special_no) VALUES (?, ?, ?, ?)`, params: [id, r!.session_id, r!.id, n!.n] }]);
        return id;
      } catch (e: any) {
        if (e?.code !== "23505") throw e;
      }
    }
    return fail("ลองใหม่อีกครั้ง");
  },

  /** Put a student on a special desk (or empty it with null); the student leaves any other desk. */
  async set_exam_special_seat(c) {
    const x = await c.one<{ session_id: string }>(`SELECT session_id FROM exam_session_special_seats WHERE id = ?`, uuid(c, "p_seat"));
    if (!x || !(await mayWrite(c, x.session_id))) fail(DENIED);
    const student = (c.args.p_student as string | null) ?? null;
    const stmts: Sql[] = [];
    if (student) {
      stmts.push({ sql: `DELETE FROM exam_session_seats WHERE session_id = ? AND student_id = ?`, params: [x!.session_id, student] });
      stmts.push({ sql: `UPDATE exam_session_special_seats SET student_id = NULL WHERE session_id = ? AND student_id = ? AND id <> ?`, params: [x!.session_id, student, uuid(c, "p_seat")] });
    }
    stmts.push({ sql: `UPDATE exam_session_special_seats SET student_id = ? WHERE id = ?`, params: [student, uuid(c, "p_seat")] });
    await c.write(stmts);
    return null;
  },

  /** Replaces the whole desk plan of the session. Refuses a desk another overlapping exam already holds in the same room. */
  async set_exam_session_seats(c) {
    const session = uuid(c, "p_session");
    if (!(await mayWrite(c, session))) fail(DENIED);
    const seats = (Array.isArray(c.args.p_seats) ? c.args.p_seats : []) as { student_id: string; room?: string | null; seat_row: number; seat_col: number }[];
    const first = (await c.one<{ id: string }>(`SELECT id FROM exam_session_rooms WHERE session_id = ? ORDER BY position LIMIT 1`, session))?.id ?? null;
    const rooms = new Map((await c.all<{ id: string; room_id: string | null }>(`SELECT id, room_id FROM exam_session_rooms WHERE session_id = ?`, session)).map((r) => [r.id, r.room_id]));
    const current = await c.all<{ student_id: string; session_room_id: string; seat_row: number; seat_col: number }>(`SELECT student_id, session_room_id, seat_row, seat_col FROM exam_session_seats WHERE session_id = ?`, session);
    const conflicts = new Map<string, Awaited<ReturnType<typeof conflictSeats>>>();
    for (const s of seats) {
      const rid = s.room ?? first;
      if (!rid || !rooms.has(rid)) continue; // the join to exam_session_rooms drops it, as in Postgres
      if (!conflicts.has(rid)) conflicts.set(rid, await conflictSeats(c, session, rooms.get(rid) ?? null));
      const hit = conflicts.get(rid)!.some((k) => k.seat_row === s.seat_row && k.seat_col === s.seat_col);
      const same = current.some((o) => o.student_id === s.student_id && o.session_room_id === rid && o.seat_row === s.seat_row && o.seat_col === s.seat_col);
      if (hit && !same) fail("ที่นั่งนี้ถูกใช้ในรอบสอบอื่นที่เวลาทับกัน");
    }
    await c.write([
      { sql: `DELETE FROM exam_session_seats WHERE session_id = ?`, params: [session] },
      { sql: `INSERT INTO exam_session_seats (session_id, session_room_id, student_id, seat_row, seat_col) SELECT ?1, COALESCE(json_extract(e.value, '$.room'), ?2), json_extract(e.value, '$.student_id'), json_extract(e.value, '$.seat_row'), json_extract(e.value, '$.seat_col') FROM json_each(?3) e`, params: [session, first, JSON.stringify(seats)] },
      // release_special_seats_of_seated
      { sql: `UPDATE exam_session_special_seats SET student_id = NULL WHERE session_id = ? AND student_id IN (SELECT student_id FROM exam_session_seats WHERE session_id = ?)`, params: [session, session] },
    ]);
    return null;
  },
};
