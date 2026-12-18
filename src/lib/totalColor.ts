import type { SchoolSettings, TotalColor } from "@/lib/database.types";

/** Palette for the "รวม" column; text colours that stay readable on light and dark. */
export const TOTAL_COLORS: Record<TotalColor, { label: string; text: string; swatch: string }> = {
  green: { label: "เขียว", text: "text-success", swatch: "bg-success" },
  yellow: { label: "เหลือง", text: "text-yellow-700 dark:text-yellow-400", swatch: "bg-yellow-500" },
  orange: { label: "ส้ม", text: "text-orange-600 dark:text-orange-400", swatch: "bg-orange-500" },
  red: { label: "แดง", text: "text-destructive", swatch: "bg-destructive" },
  blue: { label: "ฟ้า", text: "text-blue-600 dark:text-blue-400", swatch: "bg-blue-500" },
  gray: { label: "เทา", text: "text-muted-foreground", swatch: "bg-muted-foreground" },
};

type TotalColorCfg = Pick<SchoolSettings, "tc_on" | "tc_hi" | "tc_lo" | "tc_hi_color" | "tc_mid_color" | "tc_lo_color">;

/** Text colour class for a total score, or "" when colouring is off / the full score is unknown. */
export function totalColorClass(cfg: TotalColorCfg | undefined, total: number, max: number): string {
  if (!cfg?.tc_on || !(max > 0)) return "";
  const pct = (total / max) * 100;
  const band = pct >= cfg.tc_hi ? cfg.tc_hi_color : pct >= cfg.tc_lo ? cfg.tc_mid_color : cfg.tc_lo_color;
  return TOTAL_COLORS[band].text;
}

/** Text colour for a grade cell: only the cases that need attention (มส, ร, 0) are coloured. */
export function gradeColorClass(grade: string | number | null | undefined): string {
  const g = String(grade ?? "");
  if (g === "มส" || g === "0") return TOTAL_COLORS.red.text;
  if (g === "ร") return TOTAL_COLORS.orange.text;
  return "";
}
