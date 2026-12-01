import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * One period in the timetable. A neutral card surface keeps every line at full
 * foreground contrast; colour comes from the left stripe (subject area + grade) and the chips (subject type, grade):
 *   code + grade (chips) → subject name (bold) → teacher/room (muted lines).
 */
export function TimetableCard({
  tone,
  code,
  name,
  grade,
  who,
  badge,
  action,
  footer,
  dragging,
  className,
  ...props
}: Omit<ComponentProps<"div">, "children"> & {
  /** Area + grade colour classes (bg + readable text), used for the left stripe. */
  tone: string;
  code: string;
  name: string;
  /** Classroom pill (ม.5/1), tinted by grade level. */
  grade: { label: string; className: string };
  /** Teacher name(s), one line each (periods taught together list every teacher); left out in the teacher view, where the classroom pill is the answer. */
  who?: string | string[];
  /** Subject-type pill: colour classes + the type's name (พื้นฐาน/เพิ่มเติม/กิจกรรม) as its tooltip. */
  badge: { className: string; title: string };
  /** Top-right control, e.g. the delete button. */
  action?: ReactNode;
  /** Bottom row, e.g. the room picker or the room name. */
  footer?: ReactNode;
  dragging?: boolean;
}) {
  return (
    <div
      data-slot="timetable-card"
      className={cn(
        "group/card relative flex flex-1 flex-col gap-1 overflow-hidden rounded-lg border border-card-border bg-card py-1.5 pl-3 pr-1.5 leading-snug text-foreground",
        dragging && "opacity-40",
        className,
      )}
      {...props}
    >
      <span aria-hidden className={cn("absolute inset-y-0 left-0 w-1", tone)} />

      <div className="flex items-center gap-1.5">
        <span title={badge.title} className={cn("rounded-md px-1.5 py-px text-[11px] font-semibold tabular-nums", badge.className)}>
          {code}
        </span>
        <span className={cn("rounded-md px-1.5 py-px text-[11px] font-semibold", grade.className)}>{grade.label}</span>
        {/* the delete control shows on hover / keyboard focus; touch screens (no hover) always show it */}
        <span className="ml-auto flex items-center gap-1 opacity-0 transition-opacity group-focus-within/card:opacity-100 group-hover/card:opacity-100 [@media(hover:none)]:opacity-100">{action}</span>
      </div>

      <p title={name} className="line-clamp-2 text-[13px] font-semibold">
        {name}
      </p>

      {who &&
        [who].flat().map((name) => (
          <p key={name} title={name} className="truncate text-xs text-muted-foreground">
            {name}
          </p>
        ))}

      {footer}
    </div>
  );
}
