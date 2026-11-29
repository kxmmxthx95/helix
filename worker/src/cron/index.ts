import { applyEmployeeEndDates, autoClockOutOpenRecords, autoSubmitExpiredExamAttempts, clockNow } from "./jobs";
import { lineNotifyDrain, type NotifyEnv } from "./notify";

/** pg_cron schedules (UTC, as in Postgres) -> what runs. Keep in sync with `triggers.crons` in wrangler.jsonc. */
export const CRONS = {
  "* * * * *": "exam-auto-submit",
  "*/5 * * * *": "five-minute",
  "5 17 * * *": "employee-end-dates",
} as const;

export async function runScheduled(cron: string, env: NotifyEnv & { DB?: D1Database }): Promise<void> {
  const db = env.DB;
  if (!db) return;
  const clock = clockNow();
  switch (CRONS[cron as keyof typeof CRONS]) {
    case "exam-auto-submit": await autoSubmitExpiredExamAttempts(db, clock); break;
    case "five-minute": // auto-clock-out and line-notify-drain were separate pg_cron jobs on the same schedule; one failing must not stop the other
      for (const job of [() => autoClockOutOpenRecords(db, clock), () => lineNotifyDrain(db, env, clock)]) await job().catch((e) => console.error("cron job failed", e));
      break;
    case "employee-end-dates": await applyEmployeeEndDates(db, clock); break;
    default: console.warn(`no job for cron ${cron}`);
  }
}
