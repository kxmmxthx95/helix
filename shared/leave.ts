// Calendar dates are ISO civil dates. Only the submission clock uses Bangkok time.
export type Audience = "staff" | "student";
export type Cycle = "calendar" | "fiscal" | "academic";
export type Timing = { cutoff: string | null; back: number | null; min: number; ahead: number | null };
export type Defaults = Timing & { cycle: Cycle };
export type Category = {
  id: string; code: string; name: string; max_days_per_year: number | null;
  requires_attachment_after_days: number | null; enabled: boolean; deleted?: true;
  count: "all" | "weekdays" | "school"; overrides: Partial<Timing>;
};
export type Version = {
  revision: number; effective: string; value: Category | Defaults;
  actor?: string; actor_name?: string; saved?: string; previous?: Category | Defaults | null;
};
export type Term = { department_id: string; academic_year: number; term_type: string; start_date: string; end_date: string };
export type EventDay = { start_date: string; end_date: string; attend: number; department_id: string | null };
export type Policy = { audience: Audience; versions: Version[]; terms: Term[]; events: EventDay[]; revision: number };
export type RequestDays = { leave_type_id: string | null; status: string; start_date: string; end_date: string };
export type Period = { start: string; end: string; year: number; cycle: Cycle };
export const initial = (audience: Audience): Defaults => ({
  cycle: "calendar", cutoff: audience === "student" ? "08:00" : null, back: null, min: 0, ahead: null,
});
export function bangkok(now = Date.now()) {
  const iso = new Date(now + 7 * 3600000).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}
const DAY = 86400000;
export const isoDate = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d\d-\d\d$/.test(s)
  && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s;
const shift = (s: string, n: number) => new Date(Date.parse(s) + n * DAY).toISOString().slice(0, 10);
export const dayCount = (start: string, end: string) => Math.max(0, (Date.parse(end) - Date.parse(start)) / DAY + 1);

// Apply the most recent version of each individual setting, never a future version of a sibling.
export function rulesAt(p: Policy, date: string) {
  let defaults = initial(p.audience);
  const types = new Map<string, Category>();
  const deleted = new Map<string, Category>();
  for (const v of p.versions) {
    if (v.effective > date) continue;
    const rule = v.value;
    if (!("id" in rule)) defaults = rule;
    // A scheduled edit must not bring back a deleted category. Keep its last
    // definition for existing requests, including those dated after removal.
    else if (rule.deleted) {
      types.delete(rule.id);
      deleted.set(rule.id, rule);
    } else if (!deleted.has(rule.id)) types.set(rule.id, rule);
  }
  return { defaults, types, deleted };
}
export function ordered(versions: Version[]) {
  return versions.sort((a, b) => a.effective.localeCompare(b.effective) || a.revision - b.revision);
}

export function periods(p: Policy, dept: string | null, cycle: Cycle, year: number): Period | undefined {
  if (cycle === "calendar") return { cycle, year, start: year + "-01-01", end: year + "-12-31" };
  if (cycle === "fiscal") return { cycle, year, start: (year - 1) + "-10-01", end: year + "-09-30" };
  const terms = p.terms.filter(t => t.department_id === dept);
  const first = terms.find(t => t.academic_year === year + 543 && t.term_type === "term1");
  if (!first) return;
  const next = terms.find(t => t.academic_year === year + 544 && t.term_type === "term1");
  const end = next ? shift(next.start_date, -1) : terms.filter(t => t.academic_year === year + 543)
    .reduce((d, t) => t.end_date > d ? t.end_date : d, first.end_date);
  return { cycle, year, start: first.start_date, end };
}
export function periodAt(p: Policy, dept: string | null, date: string, cycle = rulesAt(p, date).defaults.cycle) {
  const year = Number(date.slice(0, 4));
  if (cycle !== "academic") return periods(p, dept, cycle, year + Number(cycle === "fiscal" && date.slice(5) >= "10-01"));
  for (const y of [year, year - 1]) {
    const period = periods(p, dept, cycle, y);
    if (period && date >= period.start && date <= period.end) return period;
  }
}
export const missing = "ข้อมูลปีการศึกษาหรือปฏิทินของแผนกไม่ครบ กรุณาติดต่อผู้ดูแลระบบ";

function countDays(p: Policy, dept: string | null, mode: Category["count"], a: string, b: string) {
  if (mode === "all") return dayCount(a, b);
  let days = 0;
  for (let ms = Date.parse(a); ms <= Date.parse(b); ms += DAY) {
    const day = new Date(ms);
    const weekday = day.getUTCDay() > 0 && day.getUTCDay() < 6;
    if (mode === "weekdays") { days += Number(weekday); continue; }
    const date = day.toISOString().slice(0, 10);
    const events = p.events.filter(e => (!e.department_id || e.department_id === dept) && e.start_date <= date && date <= e.end_date);
    if (events.length) { days += Number(events.some(e => e.attend)); continue; }
    if (!periodAt(p, dept, date, "academic")) return null;
    const inTerm = p.terms.some(t => t.department_id === dept && t.start_date <= date && date <= t.end_date);
    days += Number(weekday && (inTerm || p.audience === "staff"));
  }
  return days;
}

