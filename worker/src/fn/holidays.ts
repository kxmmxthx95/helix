import { ApiFailure } from "../api/manifest";
import type { ApiEnv } from "../api/query";
import { authenticate } from "../api/identity";

/**
 * sync-holidays: Thailand's public holidays from the Google Calendar API (a plain API key) into `academic_events` (event_type 'holiday', whole school).
 * Called by the button in AcademicEvents.tsx (org-wide users) and by the yearly cron (the worker calls `syncHolidays` itself, no secret on the wire).
 * `external_ref` (`gcal:<date>`) is the upsert key: a re-run refreshes name and dates of rows it pulled in, never their attend flags (an admin may have changed them),
 * and never touches events created by hand.
 */
const CALENDAR_ID = "en.th.official#holiday@group.v.calendar.google.com";
const GCAL_EVENTS_URL = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(CALENDAR_ID)}/events`;

/** Google's all-day `end.date` is exclusive (day after the last day) — subtract one to match academic_events' inclusive end_date. */
function dayBefore(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

// Base holiday names as the calendar publishes them — "Day off for X" /
// "X observed" variants are handled separately below (compensatory-holiday
// wording), not listed here again.
const THAI_NAME: Record<string, string> = {
  "New Year's Day": "วันขึ้นปีใหม่",
  "New Year's Eve": "วันสิ้นปี",
  "New Year Special Holiday": "วันหยุดพิเศษ (ปีใหม่)",
  "Makha Bucha": "วันมาฆบูชา",
  "Chakri Day": "วันจักรี",
  Songkran: "วันสงกรานต์",
  "Songkran Holiday": "วันหยุดสงกรานต์",
  "Labor Day": "วันแรงงานแห่งชาติ",
  "Coronation Day": "วันฉัตรมงคล",
  "Royal Ploughing Ceremony Day": "วันพืชมงคล",
  "Visakha Bucha": "วันวิสาขบูชา",
  "Queen Suthida's Birthday": "วันเฉลิมพระชนมพรรษาสมเด็จพระราชินี",
  "Asalha Bucha": "วันอาสาฬหบูชา",
  "King Vajiralongkorn's Birthday": "วันเฉลิมพระชนมพรรษาพระบาทสมเด็จพระเจ้าอยู่หัว",
  "The Queen Mother's Birthday": "วันเฉลิมพระชนมพรรษาสมเด็จพระบรมราชชนนีพันปีหลวง (วันแม่แห่งชาติ)",
  "Chulalongkorn Day": "วันปิยมหาราช",
  "King Bhumibol's Birthday": "วันคล้ายวันเฉลิมพระชนมพรรษาพระบาทสมเด็จพระบรมชนกาธิเบศร (วันพ่อแห่งชาติ)",
  "Constitution Day": "วันรัฐธรรมนูญ",
  "Anniversary of the Death of King Bhumibol": "วันคล้ายวันสวรรคตพระบาทสมเด็จพระบรมชนกาธิเบศร",
};

/** Translates a Google Calendar holiday summary to Thai, keeping "Day off for X" / "X observed" (ชดเชยวันหยุด) wording consistent. Falls back to the English name for anything not yet mapped. */
function toThaiName(summary: string): string {
  if (THAI_NAME[summary]) return THAI_NAME[summary];

  const dayOffMatch = summary.match(/^Day off for (.+)$/);
  if (dayOffMatch && THAI_NAME[dayOffMatch[1]!]) return `ชดเชย${THAI_NAME[dayOffMatch[1]!]}`;

  const observedMatch = summary.match(/^(.+) observed$/);
  if (observedMatch && THAI_NAME[observedMatch[1]!]) return `ชดเชย${THAI_NAME[observedMatch[1]!]}`;

  return summary;
}


type GCalEvent = { summary: string; start: { date?: string }; end: { date?: string } };

export async function syncHolidays(db: D1Database, apiKey: string, years: number[], f: typeof fetch = fetch): Promise<{ upserted: number; errors: string[] }> {
  const upserted: string[] = [], errors: string[] = [];
  for (const year of years) {
    const params = new URLSearchParams({ key: apiKey, timeMin: `${year}-01-01T00:00:00Z`, timeMax: `${year + 1}-01-01T00:00:00Z`, singleEvents: "true", orderBy: "startTime" });
    const res = await f(`${GCAL_EVENTS_URL}?${params}`);
    if (!res.ok) { errors.push(`year ${year}: ${await res.text()}`); continue; }
    const body = (await res.json()) as { items: GCalEvent[] };
    const known = new Set(((await db.prepare("SELECT external_ref FROM academic_events WHERE external_ref LIKE ?").bind(`gcal:${year}-%`).all<{ external_ref: string }>()).results ?? []).map((r) => r.external_ref));
    for (const ev of body.items ?? []) {
      if (!ev.start.date || !ev.end.date) continue; // holidays are always all-day
      const startDate = ev.start.date, ref = `gcal:${startDate}`, name = toThaiName(ev.summary), end = dayBefore(ev.end.date);
      try {
        await (known.has(ref)
          ? db.prepare("UPDATE academic_events SET name = ?, event_type = 'holiday', start_date = ?, end_date = ? WHERE external_ref = ?").bind(name, startDate, end, ref)
          : db.prepare("INSERT INTO academic_events (name, event_type, start_date, end_date, external_ref, students_attend, staff_attend) VALUES (?, 'holiday', ?, ?, ?, 0, 0)").bind(name, startDate, end, ref)).run();
        upserted.push(startDate);
      } catch (e) {
        errors.push(`${startDate} ${ev.summary}: ${String((e as Error).message).replace(/^D1_ERROR: /, "")}`);
      }
    }
  }
  return { upserted: upserted.length, errors };
}

type Env = ApiEnv & { GOOGLE_CALENDAR_API_KEY?: string };
/** POST /fn/sync-holidays  { years?: number[] } */
export async function syncHolidaysFn(req: Request, env: Env, f: typeof fetch = fetch) {
  if (!env.DB) throw new ApiFailure(503, "PGRST000", "database not configured");
  const who = await authenticate(req, env);
  const roles = ((await env.DB.prepare("SELECT role FROM profile_roles WHERE profile_id = ?").bind(who.uid).all<{ role: string }>()).results ?? []).map((r) => r.role);
  if (!roles.some((r) => ["super_admin", "director", "staff"].includes(r))) throw new ApiFailure(403, "fn_error", "forbidden");
  if (!env.GOOGLE_CALENDAR_API_KEY) throw new ApiFailure(500, "fn_error", "google_calendar_api_key not configured");
  const body = (await req.json().catch(() => ({}))) as { years?: unknown };
  const years = Array.isArray(body.years) && body.years.length > 0 && body.years.every((y) => Number.isInteger(y)) ? (body.years as number[]) : [new Date().getFullYear()];
  return syncHolidays(env.DB, env.GOOGLE_CALENDAR_API_KEY, years, f);
}
