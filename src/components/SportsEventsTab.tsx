import { useState } from "react";
import { PencilIcon, Plus, TrashIcon } from "@/components/icons";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Sheet } from "@/components/Sheet";
import { useToast } from "@/components/Toast";
import { Button, Card, EmptyState, Field, Input, Select } from "@/components/ui";
import { useDeleteSportsEvent, useSaveSportsEvent, type SportsDayData, type SportsEventDraft, type SportsEventRow } from "@/hooks/useSportsDay";
import type { GradeLevel, SportsDay, SportsEventGender, SportsEventKind } from "@/lib/database.types";
import { gradeShortLabel } from "@/lib/gradeLevels";
import { cn } from "@/lib/utils";
import { GENDER_LABEL } from "@/lib/sportsDay";

const err = (e: unknown) => (e instanceof Error ? e.message : "บันทึกไม่สำเร็จ");
const EMPTY: SportsEventDraft = { name: "", gender: "mixed", kind: "individual", team_size: null, quota: 1, gradeLevelIds: [] };

export const gradesLabel = (ids: string[], grades: GradeLevel[]) => (ids.length === 0 ? "ทุกระดับชั้น" : grades.filter((g) => ids.includes(g.id)).map((g) => gradeShortLabel(g.code)).join(", "));
export const quotaLabel = (e: Pick<SportsEventRow, "kind" | "quota" | "team_size">) => (e.kind === "team" ? `${e.quota} ทีม (ทีมละ ${e.team_size} คน)` : `${e.quota} คน`);

export function SportsEventsTab({ day, data, grades }: { day: SportsDay; data: SportsDayData; grades: GradeLevel[] }) {
  const toast = useToast();
  const del = useDeleteSportsEvent();
  const [editing, setEditing] = useState<{ id?: string; draft: SportsEventDraft } | null>(null);
  const [deleting, setDeleting] = useState<SportsEventRow | null>(null);
  const entered = (id: string) => data.athletes.filter((a) => a.event_id === id).length;

  return (
    <div className="space-y-3">
      <div className="flex justify-end"><Button size="sm" onClick={() => setEditing({ draft: EMPTY })}><Plus className="h-4 w-4" />เพิ่มรายการ</Button></div>
      {data.events.length === 0 ? (
        <EmptyState title="ยังไม่มีรายการแข่งขัน" description="เพิ่มรายการ เช่น วิ่ง 100 ม. ชาย ม.ต้น" />
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left text-xs text-muted-foreground">
                <th className="px-3 py-2">รายการ</th><th className="px-3 py-2">เพศ</th><th className="px-3 py-2">ระดับชั้น</th><th className="px-3 py-2">โควตาต่อสี</th><th className="px-3 py-2">นักกีฬา</th><th className="w-20" />
              </tr>
            </thead>
            <tbody>
              {data.events.map((e) => (
                <tr key={e.id} className="border-b border-border/60">
                  <td className="px-3 py-2 font-medium">{e.name}</td>
                  <td className="px-3 py-2">{GENDER_LABEL[e.gender]}</td>
                  <td className="px-3 py-2">{gradesLabel(e.gradeLevelIds, grades)}</td>
                  <td className="px-3 py-2">{quotaLabel(e)}</td>
                  <td className="px-3 py-2 tabular-nums">{entered(e.id)} คน</td>
                  <td className="px-2 py-1 text-right">
                    <Button size="icon" variant="ghost" aria-label={`แก้ไข ${e.name}`} onClick={() => { const { gradeLevelIds, name, gender, kind, team_size, quota } = e; setEditing({ id: e.id, draft: { name, gender, kind, team_size, quota, gradeLevelIds } }); }}><PencilIcon className="h-4 w-4" /></Button>
                    <Button size="icon" variant="ghost" aria-label={`ลบ ${e.name}`} onClick={() => setDeleting(e)}><TrashIcon className="h-4 w-4" /></Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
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
