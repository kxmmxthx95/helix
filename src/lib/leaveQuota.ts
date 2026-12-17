import { bangkok, periodAt, rulesAt, type Policy, type Period, type RequestDays } from "../../shared/leave";

export const cycleNames = { calendar: "ปีปฏิทิน", fiscal: "ปีงบประมาณ", academic: "ปีการศึกษา" };
export const periodLabel = (p: Period) => `${cycleNames[p.cycle]} พ.ศ. ${p.year + 543}`;

// Include both periods at a scheduled cycle transition. Resolve past limits at
// the last applicable date, and today's limit for the current period.
export function historyPeriods(policy: Policy, dept: string | null, rows: RequestDays[]) {
  const today = bangkok().date;
  const year = Number(today.slice(0, 4));
  const first = rows.reduce((n, r) => Math.min(n, Number(r.start_date.slice(0, 4)) || n), year - 1);
  const periods = new Map<string, { period: Period; date: string }>();
  const dates = [today];
  for (let y = first; y <= year + 1; y++) dates.push(y + "-01-01", y + "-12-31");
  for (const t of policy.terms) if (t.department_id === dept) dates.push(t.start_date, t.end_date);
  for (const v of policy.versions) if (v.revision) {
    dates.push(v.effective, new Date(Date.parse(v.effective) - 86400000).toISOString().slice(0, 10));
  }
  for (const date of dates.sort()) {
    const period = periodAt(policy, dept, date);
    if (!period || period.year < first) continue;
    const key = periodLabel(period);
    if (date <= today || !periods.has(key)) periods.set(key, { period, date });
  }
  return periods;
}

export function typeName(policy: Policy | undefined, r: RequestDays) {
  if (!policy || !r.leave_type_id) return;
  const { types, deleted } = rulesAt(policy, r.start_date);
  return (types.get(r.leave_type_id) ?? deleted.get(r.leave_type_id))?.name;
}
