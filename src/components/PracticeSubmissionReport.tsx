import { useState } from "react";
import { ResultsSheet, timeLeft } from "@/components/PracticeScoreTab";
import { ChevronForward } from "@/components/icons";
import { Skeleton } from "@/components/ui";
import { scoreWindow, usePracticeScoreOverview } from "@/hooks/usePracticeScore";
import type { PracticeScoreOverviewRow } from "@/lib/database.types";
import { cn } from "@/lib/utils";

/** Teacher home: how many students submitted each scored practice set (open now, or closed within 7 days). Tap a row for the room's list. */
export function PracticeSubmissionReport({ academicYear, term, subjectCode, roomLabel }: { academicYear: number; term: number | null; subjectCode: (id: string) => string; roomLabel: (classroomId: string) => string }) {
  const { data, isLoading } = usePracticeScoreOverview(academicYear, term);
  const [viewing, setViewing] = useState<PracticeScoreOverviewRow | null>(null);
  if (isLoading) return <Skeleton className="h-24 w-full rounded-2xl" />;
  if (!data?.length) return null;
  const now = Date.now();
  // open ones first, nearest deadline first; then recently closed, newest first
  const rows = [...data].sort((a, b) => {
    const ao = scoreWindow(a, now) === "open", bo = scoreWindow(b, now) === "open";
    if (ao !== bo) return ao ? -1 : 1;
    const x = a.closes_at ?? "9999", y = b.closes_at ?? "9999";
    return ao ? x.localeCompare(y) : y.localeCompare(x);
  });
  return (
    <>
      <h2 className="font-heading px-1 text-lg font-semibold">รายงานการส่งแบบฝึกหัด</h2>
      <ul className="flex flex-col gap-2">
        {rows.map((r) => {
          const closed = scoreWindow(r, now) === "closed";
          const todo = Math.max(0, r.total - r.done - r.doing);
          return (
            <li key={r.id}>
              <button type="button" onClick={() => setViewing(r)} className="flex w-full items-center gap-3 rounded-2xl bg-muted/70 p-4 text-left transition-[background-color,transform] hover:bg-muted active:scale-[0.99]">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[15px] font-semibold">{r.title ?? "แบบฝึกหัด"}</span>
                  <span className="block truncate text-sm text-muted-foreground">{roomLabel(r.classroom_id)} · {subjectCode(r.subject_id)}</span>
                  <span className="mt-1 block text-xs tabular-nums text-muted-foreground">ผ่าน {r.passed} · กำลังทำ {r.doing} · ยังไม่ทำ {todo}</span>
                </span>
                <span className="shrink-0 text-right tabular-nums">
                  <span className="block text-lg font-semibold">{r.done}<span className="text-sm font-normal text-muted-foreground">/{r.total}</span></span>
                  <span className={cn("block text-xs", closed ? "text-muted-foreground" : "text-accent")}>{timeLeft(r, now)}</span>
                </span>
                <ChevronForward className="h-4 w-4 shrink-0 text-muted-foreground" />
              </button>
            </li>
          );
        })}
      </ul>
      {viewing && <ResultsSheet key={viewing.id} assignment={viewing} topic={{ name: viewing.title ?? "แบบฝึกหัด" }} row={viewing} onClose={() => setViewing(null)} />}
    </>
  );
}
