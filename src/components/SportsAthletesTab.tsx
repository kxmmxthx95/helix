import { useMemo, useState } from "react";
import { Search, X } from "@/components/icons";
import { Chip, ColorDot, GenderBadge, RoomBadge } from "@/components/SportsParts";
import { useToast } from "@/components/Toast";
import { Avatar, Card, EmptyState, Input, Select } from "@/components/ui";
import { gradeCodes, gradesLabel, quotaLabel } from "@/components/SportsEventsTab";
import { useAddAthlete, useMoveAthlete, useRemoveAthlete, type SportsDayData, type SportsRosterStudent } from "@/hooks/useSportsDay";
import type { GradeLevel, SportsAthlete } from "@/lib/database.types";
import { GENDER_LABEL, eventLimit, eventWarnings, gradeSpan, teamBadge, teamState } from "@/lib/sportsDay";
import { cn } from "@/lib/utils";

const err = (e: unknown) => (e instanceof Error ? e.message : "บันทึกไม่สำเร็จ");
const SLOTS = 4; // empty seats drawn per color; the rest are counted

export function SportsAthletesTab({ data, students, grades, eventId, onEvent }: { data: SportsDayData; students: SportsRosterStudent[]; grades: GradeLevel[]; eventId: string; onEvent: (id: string) => void }) {
  const toast = useToast();
  const add = useAddAthlete();
  const move = useMoveAthlete();
  const remove = useRemoveAthlete();
  const [search, setSearch] = useState<Record<string, string>>({});
  const [colorId, setColorId] = useState("");
  const [teamPick, setTeamPick] = useState<Record<string, number>>({}); // color id -> team index (0-based) the teacher chose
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
  const isTeam = event.kind === "team";
  const here = data.athletes.filter((a) => a.event_id === event.id);
  const entered = new Set(here.map((a) => a.student_id));
  const seats = limit * data.colors.length;
  const rail = data.events.filter((e) => !q.trim() || e.name.toLowerCase().includes(q.trim().toLowerCase()));
  const colorAthletes = (colorId: string): SportsAthlete[] => here.filter((a) => colorOf.get(a.student_id) === colorId);
  /** Progress of an event as one number pair: team events count complete teams, individual events count people. */
  const progress = (e: typeof event) => {
    const athletes = data.athletes.filter((a) => a.event_id === e.id);
    if (e.kind !== "team") return { n: athletes.length, of: eventLimit(e) * data.colors.length };
    const complete = data.colors.reduce((sum, c) => sum + teamState(e, athletes.filter((a) => colorOf.get(a.student_id) === c.id)).complete, 0);
    return { n: complete, of: e.quota * data.colors.length };
  };
  const top = progress(event);
  /** How far one color is in an event, 0..1: complete teams over the quota for a team event, people over seats for an individual one. */
  const colorRatio = (e: typeof event, colorId: string) => {
    const athletes = data.athletes.filter((a) => a.event_id === e.id && colorOf.get(a.student_id) === colorId);
    return e.kind === "team" ? teamState(e, athletes).complete / e.quota : Math.min(1, athletes.length / eventLimit(e));
  };
  const color = data.colors.find((c) => c.id === colorId) ?? data.colors[0]!;
  const mine = colorAthletes(color.id);
  const st = teamState(event, mine);
  // The team a new athlete goes to: the teacher's choice while it still has room, else the team being filled.
  const chosen = teamPick[color.id];
  const target = chosen !== undefined && st.counts[chosen]! < st.cap ? chosen : st.current;
  const full = target < 0;
  const t = (search[color.id] ?? "").trim().toLowerCase();
  const candidates = t ? students.filter((s) => colorOf.get(s.id) === color.id && !entered.has(s.id) && (s.name.toLowerCase().includes(t) || s.code.includes(t))).slice(0, 6) : [];
  const err2 = (e: unknown) => toast(err(e), "error");
  // Individual events: one seat per team, filled in order; the first empty seat takes the next person.
  const seatFor = (): number => {
    const taken = new Set(mine.map((a) => a.team_no));
    for (let k = 1; k <= event.quota; k++) if (!taken.has(k)) return k;
    return 0;
  };
  const pick = (id: string) => {
    const teamNo = isTeam ? target + 1 : seatFor();
    add.mutate({ eventId: event.id, studentId: id, teamNo }, { onSuccess: () => setSearch((x) => ({ ...x, [color.id]: "" })), onError: err2 });
  };
  const ofTeam = (k: number) => mine.filter((a) => a.team_no === k + 1);
  const teamRow = (a: SportsAthlete) => {
    const s = byId.get(a.student_id);
    const warn = s ? eventWarnings(event, event.gradeLevelIds, s) : [];
    const times = perStudent.get(a.student_id) ?? 1;
    return (
      <li key={a.id} className="flex items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-muted">
        <Avatar name={s?.name ?? "?"} src={s?.avatar} className="h-9 w-9 text-xs" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">{s?.name ?? "นักเรียน (ไม่อยู่ในปีนี้)"}</div>
          <div className="font-mono text-xs tabular-nums text-muted-foreground">{s?.code}</div>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-1">
          {warn.map((w) => <Chip key={w} tone="warning">{w}</Chip>)}
          {times > 1 && <Chip>ลง {times} รายการ</Chip>}
          {s && <RoomBadge label={s.room} gradeCode={s.gradeCode} />}
        </div>
        {isTeam && (
          <Select
            aria-label={`ทีมของ ${s?.name ?? "นักเรียน"}`}
            value={String(a.team_no)}
            disabled={move.isPending}
            className="w-28 shrink-0"
            onChange={(e) => move.mutate({ id: a.id, teamNo: Number(e.target.value) }, { onError: err2 })}
          >
            {Array.from({ length: event.quota }, (_, k) => {
              const others = st.counts[k]! - (a.team_no === k + 1 ? 1 : 0);
              return <option key={k} value={k + 1} disabled={others >= st.cap && a.team_no !== k + 1}>ทีม {k + 1}</option>;
            })}
          </Select>
        )}
        <button type="button" aria-label={`เอา ${s?.name ?? "นักเรียน"} ออก`} className="tappable rounded-md p-1.5 text-muted-foreground outline-none hover:bg-secondary hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring" disabled={remove.isPending} onClick={() => remove.mutate(a.id, { onError: err2 })}><X className="h-4 w-4" /></button>
      </li>
    );
  };
  const tabBadge = (c: typeof color) => {
    const cs = teamState(event, colorAthletes(c.id));
    if (isTeam) return teamBadge(cs);
    const n = colorAthletes(c.id).length;
    return { n, of: limit, done: n >= limit };
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[17rem_minmax(0,1fr)]">
      <aside className="min-w-0 space-y-2 lg:sticky lg:top-0 lg:max-h-[calc(100dvh-9rem)] lg:self-start lg:overflow-y-auto">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="!pl-8" placeholder="ค้นหารายการ" value={q} onChange={(e) => setQ(e.target.value)} aria-label="ค้นหารายการ" />
        </div>
        <ul className="flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:gap-1 lg:overflow-visible lg:pb-0">
          {rail.map((e) => {
            const { n, of: cap } = progress(e);
            const on = e.id === event.id;
            const done = n >= cap;
            return (
              <li key={e.id} className="shrink-0 lg:shrink">
                <button type="button" aria-current={on} onClick={() => onEvent(e.id)} className={cn("flex w-full min-w-[12rem] flex-col gap-2 rounded-xl border px-3 py-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring", on ? "border-accent bg-accent-soft" : "border-border bg-card hover:bg-muted")}>
                  <span className="flex items-start gap-2">
                    <span className={cn("min-w-0 flex-1 text-sm font-semibold leading-snug", on && "text-accent")}>{e.name}</span>
                    {done ? <span className="shrink-0 rounded-full bg-success/10 px-2 py-0.5 text-[11px] font-medium text-success">ครบ</span> : <span className="shrink-0 pt-0.5 text-xs tabular-nums text-muted-foreground">{n}/{cap}</span>}
                  </span>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <GenderBadge gender={e.gender} label={GENDER_LABEL[e.gender]} />
                    <span className="min-w-0 truncate text-xs text-muted-foreground">{e.kind === "team" ? `ทีมละ ${e.team_size} คน` : "เดี่ยว"} · {gradeSpan(gradeCodes(e.gradeLevelIds, grades))}</span>
                  </span>
                  <span className="flex gap-1" role="img" aria-label={data.colors.map((c) => `${c.name} ${Math.round(colorRatio(e, c.id) * 100)}%`).join(", ")}>
                    {data.colors.map((c) => (
                      <span key={c.id} className="h-1.5 flex-1 overflow-hidden rounded-full bg-secondary">
                        <span className="block h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${colorRatio(e, c.id) * 100}%`, background: c.hex }} />
                      </span>
                    ))}
                  </span>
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
            <span className="text-xs tabular-nums text-muted-foreground">
              {isTeam ? `ทีมครบ ${top.n} จาก ${top.of} ทีม · ผู้เล่น ${here.length} คน` : `ลงแล้ว ${here.length} จาก ${seats} ที่นั่ง`}
            </span>
          </div>
        </div>

        <div role="tablist" aria-label="สี" className="flex gap-1 overflow-x-auto border-b border-border">
          {data.colors.map((c) => {
            const b = tabBadge(c);
            const on = c.id === color.id;
            return (
              <button
                key={c.id}
                id={`ath-tab-${c.id}`}
                role="tab"
                aria-selected={on}
                aria-controls="ath-panel"
                onClick={() => setColorId(c.id)}
                className={cn("-mb-px flex min-w-[7.5rem] flex-1 items-center justify-center gap-2 whitespace-nowrap border-b-2 px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring", on ? "font-semibold text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
                style={on ? { borderBottomColor: c.hex } : undefined}
              >
                <ColorDot hex={c.hex} />
                {c.name}
                <span className={cn("rounded-full px-1.5 text-xs tabular-nums", b.done ? "bg-success/10 text-success" : "bg-secondary")}>{b.n}/{b.of}</span>
              </button>
            );
          })}
        </div>

        <Card id="ath-panel" role="tabpanel" aria-labelledby={`ath-tab-${color.id}`} className="overflow-hidden p-0">
          <div className="h-1.5" style={{ background: color.hex }} />
          <div className="flex items-center gap-2 px-4 pb-1 pt-3">
            <h3 className="min-w-0 flex-1 truncate text-[15px] font-semibold">{color.name}</h3>
            {isTeam ? (
              <span className={cn("text-sm tabular-nums", st.complete === event.quota ? "font-semibold text-success" : "text-muted-foreground")}>
                {st.complete === event.quota ? "ครบทุกทีม " : ""}ทีมครบ {st.complete}/{event.quota}
              </span>
            ) : (
              <span className={cn("text-sm tabular-nums", mine.length >= limit ? "font-semibold text-success" : "text-muted-foreground")}>{mine.length}/{limit}</span>
            )}
          </div>

          {!full ? (
            <div className="space-y-2 px-4 pb-2 pt-1">
              <div className="flex flex-wrap items-center gap-2">
                <Input className="min-w-0 flex-1" placeholder={`เพิ่มนักกีฬาสี${color.name}: ค้นหาชื่อ / เลขประจำตัว`} aria-label={`เพิ่มนักกีฬาสี${color.name}`} value={search[color.id] ?? ""} onChange={(e) => setSearch((x) => ({ ...x, [color.id]: e.target.value }))} />
                {isTeam && (
                  <Select aria-label="เพิ่มเข้าทีม" className="w-40 shrink-0" value={String(target)} onChange={(e) => setTeamPick((x) => ({ ...x, [color.id]: Number(e.target.value) }))}>
                    {Array.from({ length: event.quota }, (_, k) => (
                      <option key={k} value={k} disabled={st.counts[k]! >= st.cap}>ทีม {k + 1} ({st.counts[k]}/{st.cap})</option>
                    ))}
                  </Select>
                )}
              </div>
              {t && candidates.length === 0 && <p className="px-1 pt-1 text-xs text-muted-foreground">ไม่พบนักเรียนสี{color.name}ที่ตรงกับคำค้น</p>}
              {candidates.map((s) => {
                const warn = eventWarnings(event, event.gradeLevelIds, s);
                return (
                  <button key={s.id} type="button" disabled={add.isPending} onClick={() => pick(s.id)} className="flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left text-sm outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring">
                    <Avatar name={s.name} src={s.avatar} className="h-8 w-8 text-[11px]" />
                    <span className="min-w-0 flex-1 truncate">{s.name}</span>
                    {warn.map((w) => <Chip key={w} tone="warning">{w}</Chip>)}
                    <RoomBadge label={s.room} gradeCode={s.gradeCode} />
                  </button>
                );
              })}
            </div>
          ) : (
            <p className="px-4 pb-2 pt-1 text-xs text-muted-foreground">ครบทุกทีมของสี{color.name}แล้ว เอาคนออกก่อนจึงจะเพิ่มได้</p>
          )}

          {isTeam ? (
            <div className="border-t border-border">
              {Array.from({ length: event.quota }, (_, k) => {
                const members = ofTeam(k);
                const done = members.length >= st.cap;
                return (
                  <section key={k} aria-label={`ทีม ${k + 1}`} className="border-b border-border/60 last:border-b-0">
                    <div className={cn("flex items-center gap-2 px-4 pt-2.5 text-xs", done ? "text-success" : "text-muted-foreground")}>
                      <span className="font-semibold">ทีม {k + 1}</span>
                      <span className="tabular-nums">{members.length}/{st.cap}</span>
                      {done && <span>ครบ</span>}
                    </div>
                    <ul className="space-y-0.5 px-2 py-1">
                      {members.map(teamRow)}
                      {Array.from({ length: st.cap - members.length }, (_, i) => (
                        <li key={`slot${i}`} className="mx-2 my-1 flex h-10 items-center rounded-lg border border-dashed border-border px-3 text-xs text-muted-foreground/70">ว่าง</li>
                      ))}
                    </ul>
                  </section>
                );
              })}
            </div>
          ) : (
            <ul className="space-y-0.5 border-t border-border px-2 py-2">
              {mine.map(teamRow)}
              {Array.from({ length: Math.min(Math.max(0, limit - mine.length), SLOTS) }, (_, i) => (
                <li key={`slot${i}`} className="mx-2 my-1 flex h-10 items-center rounded-lg border border-dashed border-border px-3 text-xs text-muted-foreground/70">ว่าง</li>
              ))}
            </ul>
          )}
        </Card>
      </section>
    </div>
  );
}
