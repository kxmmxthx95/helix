import type { SportsEvent, SportsEventGender } from "@/lib/database.types";
import { gradeShortLabel } from "@/lib/gradeLevels";
import { studentGender } from "@/routes/Roster";

// กีฬาสี rules shared by the screens. The hard rules (one color per student, quota, color needed) live in worker/d1/triggers-sports.sql.

export const GENDER_LABEL: Record<SportsEventGender, string> = { male: "ชาย", female: "หญิง", mixed: "ผสม" };

/** Athletes one color may enter in an event: quota people, or quota teams of team_size. */
export const eventLimit = (e: Pick<SportsEvent, "quota" | "team_size">) => e.quota * (e.team_size ?? 1);

export type SportsStudent = { id: string; prefix: string | null; classroomId: string; gradeLevelId: string };

/** Soft warnings (the entry is still allowed): gender or grade level outside what the event asks for. */
export function eventWarnings(e: Pick<SportsEvent, "gender">, gradeLevelIds: string[], s: Pick<SportsStudent, "prefix" | "gradeLevelId">): string[] {
  const out: string[] = [];
  const g = studentGender(s.prefix);
  if (e.gender !== "mixed" && g && g !== GENDER_LABEL[e.gender]) out.push(`รายการสำหรับ${GENDER_LABEL[e.gender]}`);
  if (gradeLevelIds.length > 0 && !gradeLevelIds.includes(s.gradeLevelId)) out.push("ระดับชั้นไม่ตรงกับรายการ");
  return out;
}

/**
 * Spread students over the colors so every color ends with the same share of each room and each gender.
 * Within a room+gender group (shuffled) the next student goes to the color that has the fewest of that group,
 * then the fewest overall, then the first. Returns studentId -> colorId.
 */
export function distributeColors(students: SportsStudent[], colorIds: string[], rng: () => number = Math.random): Map<string, string> {
  const out = new Map<string, string>();
  if (colorIds.length === 0) return out;
  const total = new Map(colorIds.map((c) => [c, 0]));
  const groups = new Map<string, SportsStudent[]>();
  for (const s of students) {
    const k = `${s.classroomId}|${studentGender(s.prefix) ?? "?"}`;
    groups.set(k, [...(groups.get(k) ?? []), s]);
  }
  for (const k of [...groups.keys()].sort()) {
    const list = groups.get(k)!;
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const tmp = list[i]!;
      list[i] = list[j]!;
      list[j] = tmp;
    }
    const here = new Map(colorIds.map((c) => [c, 0]));
    for (const s of list) {
      const pick = colorIds.reduce((best, c) => (here.get(c)! < here.get(best)! || (here.get(c) === here.get(best) && total.get(c)! < total.get(best)!) ? c : best));
      out.set(s.id, pick);
      here.set(pick, here.get(pick)! + 1);
      total.set(pick, total.get(pick)! + 1);
    }
  }
  return out;
}

