import { useMemo, useState } from "react";
import { ChevronForward, PencilIcon, Plus, Search, TrashIcon } from "@/components/icons";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Sheet } from "@/components/Sheet";
import { ViewToggle, defaultView } from "@/components/ViewToggle";
import { Chip, ColorDot } from "@/components/SportsParts";
import { useToast } from "@/components/Toast";
import { Button, Card, EmptyState, Field, Input, Select } from "@/components/ui";
import { useDeleteSportsEvent, useSaveSportsEvent, type SportsDayData, type SportsEventDraft, type SportsEventRow } from "@/hooks/useSportsDay";
import type { GradeLevel, SportsDay, SportsEventGender, SportsEventKind } from "@/lib/database.types";
import { gradeShortLabel } from "@/lib/gradeLevels";
import { cn } from "@/lib/utils";
import { GENDER_LABEL, eventLimit, fillByColor } from "@/lib/sportsDay";

const err = (e: unknown) => (e instanceof Error ? e.message : "บันทึกไม่สำเร็จ");
const EMPTY: SportsEventDraft = { name: "", gender: "mixed", kind: "individual", team_size: null, quota: 1, gradeLevelIds: [] };

export const gradesLabel = (ids: string[], grades: GradeLevel[]) => (ids.length === 0 ? "ทุกระดับชั้น" : grades.filter((g) => ids.includes(g.id)).map((g) => gradeShortLabel(g.code)).join(", "));
export const quotaLabel = (e: Pick<SportsEventRow, "kind" | "quota" | "team_size">) => (e.kind === "team" ? `${e.quota} ทีม (ทีมละ ${e.team_size} คน)` : `${e.quota} คน`);

