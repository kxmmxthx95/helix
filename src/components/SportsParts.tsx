import type { SportsColor } from "@/lib/database.types";
import { gradeBadgeClass, gradeShortLabel } from "@/lib/gradeLevels";
import { inkOn } from "@/lib/sportsDay";
import { studentGender } from "@/routes/Roster";
import { cn } from "@/lib/utils";

/** A team colour is data, never chrome (DESIGN.md): it is only ever drawn from the day's own colours. */
export function ColorDot({ hex, className }: { hex: string; className?: string }) {
  return <span aria-hidden className={cn("inline-block h-2.5 w-2.5 shrink-0 rounded-full ring-1 ring-inset ring-black/15", className)} style={{ background: hex }} />;
}

export function RoomBadge({ label, gradeCode, className }: { label: string; gradeCode: string; className?: string }) {
  return <span className={cn("inline-flex shrink-0 items-center rounded-md px-2 py-0.5 text-xs font-medium tabular-nums", gradeBadgeClass(gradeCode), className)}>{label}</span>;
}

/** Small pill, neutral by default; `tone="warning"` for the soft "does not match the event" notes. */
export function Chip({ children, tone = "neutral", className }: { children: React.ReactNode; tone?: "neutral" | "warning"; className?: string }) {
  return (
    <span className={cn("inline-flex shrink-0 items-center rounded-md px-1.5 py-0.5 text-xs", tone === "warning" ? "bg-warning/10 text-warning" : "bg-secondary text-muted-foreground", className)}>
      {children}
    </span>
  );
}

/** Same sky / pink chips the student roster uses; nothing for a prefix that says neither. */
export function GenderChip({ prefix }: { prefix: string | null }) {
  const g = studentGender(prefix);
  if (!g) return null;
  return <span className={cn("inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium", g === "ชาย" ? "bg-sky-500/15 text-sky-700 dark:text-sky-300" : "bg-pink-500/15 text-pink-700 dark:text-pink-300")}>{g}</span>;
}

/** Status pill in the roster's shape (rounded-full, dot + word): the team colour on the dot, or a warning when there is none. */
export function ColorPill({ color }: { color: Pick<SportsColor, "name" | "hex"> | undefined }) {
  return color ? (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-secondary px-2.5 py-1 text-xs font-medium"><ColorDot hex={color.hex} />{color.name}</span>
  ) : (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-warning/10 px-2.5 py-1 text-xs font-medium text-warning"><span className="size-1.5 rounded-full bg-warning" />ยังไม่มีสี</span>
  );
}

/** Grade badges in the grade's own hue (the room badges' palette); "ทุกระดับชั้น" when the event has no grade limit. */
export function GradeBadges({ codes }: { codes: string[] }) {
  if (codes.length === 0) return <span className="text-xs text-muted-foreground">ทุกระดับชั้น</span>;
  return <span className="flex flex-wrap gap-1">{codes.map((c) => <RoomBadge key={c} label={gradeShortLabel(c)} gradeCode={c} />)}</span>;
}

/** A color as a badge: filled with the color, ink picked for contrast. Carries whatever the caller shows (a count, not the name). */
export function ColorBadge({ color, children, complete, "aria-label": label }: { color: Pick<SportsColor, "name" | "hex">; children: React.ReactNode; /** every team of this color is full: green, the way a full quota reads elsewhere */ complete?: boolean; "aria-label"?: string }) {
  return (
    <span aria-label={label} className="inline-flex items-center rounded-md px-2 py-0.5 text-xs font-medium tabular-nums" style={complete ? { background: "hsl(var(--success))", color: "#fff" } : { background: color.hex, color: inkOn(color.hex) }}>
      {children}
    </span>
  );
}

/** Event gender as a badge in the roster's palette: sky for ชาย, pink for หญิง, violet for ผสม. */
const GENDER_BADGE = {
  male: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  female: "bg-pink-500/15 text-pink-700 dark:text-pink-300",
  mixed: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
} as const;
export function GenderBadge({ gender, label }: { gender: keyof typeof GENDER_BADGE; label: string }) {
  return <span className={cn("inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-[11px] font-medium", GENDER_BADGE[gender])}>{label}</span>;
}
