import { useMemo, useState } from "react";
import { Search, X } from "@/components/icons";
import { Chip, ColorDot, RoomBadge } from "@/components/SportsParts";
import { useToast } from "@/components/Toast";
import { Card, EmptyState, Input } from "@/components/ui";
import { gradesLabel, quotaLabel } from "@/components/SportsEventsTab";
import { useAddAthlete, useRemoveAthlete, type SportsDayData, type SportsRosterStudent } from "@/hooks/useSportsDay";
import type { GradeLevel } from "@/lib/database.types";
import { GENDER_LABEL, eventLimit, eventWarnings, fillByColor } from "@/lib/sportsDay";
import { cn } from "@/lib/utils";

const err = (e: unknown) => (e instanceof Error ? e.message : "บันทึกไม่สำเร็จ");
const SLOTS = 4; // empty seats drawn per color; the rest are counted

export function SportsAthletesTab({ data, students, grades, eventId, onEvent }: { data: SportsDayData; students: SportsRosterStudent[]; grades: GradeLevel[]; eventId: string; onEvent: (id: string) => void }) {
  const toast = useToast();
  const add = useAddAthlete();
  const remove = useRemoveAthlete();
  const [search, setSearch] = useState<Record<string, string>>({});
  const [q, setQ] = useState("");
  const byId = useMemo(() => new Map(students.map((s) => [s.id, s])), [students]);
  const colorOf = useMemo(() => new Map(data.members.map((m) => [m.student_id, m.color_id])), [data.members]);
  const perStudent = useMemo(() => {
    const n = new Map<string, number>();
    for (const a of data.athletes) n.set(a.student_id, (n.get(a.student_id) ?? 0) + 1);
    return n;
  }, [data.athletes]);

  if (data.events.length === 0 || data.colors.length === 0) return <EmptyState title="ยังไม่พร้อมลงชื่อนักกีฬา" description="ต้องมีทั้งสีและรายการแข่งขันก่อน" />;
  const event = data.events.find((e) => e.id === eventId) ?? data.events[0]!;
  const limit = eventLimit(event);
  const here = data.athletes.filter((a) => a.event_id === event.id);
  const entered = new Set(here.map((a) => a.student_id));
  const seats = limit * data.colors.length;
  const rail = data.events.filter((e) => !q.trim() || e.name.toLowerCase().includes(q.trim().toLowerCase()));

  return (
    <div className="grid gap-4 lg:grid-cols-[17rem_minmax(0,1fr)]">
      <aside className="min-w-0 space-y-2 lg:sticky lg:top-0 lg:max-h-[calc(100dvh-9rem)] lg:self-start lg:overflow-y-auto">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="!pl-8" placeholder="ค้นหารายการ" value={q} onChange={(e) => setQ(e.target.value)} aria-label="ค้นหารายการ" />
        </div>
        <ul className="flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:gap-1 lg:overflow-visible lg:pb-0">
          {rail.map((e) => {
            const n = data.athletes.filter((a) => a.event_id === e.id).length;
            const cap = eventLimit(e) * data.colors.length;
            const on = e.id === event.id;
            return (
              <li key={e.id} className="shrink-0 lg:shrink">
                <button type="button" aria-current={on} onClick={() => onEvent(e.id)} className={cn("flex w-full min-w-[10rem] flex-col gap-1 rounded-xl border px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring", on ? "border-accent bg-accent-soft" : "border-border bg-card hover:bg-muted")}>
                  <span className={cn("truncate text-sm font-medium", on && "text-accent")}>{e.name}</span>
                  <span className="flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="min-w-0 flex-1 truncate">{GENDER_LABEL[e.gender]} · {gradesLabel(e.gradeLevelIds, grades)}</span>
                    <span className="tabular-nums">{n}/{cap}</span>
                  </span>
                  <span className="h-1 overflow-hidden rounded-full bg-secondary"><span className="block h-full rounded-full bg-foreground/60" style={{ width: `${Math.min(100, (n / cap) * 100)}%` }} /></span>
                </button>
              </li>
            );
          })}
          {rail.length === 0 && <li className="px-1 py-3 text-sm text-muted-foreground">ไม่พบรายการ</li>}
        </ul>
      </aside>

      <section className="min-w-0 space-y-3" aria-label={`นักกีฬา ${event.name}`}>
        <div>
          <h2 className="text-lg font-semibold">{event.name}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <Chip>{GENDER_LABEL[event.gender]}</Chip>
            <Chip>{gradesLabel(event.gradeLevelIds, grades)}</Chip>
            <Chip>สีละ {quotaLabel(event)}</Chip>
            <span className="text-xs tabular-nums text-muted-foreground">ลงแล้ว {here.length} จาก {seats} ที่นั่ง</span>
          </div>
        </div>

        <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
          {data.colors.map((c) => {
            const mine = here.filter((a) => colorOf.get(a.student_id) === c.id);
            const n = fillByColor(event.id, here, colorOf).get(c.id) ?? 0;
            const full = n >= limit;
            const t = (search[c.id] ?? "").trim().toLowerCase();
            const candidates = t ? students.filter((s) => colorOf.get(s.id) === c.id && !entered.has(s.id) && (s.name.toLowerCase().includes(t) || s.code.includes(t))).slice(0, 6) : [];
            const pick = (id: string) => add.mutate({ eventId: event.id, studentId: id }, { onSuccess: () => setSearch((x) => ({ ...x, [c.id]: "" })), onError: (e) => toast(err(e), "error") });
            const empty = Math.max(0, limit - n);
            return (
              <Card key={c.id} className="flex min-w-0 flex-col overflow-hidden p-0">
                <div className="h-1.5" style={{ background: c.hex }} />
                <div className="flex items-center gap-2 px-3 pb-1 pt-2.5">
                  <ColorDot hex={c.hex} />
                  <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">{c.name}</h3>
                  <span className={cn("text-xs tabular-nums", full ? "font-semibold text-success" : "text-muted-foreground")}>{full ? "ครบ " : ""}{n}/{limit}</span>
                </div>
                <ul className="flex-1 space-y-0.5 px-1.5 pb-1">
                  {mine.map((a) => {
                    const s = byId.get(a.student_id);
                    const warn = s ? eventWarnings(event, event.gradeLevelIds, s) : [];
                    const times = perStudent.get(a.student_id) ?? 1;
                    return (
                      <li key={a.id} className="flex items-start gap-1.5 rounded-lg px-1.5 py-1 hover:bg-muted">
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm">{s?.name ?? "นักเรียน (ไม่อยู่ในปีนี้)"}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1">
                            {s && <RoomBadge label={s.room} gradeCode={s.gradeCode} />}
                            {times > 1 && <Chip>ลง {times} รายการ</Chip>}
                            {warn.map((w) => <Chip key={w} tone="warning">{w}</Chip>)}
                          </div>
                        </div>
                        <button type="button" aria-label={`เอา ${s?.name ?? "นักเรียน"} ออก`} className="tappable rounded-md p-1.5 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" disabled={remove.isPending} onClick={() => remove.mutate(a.id, { onError: (e) => toast(err(e), "error") })}><X className="h-4 w-4" /></button>
                      </li>
                    );
                  })}
                  {Array.from({ length: Math.min(empty, SLOTS) }, (_, i) => (
                    <li key={`slot${i}`} className="mx-1.5 my-1 flex h-8 items-center rounded-lg border border-dashed border-border px-2 text-xs text-muted-foreground/70">ว่าง</li>
                  ))}
                  {empty > SLOTS && <li className="px-3 py-1 text-xs text-muted-foreground">และว่างอีก {empty - SLOTS} ที่</li>}
                </ul>
                {!full && (
                  <div className="border-t border-border p-2">
                    <Input placeholder={`เพิ่มคนสี${c.name}: ชื่อ / เลขประจำตัว`} aria-label={`เพิ่มนักกีฬาสี${c.name}`} value={search[c.id] ?? ""} onChange={(e) => setSearch((x) => ({ ...x, [c.id]: e.target.value }))} />
                    {t && candidates.length === 0 && <p className="px-2 pt-2 text-xs text-muted-foreground">ไม่พบนักเรียนสี{c.name}ที่ตรงกับคำค้น</p>}
                    {candidates.map((s) => {
                      const warn = eventWarnings(event, event.gradeLevelIds, s);
                      return (
                        <button key={s.id} type="button" disabled={add.isPending} onClick={() => pick(s.id)} className="mt-1 flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
                          <span className="min-w-0 flex-1 truncate">{s.name}</span>
                          {warn.length > 0 && <Chip tone="warning">{warn[0]}</Chip>}
                          <RoomBadge label={s.room} gradeCode={s.gradeCode} />
                        </button>
                      );
                    })}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      </section>
    </div>
  );
}