/** Black or white, whichever reads better on a team colour (WCAG relative luminance; white wins below 0.179). */
export function inkOn(hex: string): "#000000" | "#ffffff" {
  const n = parseInt(hex.slice(1), 16);
  const lin = (c: number) => ((c /= 255) <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const lum = 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
  return lum > 0.179 ? "#000000" : "#ffffff";
}

/** How many athletes of each color an event has: colorId -> count. */
export function fillByColor(eventId: string, athletes: { event_id: string; student_id: string }[], colorOf: Map<string, string>): Map<string, number> {
  const out = new Map<string, number>();
  for (const a of athletes) {
    const c = a.event_id === eventId ? colorOf.get(a.student_id) : undefined;
    if (c) out.set(c, (out.get(c) ?? 0) + 1);
  }
  return out;
}

/** A student with two enrollment rows in one academic year counts once: rows come oldest first, the last one wins. */
export function latestPerStudent<T extends { student_id: string }>(rowsOldestFirst: T[]): T[] {
  const latest = new Map<string, T>();
  for (const r of rowsOldestFirst) latest.set(r.student_id, r);
  return [...latest.values()];
}

/**
 * Team state of one color in a team event: how many athletes each team holds (index 0 = team 1), the team being filled
 * (first one with room, -1 when every team is full) and how many teams are complete.
 */
export type TeamState = { cap: number; counts: number[]; current: number; complete: number };
export function teamState(event: Pick<SportsEvent, "quota" | "team_size">, colorAthletes: { team_no: number }[]): TeamState {
  const cap = event.team_size ?? 1;
  const counts = Array.from({ length: event.quota }, () => 0);
  for (const a of colorAthletes) if (a.team_no >= 1 && a.team_no <= event.quota) counts[a.team_no - 1]! += 1;
  const current = counts.findIndex((n) => n < cap);
  return { cap, counts, current, complete: counts.filter((n) => n >= cap).length };
}

/** The badge a team event shows for one color: the team being filled as "n/size", or "size/size" once every team is full. */
export function teamBadge(state: TeamState): { n: number; of: number; done: boolean } {
  return state.current >= 0 ? { n: state.counts[state.current]!, of: state.cap, done: false } : { n: state.cap, of: state.cap, done: true };
}

/** "ม.1–3" for consecutive grades of one stage, the codes joined otherwise, "ทุกระดับชั้น" for none (no limit). */
export function gradeSpan(codes: string[]): string {
  if (codes.length === 0) return "ทุกระดับชั้น";
  const parsed = codes.map((c) => /^([MPK])(\d+)$/i.exec(c.trim()));
  if (parsed.some((m) => !m)) return codes.map(gradeShortLabel).join(", ");
  const stage = parsed[0]![1]!.toUpperCase();
  const nums = parsed.map((m) => Number(m![2])).sort((a, b) => a - b);
  const same = parsed.every((m) => m![1]!.toUpperCase() === stage);
  const run = nums.every((n, i) => i === 0 || n === nums[i - 1]! + 1);
  if (!same || !run || nums.length < 2) return codes.map(gradeShortLabel).join(", ");
  return `${gradeShortLabel(`${stage}${nums[0]}`)}–${nums[nums.length - 1]}`;
}

const THAI_ERRORS: [RegExp, string][] = [
  [/student has no color/, "นักเรียนคนนี้ยังไม่มีสีในงานนี้"],
  [/already entered in this event/, "นักเรียนคนนี้ลงรายการนี้แล้ว"],
  [/team is beyond/, "เลขทีมเกินจำนวนทีมของรายการ"],
  [/team is full/, "ทีมนี้เต็มแล้ว"],
  [/cannot be moved/, "เปลี่ยนรายการหรือนักเรียนของแถวนี้ไม่ได้ ให้ลบแล้วเพิ่มใหม่"],
  [/a team would be over/, "ลดจำนวนทีมหรือผู้เล่นต่อทีมไม่ได้ เพราะมีนักกีฬาลงไว้เกิน ย้ายหรือเอานักกีฬาออกก่อน"],
  [/already an athlete/, "นักเรียนคนนี้เป็นนักกีฬาอยู่ เอาออกจากรายการก่อนจึงจะเปลี่ยนสีได้"],
  [/is an athlete in this sports day/, "นักเรียนคนนี้เป็นนักกีฬาอยู่ เอาออกจากรายการก่อนจึงจะเอาออกจากสีได้"],
];
/** The database rules of the sports day raise English messages; the screens show them in Thai (anything else is passed through). */
export function thaiSportsError(message: string): string {
  return THAI_ERRORS.find(([re]) => re.test(message))?.[1] ?? message;
}

export type ShrinkAthlete = { id: string; student_id: string; team_no: number; created_at: string };
export type ShrinkPlan = { moves: { id: string; studentId: string; from: number; to: number }[]; removes: { id: string; studentId: string; from: number }[] };

/**
 * What it takes to fit an event's athletes into smaller teams (a lower quota and/or team size). Per color, a team keeps its first
 * `size` athletes (by entry time); the rest, and everyone in a team beyond the quota, move to the first team with room, or are removed
 * when none has. Athletes without a color are left alone.
 */
export function planEventShrink(next: { quota: number; team_size: number | null }, athletes: ShrinkAthlete[], colorOf: Map<string, string>): ShrinkPlan {
  const cap = next.team_size ?? 1;
  const plan: ShrinkPlan = { moves: [], removes: [] };
  const byColor = new Map<string, ShrinkAthlete[]>();
  for (const a of athletes) {
    const c = colorOf.get(a.student_id);
    if (c) byColor.set(c, [...(byColor.get(c) ?? []), a]);
  }
  for (const list of byColor.values()) {
    list.sort((a, b) => a.team_no - b.team_no || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    const kept = Array.from({ length: next.quota }, () => 0);
    const displaced: ShrinkAthlete[] = [];
    for (const a of list) {
      if (a.team_no <= next.quota && kept[a.team_no - 1]! < cap) kept[a.team_no - 1]! += 1;
      else displaced.push(a);
    }
    for (const a of displaced) {
      const to = kept.findIndex((n) => n < cap);
      if (to < 0) plan.removes.push({ id: a.id, studentId: a.student_id, from: a.team_no });
      else {
        kept[to]! += 1;
        plan.moves.push({ id: a.id, studentId: a.student_id, from: a.team_no, to: to + 1 });
      }
    }
  }
  return plan;
}
