import { useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { CopyIcon, PencilIcon, TrashIcon } from "@/components/icons";
import { Sheet } from "@/components/Sheet";
import { useToast } from "@/components/Toast";
import { Button, Card, EmptyState, Field, Input, Select, Skeleton } from "@/components/ui";
import {
  scoreWindow,
  useAssignmentPracticeConfigs,
  useCopyPracticeScoreConfig,
  useDeletePracticeScoreConfig,
  useSavePracticeScoreConfig,
  useSubjectPracticeSets,
} from "@/hooks/usePracticeScore";
import type { PracticeScoreConfigRow, TeachingAssignment } from "@/lib/database.types";
import { cn } from "@/lib/utils";

/** "2026-12-05T08:30:00.000Z" → value for <input type="datetime-local"> in the teacher's own zone. */
const toLocalInput = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);
const fmt = (iso: string) => new Date(iso).toLocaleString("th-TH", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

const WINDOW_BADGE = {
  upcoming: ["bg-secondary text-muted-foreground", "ยังไม่เปิด"],
  open: ["bg-success/15 text-success", "เปิดอยู่"],
  closed: ["bg-muted text-muted-foreground", "ปิดแล้ว"],
} as const;

/** Gradebook tab "แบบฝึกหัด": which practice sets this room can score on, and how (window, tries per day, pass mark, draw size). */
export function PracticeScoreTab({
  assignment,
  siblings,
  creating,
  onCreatingChange,
}: {
  assignment: TeachingAssignment;
  /** Other rooms of the same subject and year — targets of "คัดลอกไปห้องอื่น". */
  siblings: { id: string; label: string }[];
  creating: boolean;
  onCreatingChange: (v: boolean) => void;
}) {
  const { data: rows, isLoading } = useAssignmentPracticeConfigs(assignment.id);
  const del = useDeletePracticeScoreConfig();
  const toast = useToast();
  const [editing, setEditing] = useState<PracticeScoreConfigRow | null>(null);
  const [copying, setCopying] = useState<PracticeScoreConfigRow | null>(null);
  const [deleting, setDeleting] = useState<PracticeScoreConfigRow | null>(null);

  if (isLoading) return <Skeleton className="h-24 w-full" />;
  return (
    <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pb-4">
      {rows?.length === 0 && (
        <div className="flex flex-1 items-center justify-center pt-10">
          <EmptyState title="ยังไม่มีแบบฝึกหัดเก็บคะแนน" description="กด + เพื่อเลือกชุดแบบฝึกหัดของหัวข้อที่ต้องการเก็บคะแนนในห้องนี้" />
        </div>
      )}
      {rows?.map((r) => {
        const [tone, label] = WINDOW_BADGE[scoreWindow(r)];
        return (
          <Card key={r.id} className="space-y-2">
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{r.title ?? "ไม่มีชื่อ"}</p>
                <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
                  สุ่ม {r.question_count}/{r.pool} ข้อ · วันละ {r.attempts_per_day} ครั้ง · ผ่าน ≥ {r.pass_pct}% · เต็ม {r.max_score} คะแนน
                </p>
                <p className="text-xs tabular-nums text-muted-foreground">
                  {r.opens_at || r.closes_at ? `${r.opens_at ? fmt(r.opens_at) : "ทันที"} – ${r.closes_at ? fmt(r.closes_at) : "ไม่กำหนด"}` : "เปิดตลอด"} · ส่งแล้ว {r.done} คน (ผ่าน {r.passed})
                </p>
              </div>
              <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium", tone)}>{label}</span>
            </div>
            <div className="flex justify-end gap-1">
              <Button size="sm" variant="ghost" onClick={() => setEditing(r)} aria-label="แก้ไข"><PencilIcon className="h-4 w-4" /></Button>
              {siblings.length > 0 && <Button size="sm" variant="ghost" onClick={() => setCopying(r)} aria-label="คัดลอกไปห้องอื่น"><CopyIcon className="h-4 w-4" /></Button>}
              <Button size="sm" variant="ghost" onClick={() => setDeleting(r)} aria-label="ลบ"><TrashIcon className="h-4 w-4" /></Button>
            </div>
          </Card>
        );
      })}

      <ConfigSheet
        key={editing?.id ?? "new"}
        open={creating || !!editing}
        assignment={assignment}
        row={editing}
        taken={new Set(rows?.map((r) => r.set_id))}
        onClose={() => {
          setEditing(null);
          onCreatingChange(false);
        }}
      />
      <CopySheet row={copying} siblings={siblings} onClose={() => setCopying(null)} />
      <ConfirmDialog
        open={!!deleting}
        title="ลบการเก็บคะแนนชุดนี้"
        description="นักเรียนจะเก็บคะแนนชุดนี้ไม่ได้อีก ช่องคะแนนและคะแนนที่บันทึกแล้วยังอยู่ในสมุดคะแนน (ลบช่องได้ที่ 'ตั้งค่าสัดส่วนคะแนน')"
        pending={del.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={() => deleting && del.mutate(deleting.id, { onSuccess: () => setDeleting(null), onError: (e) => toast(e.message, "error") })}
      />
    </div>
  );
}

function ConfigSheet({ open, assignment, row, taken, onClose }: { open: boolean; assignment: TeachingAssignment; row: PracticeScoreConfigRow | null; taken: Set<string>; onClose: () => void }) {
  const { data: sets = [] } = useSubjectPracticeSets(assignment.subject_id);
  const save = useSavePracticeScoreConfig();
  const toast = useToast();
  const [setId, setSetId] = useState(row?.set_id ?? "");
  const [count, setCount] = useState(String(row?.question_count ?? 10));
  const [opens, setOpens] = useState(toLocalInput(row?.opens_at ?? null));
  const [closes, setCloses] = useState(toLocalInput(row?.closes_at ?? null));
  const [perDay, setPerDay] = useState(String(row?.attempts_per_day ?? 1));
  const [pass, setPass] = useState(String(row?.pass_pct ?? 50));
  const [max, setMax] = useState(String(row?.max_score ?? 10));
  const options = sets.filter((s) => !taken.has(s.set.id) || s.set.id === row?.set_id);

  const submit = () =>
    save.mutate(
      { id: row?.id, assignmentId: assignment.id, setId, questionCount: Number(count), opensAt: fromLocalInput(opens), closesAt: fromLocalInput(closes), attemptsPerDay: Number(perDay), passPct: Number(pass), maxScore: Number(max) },
      { onSuccess: onClose, onError: (e) => toast(e.message, "error") },
    );

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={row ? "แก้ไขการเก็บคะแนน" : "เพิ่มแบบฝึกหัดเก็บคะแนน"}
      footer={
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" onClick={onClose}>ยกเลิก</Button>
          <Button className="flex-1" onClick={submit} disabled={!setId || save.isPending}>บันทึก</Button>
        </div>
      }
    >
      <div className="space-y-3">
        <Field label="ชุดแบบฝึกหัด" required>
          <Select value={setId} onChange={(e) => setSetId(e.target.value)} disabled={!!row}>
            <option value="">เลือกหัวข้อ</option>
            {options.map((s) => <option key={s.set.id} value={s.set.id}>{s.name}</option>)}
          </Select>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="สุ่มกี่ข้อ"><Input type="number" min={1} value={count} onChange={(e) => setCount(e.target.value)} /></Field>
          <Field label="คะแนนเต็ม"><Input type="number" min={1} value={max} onChange={(e) => setMax(e.target.value)} /></Field>
          <Field label="ทำได้วันละ (ครั้ง)"><Input type="number" min={1} value={perDay} onChange={(e) => setPerDay(e.target.value)} /></Field>
          <Field label="เกณฑ์ผ่าน (%)"><Input type="number" min={0} max={100} value={pass} onChange={(e) => setPass(e.target.value)} /></Field>
        </div>
        <Field label="เปิดรับ (เว้นว่าง = ทันที)"><Input type="datetime-local" value={opens} onChange={(e) => setOpens(e.target.value)} /></Field>
        <Field label="ปิดรับ (เว้นว่าง = ไม่กำหนด)"><Input type="datetime-local" value={closes} onChange={(e) => setCloses(e.target.value)} /></Field>
        <p className="text-xs text-muted-foreground">
          คะแนนในสมุดคือครั้งที่ดีที่สุด คิดเป็นสัดส่วนของคะแนนเต็ม ส่วนเกณฑ์ผ่านใช้ดูผลเท่านั้น ไม่กระทบคะแนนที่บันทึก
        </p>
      </div>
    </Sheet>
  );
}

function CopySheet({ row, siblings, onClose }: { row: PracticeScoreConfigRow | null; siblings: { id: string; label: string }[]; onClose: () => void }) {
  const copy = useCopyPracticeScoreConfig();
  const toast = useToast();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (!n.delete(id)) n.add(id); return n; });
  return (
    <Sheet
      open={!!row}
      onOpenChange={(o) => !o && onClose()}
      title="คัดลอกไปห้องอื่น"
      description="ห้องที่มีการตั้งค่าชุดนี้อยู่แล้วจะถูกแทนที่ด้วยค่านี้"
      footer={
        <Button
          className="w-full"
          disabled={picked.size === 0 || copy.isPending}
          onClick={() => row && copy.mutate({ id: row.id, assignmentIds: [...picked] }, { onSuccess: (n) => { toast(`คัดลอกแล้ว ${n} ห้อง`); setPicked(new Set()); onClose(); }, onError: (e) => toast(e.message, "error") })}
        >
          คัดลอก {picked.size > 0 && `(${picked.size} ห้อง)`}
        </Button>
      }
    >
      <ul className="space-y-1">
        {siblings.map((s) => (
          <li key={s.id}>
            <label className="tappable flex items-center gap-3 rounded-lg px-2 py-2.5 hover:bg-muted">
              <input type="checkbox" checked={picked.has(s.id)} onChange={() => toggle(s.id)} />
              <span className="text-sm">{s.label}</span>
            </label>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
