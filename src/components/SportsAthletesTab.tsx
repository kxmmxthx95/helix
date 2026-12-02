import { useMemo, useState } from "react";
import { Plus, X } from "@/components/icons";
import { useToast } from "@/components/Toast";
import { Card, EmptyState, Input, Select } from "@/components/ui";
import { useAddAthlete, useRemoveAthlete, type SportsDayData, type SportsRosterStudent } from "@/hooks/useSportsDay";
import { eventLimit, eventWarnings } from "@/lib/sportsDay";
import { gradesLabel, quotaLabel } from "@/components/SportsEventsTab";
import { GENDER_LABEL } from "@/lib/sportsDay";
import type { GradeLevel } from "@/lib/database.types";
import { cn } from "@/lib/utils";

const err = (e: unknown) => (e instanceof Error ? e.message : "บันทึกไม่สำเร็จ");

export function SportsAthletesTab({ data, students, grades }: { data: SportsDayData; students: SportsRosterStudent[]; grades: GradeLevel[] }) {
  const toast = useToast();
  const add = useAddAthlete();
  const remove = useRemoveAthlete();
  const [eventId, setEventId] = useState("");
  const [search, setSearch] = useState<Record<string, string>>({});
  const event = data.events.find((e) => e.id === eventId) ?? data.events[0];
  const byId = useMemo(() => new Map(students.map((s) => [s.id, s])), [students]);
  const colorOf = useMemo(() => new Map(data.members.map((m) => [m.student_id, m.color_id])), [data.members]);
  const perStudent = useMemo(() => {
    const n = new Map<string, number>();
    for (const a of data.athletes) n.set(a.student_id, (n.get(a.student_id) ?? 0) + 1);
    return n;
  }, [data.athletes]);

  if (data.events.length === 0 || data.colors.length === 0) return <EmptyState title="ยังไม่พร้อมลงชื่อนักกีฬา" description="ต้องมีทั้งสีและรายการแข่งขันก่อน" />;
  if (!event) return null;
  const limit = eventLimit(event);
  const here = data.athletes.filter((a) => a.event_id === event.id);
  const entered = new Set(here.map((a) => a.student_id));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Select value={event.id} onChange={(e) => setEventId(e.target.value)} aria-label="รายการแข่งขัน" className="max-w-xs">
          {data.events.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
        </Select>
        <span className="text-sm text-muted-foreground">{GENDER_LABEL[event.gender]} · {gradesLabel(event.gradeLevelIds, grades)} · สีละ {quotaLabel(event)}</span>
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        {data.colors.map((c) => {
          const mine = here.filter((a) => colorOf.get(a.student_id) === c.id);
          const full = mine.length >= limit;
          const t = (search[c.id] ?? "").trim().toLowerCase();
          const candidates = t
            ? students.filter((s) => colorOf.get(s.id) === c.id && !entered.has(s.id) && (s.name.toLowerCase().includes(t) || s.code.includes(t))).slice(0, 8)
            : [];
          const pick = (id: string) => add.mutate({ eventId: event.id, studentId: id }, { onSuccess: () => setSearch((x) => ({ ...x, [c.id]: "" })), onError: (e) => toast(err(e), "error") });
          return (
            <Card key={c.id} className="space-y-2 p-3">
              <div className="flex items-center gap-2">
                <span className="h-4 w-4 rounded-full border border-border" style={{ background: c.hex }} />
                <span className="flex-1 font-medium">{c.name}</span>
                <span className={cn("text-xs tabular-nums", full ? "text-destructive" : "text-muted-foreground")}>{mine.length}/{limit}</span>
              </div>
              <ul className="space-y-1">
                {mine.map((a) => {
                  const s = byId.get(a.student_id);
                  const warn = s ? eventWarnings(event, event.gradeLevelIds, s) : [];
                  return (
                    <li key={a.id} className="flex items-start gap-1.5 text-sm">
                      <div className="min-w-0 flex-1">
                        <div className="truncate">{s?.name ?? "นักเรียน (ไม่อยู่ในปีนี้)"}</div>
                        <div className="text-xs text-muted-foreground">{s?.classroomName} · ลง {perStudent.get(a.student_id)} รายการ</div>
                        {warn.map((w) => <div key={w} className="text-xs text-amber-600 dark:text-amber-400">⚠ {w}</div>)}
                      </div>
                      <button type="button" aria-label="เอาออก" className="rounded p-1 text-muted-foreground hover:bg-muted" disabled={remove.isPending} onClick={() => remove.mutate(a.id, { onError: (e) => toast(err(e), "error") })}><X className="h-4 w-4" /></button>
                    </li>
                  );
                })}
                {mine.length === 0 && <li className="text-xs text-muted-foreground">ยังไม่มีนักกีฬา</li>}
              </ul>
              {!full && (
                <div className="space-y-1">
                  <Input placeholder="ค้นหาชื่อ / เลขประจำตัว เพื่อเพิ่ม" value={search[c.id] ?? ""} onChange={(e) => setSearch((x) => ({ ...x, [c.id]: e.target.value }))} />
                  {candidates.map((s) => {
                    const warn = eventWarnings(event, event.gradeLevelIds, s);
                    return (
                      <button key={s.id} type="button" disabled={add.isPending} onClick={() => pick(s.id)} className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1 text-left text-sm hover:bg-muted">
                        <Plus className="h-3.5 w-3.5 shrink-0" />
                        <span className="min-w-0 flex-1 truncate">{s.name} <span className="text-xs text-muted-foreground">{s.classroomName}</span></span>
                        {warn.length > 0 && <span className="text-xs text-amber-600 dark:text-amber-400" title={warn.join(", ")}>⚠</span>}
                      </button>
                    );
                  })}
                </div>
              )}
            </Card>
          );
        })}
      </div>
    </div>
  );
}