// Split even historical requests at each effective date. A new ceiling never resets prior use.
function segments(p: Policy, id: string, start: string, end: string) {
  const starts = new Set([start]);
  for (const v of p.versions) if (v.effective > start && v.effective <= end && (!("id" in v.value) || v.value.id === id)) starts.add(v.effective);
  return [...starts].sort().map((a, i, dates) => ({ a, b: dates[i + 1] ? shift(dates[i + 1]!, -1) : end, ...rulesAt(p, a) }));
}

export function balance(p: Policy, dept: string | null, type: Category, rows: RequestDays[], period: Period) {
  let approved = 0, pending = 0;
  for (const row of rows) {
    if (row.leave_type_id !== type.id || !["approved","pending"].includes(row.status)) continue;
    const start = row.start_date > period.start ? row.start_date : period.start;
    const end = row.end_date < period.end ? row.end_date : period.end;
    if (end < start) continue;
    const n = chargedDays(p, dept, { ...row, start_date: start, end_date: end });
    if (n === null) return;
    if (row.status === "approved") approved += n;
    else pending += n;
  }
  const limit = type.max_days_per_year;
  const remaining = limit === null ? null : Math.max(0, limit - approved - pending);
  return { type, period, approved, pending, limit, remaining };
}
export type Quota = NonNullable<ReturnType<typeof balance>> & { requested: number; after: number | null; from: string; to: string };

export function assess(p: Policy, dept: string | null, id: string, rows: RequestDays[], start: string, end: string,
  onBehalf = false, now = bangkok()) {
  const parts: Quota[] = [];
  let error = "", days = 0, threshold: number | null = null;
  const complete = !!start && !!end;
  const first = start || end || now.date, last = end || first;
  if (!isoDate(first) || !isoDate(last) || first > last) return { parts, days, threshold, error: "ช่วงวันที่ลาไม่ถูกต้อง" };
  for (const s of segments(p, id, first, last)) {
    const type = s.types.get(id);
    if (!type?.enabled) { error = "ประเภทการลานี้ไม่เปิดใช้งานในช่วงที่เลือก"; break; }
    const rule = { ...s.defaults, ...type.overrides };
    if (complete && !onBehalf) {
      const advance = (Date.parse(s.a) - Date.parse(now.date)) / DAY;
      if (rule.back !== null && s.a < shift(now.date, -rule.back)) error ||= `ลาย้อนหลังได้ไม่เกิน ${rule.back} วัน`;
      if (rule.min > 0 && advance < rule.min) error ||= `ต้องยื่นลาล่วงหน้าอย่างน้อย ${rule.min} วัน`;
      if (rule.ahead !== null && s.b > shift(now.date, rule.ahead)) error ||= `ลาล่วงหน้าได้ไม่เกิน ${rule.ahead} วัน`;
      if (rule.cutoff && s.a <= now.date && now.date <= s.b && now.time >= rule.cutoff)
        error ||= `ปิดรับใบลาของวันนี้เวลา ${rule.cutoff} น.`;
    }
    if (type.requires_attachment_after_days !== null)
      threshold = Math.min(threshold ?? Infinity, type.requires_attachment_after_days);
    let a = s.a;
    while (a <= s.b) {
      const period = periodAt(p, dept, a, rule.cycle);
      if (!period) return { parts, days, threshold, error: missing };
      const b = period.end < s.b ? period.end : s.b;
      const quota = balance(p, dept, type, rows, period);
      const n = complete ? countDays(p, dept, type.count, a, b) : 0;
      if (!quota || n === null) return { parts, days, threshold, error: missing };
      days += n;
      let used = 0;
      for (let i = parts.length - 1; i >= 0; i--) {
        const prev = parts[i]!;
        if (prev.to < period.start) break;
        used += prev.from >= period.start ? prev.requested : countDays(p, dept, prev.type.count, period.start, prev.to) ?? 0;
      }
      const after = quota.remaining === null ? null : quota.remaining - used - n;
      parts.push({ ...quota, requested: n, after, from: a, to: b });
      if (after !== null && after < 0 && n) error ||= `จำนวนวันลาเกินสิทธิ์ ${-after} วัน`;
      if (b === s.b) break;
      a = shift(b, 1);
    }
  }
  if (complete && !days) error ||= "ช่วงที่เลือกไม่มีวันที่นับเป็นวันลา";
  return { parts, days, threshold, error };
}

export function chargedDays(p: Policy | undefined, dept: string | null, row: RequestDays) {
  if (!p || !row.leave_type_id) return dayCount(row.start_date, row.end_date);
  let days = 0;
  for (const s of segments(p, row.leave_type_id, row.start_date, row.end_date)) {
    const type = s.types.get(row.leave_type_id) ?? s.deleted.get(row.leave_type_id);
    const n = countDays(p, dept, type?.count ?? "all", s.a, s.b);
    if (n === null) return null;
    days += n;
  }
  return days;
}
