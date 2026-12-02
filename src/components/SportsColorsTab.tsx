import { useMemo, useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Sheet } from "@/components/Sheet";
import { SportsBalance, type StudentFilter } from "@/components/SportsBalance";
import { useToast } from "@/components/Toast";
import { Button, EmptyState, Field, Input } from "@/components/ui";
import { useAssignColors, useDeleteSportsColor, useSaveSportsColor, type SportsDayData, type SportsRosterStudent } from "@/hooks/useSportsDay";
import type { SportsColor, SportsDay } from "@/lib/database.types";
import { distributeColors } from "@/lib/sportsDay";

const err = (e: unknown) => (e instanceof Error ? e.message : "บันทึกไม่สำเร็จ");

export function SportsColorsTab({ day, data, students, onPick }: { day: SportsDay; data: SportsDayData; students: SportsRosterStudent[]; onPick: (f: Pick<StudentFilter, "room" | "color">) => void }) {
  const toast = useToast();
  const assign = useAssignColors();
  const delColor = useDeleteSportsColor();
  const [editing, setEditing] = useState<Partial<SportsColor> | null>(null);
  const [deleting, setDeleting] = useState<SportsColor | null>(null);
  const [reshuffle, setReshuffle] = useState(false);

  const colorOf = useMemo(() => new Map(data.members.map((m) => [m.student_id, m.color_id])), [data.members]);
  const existing = useMemo(() => new Set(data.members.map((x) => x.student_id)), [data.members]);
  const unassigned = students.filter((s) => !colorOf.has(s.id));

  const spread = (list: SportsRosterStudent[]) => {
    const m = distributeColors(list, data.colors.map((c) => c.id));
    assign.mutate({ dayId: day.id, assign: m, existing }, { onSuccess: () => toast(`จัดสีให้ ${m.size} คนแล้ว`), onError: (e) => toast(err(e), "error") });
  };

  return (
    <div className="space-y-4">
      <SportsBalance
        colors={data.colors}
        students={students}
        colorOf={colorOf}
        onPick={onPick}
        onAdd={() => setEditing({ hex: "#e11d48" })}
        onEdit={setEditing}
        onDelete={setDeleting}
        spread={
          data.colors.length > 0 && students.length > 0 ? (
            <div className="flex flex-wrap gap-2">
              {unassigned.length > 0 && <Button size="sm" disabled={assign.isPending} onClick={() => spread(unassigned)}>สุ่มกระจายที่เหลือ ({unassigned.length})</Button>}
              <Button size="sm" variant="outline" disabled={assign.isPending} onClick={() => setReshuffle(true)}>จัดใหม่ทั้งหมด</Button>
            </div>
          ) : null
        }
      />
      {data.colors.length === 0 && <EmptyState title="เริ่มจากเพิ่มสี" description="เพิ่มสีของงานนี้ก่อน แล้วระบบจะสุ่มกระจายนักเรียนให้เท่า ๆ กันทุกห้อง" />}
      {data.colors.length > 0 && students.length === 0 && <EmptyState title="ไม่พบนักเรียนในปีการศึกษานี้" description="นักเรียนมาจากการลงทะเบียนห้องเรียนของปีการศึกษาของงานนี้" />}

      <ColorSheet dayId={day.id} value={editing} onClose={() => setEditing(null)} />
      <ConfirmDialog
        open={!!deleting}
        title={`ลบสี${deleting?.name ?? ""}?`}
        description="ลบได้เมื่อไม่มีนักเรียนอยู่ในสีนี้"
        pending={delColor.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={() => deleting && delColor.mutate(deleting.id, { onSuccess: () => setDeleting(null), onError: (e) => { toast(err(e), "error"); setDeleting(null); } })}
      />
      <ConfirmDialog
        open={reshuffle}
        title="จัดสีใหม่ทั้งหมด?"
        description="สีเดิมของทุกคนจะถูกสุ่มใหม่ ทำไม่ได้ถ้ามีนักเรียนที่ลงเป็นนักกีฬาแล้ว (ต้องเอารายชื่อนักกีฬาออกก่อน)"
        confirmLabel="จัดใหม่"
        pending={assign.isPending}
        onCancel={() => setReshuffle(false)}
        onConfirm={() => { spread(students); setReshuffle(false); }}
      />
    </div>
  );
}

function ColorSheet({ dayId, value, onClose }: { dayId: string; value: Partial<SportsColor> | null; onClose: () => void }) {
  const toast = useToast();
  const save = useSaveSportsColor();
  const [name, setName] = useState("");
  const [hex, setHex] = useState("#e11d48");
  const [seen, setSeen] = useState<Partial<SportsColor> | null>(null);
  if (value !== seen) {
    setSeen(value);
    if (value) { setName(value.name ?? ""); setHex(value.hex ?? "#e11d48"); }
  }
  return (
    <Sheet
      open={!!value}
      onOpenChange={(o) => !o && onClose()}
      title={value?.id ? "แก้ไขสี" : "เพิ่มสี"}
      footer={<Button className="w-full" disabled={!name.trim() || save.isPending} onClick={() => save.mutate({ id: value?.id, dayId, name, hex }, { onSuccess: onClose, onError: (e) => toast(err(e), "error") })}>บันทึก</Button>}
    >
      <div className="space-y-3">
        <Field label="ชื่อสี" required><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="เช่น สีแดง" /></Field>
        <Field label="รหัสสี"><input type="color" value={hex} onChange={(e) => setHex(e.target.value)} className="h-9 w-16 cursor-pointer rounded border border-input bg-card" aria-label="เลือกสี" /></Field>
      </div>
    </Sheet>
  );
}
