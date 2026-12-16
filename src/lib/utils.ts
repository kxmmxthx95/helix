import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

const BANGKOK_DATE = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" });

/** YYYY-MM-DD for the Thailand calendar day (fixed UTC+7), not the browser's zone and not UTC. */
export function todayIso() {
  return BANGKOK_DATE.format(new Date());
}

const BANGKOK_HOUR = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", hour: "2-digit", hourCycle: "h23" });

/** Student leave for today closes at 08:00 Thailand time (mirrors check_student_leave_cutoff(), migration 0177). */
export function leaveClosedForToday() {
  return Number(BANGKOK_HOUR.format(new Date())) >= 8;
}

export const pad = (n: number) => String(n).padStart(2, "0");

/** Calendar parts of the Thailand day, so month and year ranges roll over at Bangkok midnight. */
export function bangkokYearMonth() {
  const [year = 0, month = 1] = todayIso().split("-").map(Number);
  return { year, month };
}

export function currentMonthRange() {
  const { year, month } = bangkokYearMonth();
  // Day 0 of next month = last day of this one; getUTCDate avoids the local-midnight-to-UTC day shift.
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { start: `${year}-${pad(month)}-01`, end: `${year}-${pad(month)}-${pad(lastDay)}` };
}

/** Renders a timestamptz as Thailand wall-clock HH:MM regardless of the browser's own timezone (fixed UTC+7, no DST). */
export function bangkokTime(iso: string) {
  return new Date(iso).toLocaleTimeString("th-TH", {
    timeZone: "Asia/Bangkok",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}
