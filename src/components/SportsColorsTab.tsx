import { useMemo, useState } from "react";
import { PencilIcon, Plus, Search, TrashIcon } from "@/components/icons";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Sheet } from "@/components/Sheet";
import { useToast } from "@/components/Toast";
import { Button, Card, EmptyState, Field, Input, Select } from "@/components/ui";
import { useAssignColors, useDeleteSportsColor, useRemoveFromColors, useSaveSportsColor, type SportsDayData, type SportsRosterStudent } from "@/hooks/useSportsDay";
import type { SportsColor, SportsDay } from "@/lib/database.types";
import { distributeColors } from "@/lib/sportsDay";

const PAGE = 100;
const NONE = "none";
const err = (e: unknown) => (e instanceof Error ? e.message : "บันทึกไม่สำเร็จ");

export function SportsColorsTab({ day, data, students }: { day: SportsDay; data: SportsDayData; students: SportsRosterStudent[] }) {
  const toast = useToast();
  const assign = useAssignColors();
  const remove = useRemoveFromColors();
  const delColor = useDeleteSportsColor();
  const [editing, setEditing] = useState<Partial<SportsColor> | null>(null);
  const [deleting, setDeleting] = useState<SportsColor | null>(null);
  const [reshuffle, setReshuffle] = useState(false);
  const [room, setRoom] = useState("");
  const [colorFilter, setColorFilter] = useState("");
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState("");
  const [shown, setShown] = useState(PAGE);

  const colorOf = useMemo(() => new Map(data.members.map((m) => [m.student_id, m.color_id])), [data.members]);
  const rooms = useMemo(() => [...new Map(students.map((s) => [s.classroomId, s.classroomName])).entries()], [students]);
  const counts = useMemo(() => {
    const n = new Map(data.colors.map((c) => [c.id, 0]));
    for (const s of students) {
      const c = colorOf.get(s.id);
      if (c) n.set(c, (n.get(c) ?? 0) + 1);
    }
    return n;
  }, [data.colors, students, colorOf]);
  const unassigned = students.filter((s) => !colorOf.has(s.id));

  const rows = useMemo(() => {
    const t = q.trim().toLowerCase();
    return students.filter((s) => (!room || s.classroomId === room) && (!colorFilter || (colorFilter === NONE ? !colorOf.has(s.id) : colorOf.get(s.id) === colorFilter)) && (!t || s.name.toLowerCase().includes(t) || s.code.includes(t)));
  }, [students, room, colorFilter, q, colorOf]);

  const done = (msg: string) => ({ onSuccess: () => toast(msg), onError: (e: unknown) => toast(err(e), "error") });
  const spread = (list: SportsRosterStudent[]) => {
    const m = distributeColors(list, data.colors.map((c) => c.id));
    assign.mutate({ dayId: day.id, assign: m, existing: new Set(data.members.map((x) => x.student_id)) }, done(`จัดสีให้ ${m.size} คนแล้ว`));
  };
  const move = () => {
    const m = new Map([...picked].map((id) => [id, target]));
    assign.mutate({ dayId: day.id, assign: m, existing: new Set(data.members.map((x) => x.student_id)) }, { ...done(`ย้าย ${m.size} คนแล้ว`), onSuccess: () => { toast(`ย้าย ${m.size} คนแล้ว`); setPicked(new Set()); } });
  };
  const takeOut = () =>
    remove.mutate({ dayId: day.id, studentIds: [...picked].filter((id) => colorOf.has(id)) }, { onSuccess: () => { toast("เอาออกจากสีแล้ว"); setPicked(new Set()); }, onError: (e) => toast(err(e), "error") });

  const colorById = new Map(data.colors.map((c) => [c.id, c]));
  const allShownPicked = rows.slice(0, shown).length > 0 && rows.slice(0, shown).every((s) => picked.has(s.id));

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {data.colors.map((c) => (
          <Card key={c.id} className="flex items-center gap-3 p-3">
            <span className="h-10 w-10 shrink-0 rounded-lg border border-border" style={{ background: c.hex }} />
            <div className="min-w-0 flex-1">
              <div className="truncate font-medium">{c.name}</div>
              <div className="text-xs text-muted-foreground">{counts.get(c.id) ?? 0} คน</div>
            </div>
            <Button size="icon" variant="ghost" aria-label={`แก้ไขสี${c.name}`} onClick={() => setEditing(c)}><PencilIcon className="h-4 w-4" /></Button>
            <Button size="icon" variant="ghost" aria-label={`ลบสี${c.name}`} onClick={() => setDeleting(c)}><TrashIcon className="h-4 w-4" /></Button>
          </Card>
        ))}
        <button type="button" onClick={() => setEditing({ hex: "#e11d48" })} className="flex min-h-[64px] items-center justify-center gap-1.5 rounded-xl border border-dashed border-border text-sm text-muted-foreground hover:bg-muted">
          <Plus className="h-4 w-4" />เพิ่มสี
        </button>
      </div>

      {data.colors.length === 0 ? (
        <EmptyState title="ยังไม่มีสี" description="เพิ่มสีก่อน แล้วค่อยจัดนักเรียนเข้าสี" />
      ) : (
        <Card className="space-y-3 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={unassigned.length === 0 || assign.isPending} onClick={() => spread(unassigned)}>สุ่มกระจายคนที่ยังไม่มีสี ({unassigned.length})</Button>
            <Button size="sm" variant="outline" disabled={students.length === 0 || assign.isPending} onClick={() => setReshuffle(true)}>จัดใหม่ทั้งหมด</Button>
            <div className="ml-auto flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input className="pl-8" placeholder="ค้นหาชื่อ / เลขประจำตัว" value={q} onChange={(e) => { setQ(e.target.value); setShown(PAGE); }} />
              </div>
              <Select value={room} onChange={(e) => { setRoom(e.target.value); setShown(PAGE); }} aria-label="ห้อง">
                <option value="">ทุกห้อง</option>
                {rooms.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              </Select>
              <Select value={colorFilter} onChange={(e) => { setColorFilter(e.target.value); setShown(PAGE); }} aria-label="สี">
                <option value="">ทุกสี</option>
                <option value={NONE}>ยังไม่มีสี</option>
                {data.colors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
            </div>
          </div>

          {picked.size > 0 && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-accent-soft p-2 text-sm">
              <span>เลือก {picked.size} คน</span>
              <Select value={target} onChange={(e) => setTarget(e.target.value)} aria-label="ย้ายเข้าสี">
                <option value="">ย้ายเข้าสี…</option>
                {data.colors.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </Select>
              <Button size="sm" disabled={!target || assign.isPending} onClick={move}>ย้าย</Button>
              <Button size="sm" variant="outline" disabled={remove.isPending} onClick={takeOut}>เอาออกจากสี</Button>
              <Button size="sm" variant="ghost" onClick={() => setPicked(new Set())}>ล้างที่เลือก</Button>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th className="w-8 py-2"><input type="checkbox" aria-label="เลือกทั้งหมดที่แสดง" checked={allShownPicked} onChange={(e) => setPicked((p) => { const n = new Set(p); for (const s of rows.slice(0, shown)) e.target.checked ? n.add(s.id) : n.delete(s.id); return n; })} /></th>
                  <th className="py-2">เลขประจำตัว</th><th className="py-2">ชื่อ-สกุล</th><th className="py-2">ห้อง</th><th className="py-2">สี</th>
                </tr>
              </thead>
              <tbody>
                {rows.slice(0, shown).map((s) => {
                  const c = colorById.get(colorOf.get(s.id) ?? "");
                  return (
                    <tr key={s.id} className="border-b border-border/60">
                      <td className="py-1.5"><input type="checkbox" aria-label={`เลือก ${s.name}`} checked={picked.has(s.id)} onChange={(e) => setPicked((p) => { const n = new Set(p); e.target.checked ? n.add(s.id) : n.delete(s.id); return n; })} /></td>
                      <td className="py-1.5 tabular-nums">{s.code}</td>
                      <td className="py-1.5">{s.name}</td>
                      <td className="py-1.5">{s.classroomName}</td>
                      <td className="py-1.5">{c ? <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-full border border-border" style={{ background: c.hex }} />{c.name}</span> : <span className="text-muted-foreground">—</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            {rows.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">ไม่พบนักเรียน</p>}
          </div>
          {rows.length > shown && (
            <div className="text-center"><Button size="sm" variant="outline" onClick={() => setShown((n) => n + PAGE)}>แสดงเพิ่ม ({shown} จาก {rows.length})</Button></div>
          )}
        </Card>
      )}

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