export function SportsEventsTab({ day, data, grades, onOpen }: { day: SportsDay; data: SportsDayData; grades: GradeLevel[]; onOpen: (eventId: string) => void }) {
  const toast = useToast();
  const del = useDeleteSportsEvent();
  const [editing, setEditing] = useState<{ id?: string; draft: SportsEventDraft } | null>(null);
  const [deleting, setDeleting] = useState<SportsEventRow | null>(null);
  const [q, setQ] = useState("");
  const [gender, setGender] = useState<SportsEventGender | "">("");
  const [view, setView] = useState<"cards" | "table">(defaultView);
  const colorOf = useMemo(() => new Map(data.members.map((m) => [m.student_id, m.color_id])), [data.members]);
  const entered = (id: string) => data.athletes.filter((a) => a.event_id === id).length;
  const edit = (e: SportsEventRow) => { const { gradeLevelIds, name, gender, kind, team_size, quota } = e; setEditing({ id: e.id, draft: { name, gender, kind, team_size, quota, gradeLevelIds } }); };
  const shown = data.events.filter((e) => (!gender || e.gender === gender) && (!q.trim() || e.name.toLowerCase().includes(q.trim().toLowerCase())));

  return (
    <div className="space-y-3">
      <div className="toolbar">
        <div className="relative w-full min-w-0 sm:max-w-xs sm:flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="!pl-8" placeholder="ค้นหารายการ" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div role="group" aria-label="กรองตามเพศ" className="flex rounded-lg bg-secondary p-0.5">
          {([["", "ทั้งหมด"], ["male", "ชาย"], ["female", "หญิง"], ["mixed", "ผสม"]] as const).map(([v, label]) => (
            <button key={v} type="button" aria-pressed={gender === v} onClick={() => setGender(v)} className={cn("h-7 rounded-md px-3 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring", gender === v ? "bg-card font-medium shadow-card" : "text-muted-foreground hover:text-foreground")}>{label}</button>
          ))}
        </div>
        <ViewToggle value={view} onChange={setView} className="ml-auto hidden lg:flex" />
        <Button size="sm" className="max-lg:ml-auto" onClick={() => setEditing({ draft: EMPTY })}><Plus className="h-4 w-4" />เพิ่มรายการ</Button>
      </div>

      {data.events.length === 0 ? (
        <EmptyState title="ยังไม่มีรายการแข่งขัน" description="เพิ่มรายการ เช่น วิ่ง 100 ม. ชาย ม.ต้น หรือ ฟุตบอล ทีมละ 11 คน" />
      ) : shown.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">ไม่พบรายการตามตัวกรองนี้</p>
      ) : (
        <div className={cn("grid gap-3 sm:grid-cols-2 2xl:grid-cols-3", view === "table" && "lg:hidden")}>
          {shown.map((e) => {
            const limit = eventLimit(e);
            const fill = fillByColor(e.id, data.athletes, colorOf);
            const open = data.colors.filter((c) => (fill.get(c.id) ?? 0) < limit).length;
            return (
              <Card key={e.id} className="flex min-w-0 flex-col gap-3 p-4">
                <div className="flex items-start gap-1">
                  <div className="min-w-0 flex-1">
                    <h3 className="truncate text-[15px] font-semibold">{e.name}</h3>
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      <Chip>{GENDER_LABEL[e.gender]}</Chip>
                      <Chip>{e.kind === "team" ? `ทีม ${e.team_size} คน` : "เดี่ยว"}</Chip>
                      <Chip>{gradesLabel(e.gradeLevelIds, grades)}</Chip>
                    </div>
                  </div>
                  <Button size="icon" variant="ghost" aria-label={`แก้ไข ${e.name}`} onClick={() => edit(e)}><PencilIcon className="h-4 w-4" /></Button>
                  <Button size="icon" variant="ghost" aria-label={`ลบ ${e.name}`} onClick={() => setDeleting(e)}><TrashIcon className="h-4 w-4" /></Button>
                </div>

                <div>
                  <div className="mb-1.5 flex items-baseline justify-between text-xs text-muted-foreground">
                    <span>สีละ {quotaLabel(e)}</span>
                    <span className="tabular-nums">{entered(e.id)} คนลงแล้ว</span>
                  </div>
                  <ul className="space-y-1">
                    {data.colors.map((c) => {
                      const n = fill.get(c.id) ?? 0;
                      return (
                        <li key={c.id} className="flex items-center gap-2 text-xs">
                          <ColorDot hex={c.hex} />
                          <span className="w-14 shrink-0 truncate">{c.name}</span>
                          <span className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-secondary" role="img" aria-label={`${c.name} ${n} จาก ${limit}`}>
                            <span className="block h-full rounded-full transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${Math.min(100, (n / limit) * 100)}%`, background: c.hex }} />
                          </span>
                          <span className={cn("w-9 shrink-0 text-right tabular-nums", n >= limit ? "font-medium text-success" : "text-muted-foreground")}>{n}/{limit}</span>
                        </li>
                      );
                    })}
                  </ul>
                </div>

                <Button size="sm" variant="tinted" className="mt-auto self-start" onClick={() => onOpen(e.id)}>
                  {open === 0 && data.colors.length > 0 ? "ครบทุกสี · ดูรายชื่อ" : "ลงชื่อนักกีฬา"}<ChevronForward className="h-4 w-4" />
                </Button>
              </Card>
            );
          })}
        </div>
      )}
      {view === "table" && shown.length > 0 && (
        <Card className="hidden overflow-hidden p-0 lg:block">
          <div className="table-panel rounded-none border-0 shadow-none">
            <div className="table-panel-scroll scrollbar-hidden">
              <table className="w-full text-[13px]">
                <thead className="text-left text-xs">
                  <tr>
                    <th className="px-4 py-3">รายการ</th>
                    <th className="px-4 py-3">เพศ</th>
                    <th className="px-4 py-3">ระดับชั้น</th>
                    <th className="px-4 py-3">โควตาต่อสี</th>
                    <th className="px-4 py-3">นักกีฬาแต่ละสี</th>
                    <th className="w-44 px-4 py-3" />
                  </tr>
                </thead>
                <tbody>
                  {shown.map((e) => {
                    const limit = eventLimit(e);
                    const fill = fillByColor(e.id, data.athletes, colorOf);
                    return (
                      <tr key={e.id} className="h-14 border-t border-border first:border-t-0">
                        <td className="px-4 py-0">
                          <p className="truncate text-sm font-medium">{e.name}</p>
                          <p className="text-xs text-muted-foreground">{e.kind === "team" ? `ทีม ${e.team_size} คน` : "เดี่ยว"} · ลงแล้ว {entered(e.id)} คน</p>
                        </td>
                        <td className="px-4 py-0"><Chip>{GENDER_LABEL[e.gender]}</Chip></td>
                        <td className="px-4 py-0 text-muted-foreground">{gradesLabel(e.gradeLevelIds, grades)}</td>
                        <td className="px-4 py-0">{quotaLabel(e)}</td>
                        <td className="px-4 py-0">
                          <div className="flex flex-wrap gap-1.5">
                            {data.colors.map((c) => {
                              const n = fill.get(c.id) ?? 0;
                              return (
                                <span key={c.id} title={c.name} className={cn("inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs tabular-nums", n >= limit ? "bg-success/10 font-medium text-success" : "bg-secondary text-muted-foreground")}>
                                  <ColorDot hex={c.hex} />{n}/{limit}
                                </span>
                              );
                            })}
                          </div>
                        </td>
                        <td className="px-4 py-0">
                          <div className="flex items-center justify-end gap-0.5">
                            <Button size="sm" variant="tinted" onClick={() => onOpen(e.id)}>ลงชื่อ</Button>
                            <Button size="icon" variant="ghost" aria-label={`แก้ไข ${e.name}`} onClick={() => edit(e)}><PencilIcon className="h-4 w-4" /></Button>
                            <Button size="icon" variant="ghost" aria-label={`ลบ ${e.name}`} onClick={() => setDeleting(e)}><TrashIcon className="h-4 w-4" /></Button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </Card>
      )}
      <EventSheet dayId={day.id} value={editing} grades={grades} onClose={() => setEditing(null)} />
      <ConfirmDialog
        open={!!deleting}
        title={`ลบรายการ ${deleting?.name ?? ""}?`}
        description={deleting && entered(deleting.id) > 0 ? `รายชื่อนักกีฬา ${entered(deleting.id)} คนในรายการนี้จะถูกลบด้วย` : undefined}
        pending={del.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={() => deleting && del.mutate(deleting.id, { onSuccess: () => setDeleting(null), onError: (e) => { toast(err(e), "error"); setDeleting(null); } })}
      />
    </div>
  );
}

function EventSheet({ dayId, value, grades, onClose }: { dayId: string; value: { id?: string; draft: SportsEventDraft } | null; grades: GradeLevel[]; onClose: () => void }) {
  const toast = useToast();
  const save = useSaveSportsEvent();
  const [d, setD] = useState<SportsEventDraft>(EMPTY);
  const [seen, setSeen] = useState<typeof value>(null);
  if (value !== seen) {
    setSeen(value);
    if (value) setD(value.draft);
  }
  const set = (p: Partial<SportsEventDraft>) => setD((x) => ({ ...x, ...p }));
  const toggle = (id: string) => set({ gradeLevelIds: d.gradeLevelIds.includes(id) ? d.gradeLevelIds.filter((g) => g !== id) : [...d.gradeLevelIds, id] });
  const valid = d.name.trim() && d.quota >= 1 && (d.kind === "individual" || (d.team_size ?? 0) >= 2);
  return (
    <Sheet
      open={!!value}
      onOpenChange={(o) => !o && onClose()}
      title={value?.id ? "แก้ไขรายการ" : "เพิ่มรายการแข่งขัน"}
      footer={<Button className="w-full" disabled={!valid || save.isPending} onClick={() => save.mutate({ id: value?.id, dayId, draft: d }, { onSuccess: onClose, onError: (e) => toast(err(e), "error") })}>บันทึก</Button>}
    >
      <div className="space-y-3">
        <Field label="ชื่อรายการ" required><Input value={d.name} onChange={(e) => set({ name: e.target.value })} placeholder="เช่น วิ่ง 100 ม." /></Field>
        <Field label="เพศ">
          <Select value={d.gender} onChange={(e) => set({ gender: e.target.value as SportsEventGender })}>
            {(Object.keys(GENDER_LABEL) as SportsEventGender[]).map((g) => <option key={g} value={g}>{GENDER_LABEL[g]}</option>)}
          </Select>
        </Field>
        <Field label="ประเภท">
          <Select value={d.kind} onChange={(e) => { const kind = e.target.value as SportsEventKind; set({ kind, team_size: kind === "team" ? (d.team_size ?? 2) : null }); }}>
            <option value="individual">เดี่ยว</option>
            <option value="team">ทีม</option>
          </Select>
        </Field>
        {d.kind === "team" && <Field label="ผู้เล่นต่อทีม" required><Input type="number" min={2} value={d.team_size ?? ""} onChange={(e) => set({ team_size: e.target.value ? Number(e.target.value) : null })} /></Field>}
        <Field label={d.kind === "team" ? "โควตา (ทีมต่อสี)" : "โควตา (คนต่อสี)"} required><Input type="number" min={1} value={d.quota} onChange={(e) => set({ quota: Number(e.target.value) })} /></Field>
        <div>
          <div className="mb-1 text-sm">ระดับชั้น <span className="text-xs text-muted-foreground">(ไม่เลือก = ทุกระดับ)</span></div>
          <div className="flex flex-wrap gap-1.5">
            {grades.map((g) => (
              <button key={g.id} type="button" aria-pressed={d.gradeLevelIds.includes(g.id)} onClick={() => toggle(g.id)} className={cn("rounded-full border px-2.5 py-1 text-xs", d.gradeLevelIds.includes(g.id) ? "border-accent bg-accent-soft text-accent" : "border-border text-muted-foreground hover:bg-muted")}>
                {gradeShortLabel(g.code)}
              </button>
            ))}
          </div>
        </div>
      </div>
    </Sheet>
  );
}
