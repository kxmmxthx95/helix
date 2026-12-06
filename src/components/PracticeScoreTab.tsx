import { useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { CopyIcon, PencilIcon, TrashIcon } from "@/components/icons";
import { Sheet } from "@/components/Sheet";
import { useToast } from "@/components/Toast";
import { Button, EmptyState, Field, Input, Skeleton } from "@/components/ui";
import {
  scoreWindow,
  useAssignmentPracticeConfigs,
  useCopyPracticeScoreConfig,
  useDeletePracticeScoreConfig,
  useSavePracticeScoreConfig,
  useSubjectPlanPractice,
  type PlanPracticeTopic,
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

/** Gradebook tab "แบบฝึกหัด": the subject's teaching content (lessons → topics of this room's grade); each topic with exercises can be set up for scoring in this room. */
export function PracticeScoreTab({
  assignment,
  gradeLevelId,
  siblings,
}: {
  assignment: TeachingAssignment;
  /** The room's grade level — lessons of other grades tagged to the same subject are left out. */
  gradeLevelId: string | null;
  /** Other rooms of the same subject and year — targets of "คัดลอกไปห้องอื่น". */
  siblings: { id: string; label: string }[];
}) {
  const { data: lessons, isLoading, error } = useSubjectPlanPractice(assignment.subject_id);
  const { data: rows, error: rowsError } = useAssignmentPracticeConfigs(assignment.id);
  const del = useDeletePracticeScoreConfig();
  const toast = useToast();
  const [editing, setEditing] = useState<{ topic: PlanPracticeTopic; row: PracticeScoreConfigRow | null } | null>(null);
  const [copying, setCopying] = useState<PracticeScoreConfigRow | null>(null);
  const [deleting, setDeleting] = useState<PracticeScoreConfigRow | null>(null);

  if (isLoading) return <Skeleton className="h-24 w-full" />;
  if (error || rowsError) return <EmptyState title="โหลดไม่สำเร็จ" description={(error ?? rowsError)!.message} />;
  const shown = (lessons ?? []).filter((l) => !gradeLevelId || l.gradeLevelId === gradeLevelId);
  if (shown.length === 0) return <EmptyState title="ยังไม่มีเนื้อหาการสอน" description="วิชานี้ยังไม่ถูกผูกกับด่านในผังการเรียนของระดับชั้นนี้" />;
  const byTopic = new Map((rows ?? []).map((r) => [r.set_id, r]));

  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto pb-4">
      {shown.map((lesson, li) => (
        <section key={lesson.id} className="rounded-2xl bg-card shadow-card ring-1 ring-border">
          <h3 className="px-3.5 py-3 text-sm font-semibold">
            <span className="mr-2 tabular-nums text-muted-foreground">{li + 1}</span>
            {lesson.name}
          </h3>
          <ul className="divide-y divide-border border-t border-border">
            {lesson.topics.map((t) => {
              const row = t.set ? byTopic.get(t.set.id) : undefined;
              const [tone, label] = row ? WINDOW_BADGE[scoreWindow(row)] : [];
              return (
                <li key={t.id} className="flex items-center gap-3 px-3.5 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-medium">{t.name}</p>
                    <p className="mt-0.5 text-xs tabular-nums text-muted-foreground">
                      {!t.set || t.pool === 0
                        ? "ยังไม่มีโจทย์"
                        : row
                          ? `สุ่ม ${row.question_count}/${row.pool} ข้อ · วันละ ${row.attempts_per_day} ครั้ง · ผ่าน ≥ ${row.pass_pct}% · เต็ม ${row.max_score} · ${row.opens_at || row.closes_at ? `${row.opens_at ? fmt(row.opens_at) : "ทันที"} – ${row.closes_at ? fmt(row.closes_at) : "ไม่กำหนด"}` : "เปิดตลอด"} · ส่งแล้ว ${row.done} คน (ผ่าน ${row.passed})`
                          : `${t.pool} ข้อ · ยังไม่ได้ตั้งเก็บคะแนน`}
                    </p>
                  </div>
                  {row ? (
                    <>
                      <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium", tone)}>{label}</span>
                      <Button size="sm" variant="ghost" onClick={() => setEditing({ topic: t, row })} aria-label="แก้ไข"><PencilIcon className="h-4 w-4" /></Button>
                      {siblings.length > 0 && <Button size="sm" variant="ghost" onClick={() => setCopying(row)} aria-label="คัดลอกไปห้องอื่น"><CopyIcon className="h-4 w-4" /></Button>}
                      <Button size="sm" variant="ghost" onClick={() => setDeleting(row)} aria-label="ลบ"><TrashIcon className="h-4 w-4" /></Button>
                    </>
                  ) : (
                    t.set && t.pool > 0 && <Button size="sm" variant="outline" onClick={() => setEditing({ topic: t, row: null })}>ตั้งเก็บคะแนน</Button>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      ))}

      {editing && <ConfigSheet key={editing.topic.id} assignment={assignment} topic={editing.topic} row={editing.row} onClose={() => setEditing(null)} />}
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

function ConfigSheet({ assignment, topic, row, onClose }: { assignment: TeachingAssignment; topic: PlanPracticeTopic; row: PracticeScoreConfigRow | null; onClose: () => void }) {
  const save = useSavePracticeScoreConfig();
  const toast = useToast();
  const [count, setCount] = useState(String(row?.question_count ?? Math.min(10, topic.pool)));
  const [opens, setOpens] = useState(toLocalInput(row?.opens_at ?? null));
  const [closes, setCloses] = useState(toLocalInput(row?.closes_at ?? null));
  const [perDay, setPerDay] = useState(String(row?.attempts_per_day ?? 1));
  const [pass, setPass] = useState(String(row?.pass_pct ?? 50));
  const [max, setMax] = useState(String(row?.max_score ?? 10));

  const submit = () =>
    save.mutate(
      { id: row?.id, assignmentId: assignment.id, setId: topic.set!.id, questionCount: Number(count), opensAt: fromLocalInput(opens), closesAt: fromLocalInput(closes), attemptsPerDay: Number(perDay), passPct: Number(pass), maxScore: Number(max) },
      { onSuccess: onClose, onError: (e) => toast(e.message, "error") },
    );

  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={row ? "แก้ไขการเก็บคะแนน" : "ตั้งเก็บคะแนน"}
      description={`${topic.name} · โจทย์ในคลัง ${topic.pool} ข้อ`}
      footer={
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" onClick={onClose}>ยกเลิก</Button>
          <Button className="flex-1" onClick={submit} disabled={save.isPending}>บันทึก</Button>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label="สุ่มกี่ข้อ"><Input type="number" min={1} max={topic.pool} value={count} onChange={(e) => setCount(e.target.value)} /></Field>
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
