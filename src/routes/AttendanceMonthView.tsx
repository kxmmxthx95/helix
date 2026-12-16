import { useState } from "react";
import { Skeleton } from "@/components/ui";
import { LoadError } from "@/components/LoadError";
import { ChevronBack, ChevronForward, X } from "@/components/icons";
import { useAcademicEvents, useActiveTerm } from "@/hooks/useAcademicTerms";
import { summarizeAttendance } from "@/hooks/useAttendance";
import type { AttendanceStatus } from "@/lib/database.types";
import { STATUS_LABEL, STATUS_ORDER } from "@/lib/attendanceStatus";
import { cn, currentMonthRange, pad } from "@/lib/utils";

export const STATUS_CELL: Record<AttendanceStatus, string> = {
  present: "bg-green-500 text-white",
  late: "bg-yellow-400 text-black",
  absent: "bg-red-500 text-white",
  leave: "bg-gray-400 text-white",
};
const WEEKDAYS = ["อา", "จ", "อ", "พ", "พฤ", "ศ", "ส"];

type AcademicEventRow = NonNullable<ReturnType<typeof useAcademicEvents>["data"]>[number];
type MonthSource = {
  data?: { date: string; status: AttendanceStatus | null }[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => unknown;
};

/** Month calendar + status counts. Shared by the student attendance panel and the staff clock stats sheet. */
export function AttendanceMonthView({
  departmentId,
  useRecords,
  holiday,
}: {
  departmentId: string | null;
  useRecords: (startDate: string, endDate: string) => MonthSource;
  /** Name of the closure covering `iso` for this audience, else null. */
  holiday: (iso: string, events: AcademicEventRow[]) => string | null;
}) {
  // Months are browsable within the department's active term; without term dates only the current month shows.
  const { data: term } = useActiveTerm(departmentId);
  const thisMonth = currentMonthRange().start.slice(0, 7);
  const bounds = term?.start_date && term.end_date ? [term.start_date.slice(0, 7), term.end_date.slice(0, 7)] : null;
  const [picked, setPicked] = useState<string | null>(null);
  const want = picked ?? thisMonth;
  const ym = bounds ? (want < bounds[0]! ? bounds[0]! : want > bounds[1]! ? bounds[1]! : want) : thisMonth;
  const [year = 0, month = 1] = ym.split("-").map(Number);
  const shift = (d: number) => setPicked(new Date(Date.UTC(year, month - 1 + d, 1)).toISOString().slice(0, 7));
  const start = `${ym}-01`;
  const end = `${ym}-${pad(new Date(Date.UTC(year, month, 0)).getUTCDate())}`;
  const { data, isLoading, isError, refetch } = useRecords(start, end);
  const { data: events = [] } = useAcademicEvents();
  // Outside the active term (ปิดเทอม) counts as closed too.
  const closedOn = (iso: string): { name: string } | undefined => {
    if (term?.start_date && term.end_date && (iso < term.start_date || iso > term.end_date)) return { name: "ปิดเทอม" };
    const name = holiday(iso, events);
    return name ? { name } : undefined;
  };
  // Holiday wins over a stray record: not shown, not counted. Pending (null) rows aren't a status yet.
  const records = (data ?? []).filter((r): r is typeof r & { status: AttendanceStatus } => !!r.status && !closedOn(r.date));
  const counts = summarizeAttendance(records);
  const byDate = new Map(records.map((r) => [r.date, r.status]));
  const offset = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const days = Number(end.slice(8));

  return (
    <section>
      <div className="flex items-center justify-between">
        <button
          type="button"
          aria-label="เดือนก่อนหน้า"
          disabled={!bounds || ym <= bounds[0]!}
          onClick={() => shift(-1)}
          className="flex h-9 w-9 items-center justify-center rounded-full bg-muted/60 disabled:opacity-30"
        >
          <ChevronBack className="h-4 w-4" />
        </button>
        <span className="text-sm font-semibold">
          {new Intl.DateTimeFormat("th-TH", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, 1)))}
        </span>
        <button
          type="button"
          aria-label="เดือนถัดไป"
          disabled={!bounds || ym >= bounds[1]!}
          onClick={() => shift(1)}
          className="flex h-9 w-9 items-center justify-center rounded-full bg-muted/60 disabled:opacity-30"
        >
          <ChevronForward className="h-4 w-4" />
        </button>
      </div>
      {isLoading ? (
        <div role="status" aria-label="กำลังโหลดการมาเรียน">
          <Skeleton className="mt-1 h-4 w-40" />
        </div>
      ) : isError && !data ? (
        <LoadError onRetry={() => void refetch()} />
      ) : (
        <>
          <div className="mt-3 grid grid-cols-7 gap-1.5 text-center">
            {WEEKDAYS.map((w) => (
              <span key={w} className="text-[11px] font-medium text-muted-foreground">
                {w}
              </span>
            ))}
            {Array.from({ length: offset }, (_, i) => (
              <span key={`pad-${i}`} />
            ))}
            {Array.from({ length: days }, (_, i) => {
              const day = i + 1;
              const iso = `${start.slice(0, 8)}${pad(day)}`;
              const off = closedOn(iso);
              const st = off ? undefined : byDate.get(iso);
              return (
                <span
                  key={day}
                  title={off ? off.name : st ? STATUS_LABEL[st] : undefined}
                  aria-disabled={off ? true : undefined}
                  className={cn(
                    "flex aspect-square items-center justify-center rounded-xl text-sm tabular-nums",
                    off ? "cursor-not-allowed bg-muted/30 text-muted-foreground/50" : st ? cn("font-semibold", STATUS_CELL[st]) : "bg-muted/60 text-muted-foreground",
                  )}
                >
                  {off ? <X aria-label={`${day} ${off.name}`} className="h-5 w-5" /> : day}
                </span>
              );
            })}
          </div>
          <ul className="mt-4 grid grid-cols-4 gap-2">
            {STATUS_ORDER.map((st) => (
              <li key={st} className="flex flex-col items-center gap-0.5 rounded-2xl bg-muted/60 px-1 py-3">
                <span aria-hidden className={cn("h-2.5 w-2.5 rounded-full", STATUS_CELL[st].split(" ")[0])} />
                <strong className="font-heading text-2xl font-bold leading-8 tabular-nums">{counts[st]}</strong>
                <span className="text-xs text-muted-foreground">{STATUS_LABEL[st]}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

