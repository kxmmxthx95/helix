import { useState } from "react";
import { useClassroomRoster } from "@/hooks/useAttendance";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ChevronForward, CopyIcon, PencilIcon, TrashIcon } from "@/components/icons";
import { Sheet } from "@/components/Sheet";
import { useToast } from "@/components/Toast";
import { Button, EmptyState, Field, FormSection, Input, Skeleton } from "@/components/ui";
import {
  scoreWindow,
  useAssignmentPracticeConfigs,
  useCopyPracticeScoreConfig,
  useDeletePracticeScoreConfig,
  useSavePracticeScoreConfig,
  usePracticeScoreStudents,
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

const WINDOW_BADGE = {
  upcoming: { label: "ยังไม่เปิด", badge: "bg-warning/15 text-warning" },
  open: { label: "เปิดอยู่", badge: "bg-success/15 text-success" },
  closed: { label: "ปิดแล้ว", badge: "bg-muted text-muted-foreground" },
} as const;


/** Gradebook tab "แบบฝึกหัด": the subject's teaching content (lessons → topics of this room's grade); each topic with exercises can be set up for scoring in this room.
 *  Laid out like the แบบฝึกหัด page: a summary card, then one collapsible card per lesson. */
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
  const [viewing, setViewing] = useState<{ topic: PlanPracticeTopic; row: PracticeScoreConfigRow } | null>(null);
  const [deleting, setDeleting] = useState<PracticeScoreConfigRow | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());

  if (isLoading) return <Skeleton className="h-24 w-full" />;
  if (error || rowsError) return <EmptyState title="โหลดไม่สำเร็จ" description={(error ?? rowsError)!.message} />;
  // only topics that already have exercises; lessons left empty are dropped
  const all = (lessons ?? [])
    .filter((l) => !gradeLevelId || l.gradeLevelId === gradeLevelId)
    .map((l) => ({ ...l, topics: l.topics.filter((t) => t.set && t.pool > 0) }))
    .filter((l) => l.topics.length > 0);
  if (all.length === 0) return <EmptyState title="ยังไม่มีแบบฝึกหัด" description="ยังไม่มีหัวข้อของวิชานี้ในระดับชั้นนี้ที่มีโจทย์แบบฝึกหัด" />;
  const byTopic = new Map((rows ?? []).map((r) => [r.set_id, r]));
  const tone = (p: number) => (p < 40 ? "bg-destructive" : p < 80 ? "bg-warning" : "bg-success");
  const cfgOf = (t: PlanPracticeTopic) => (t.set ? byTopic.get(t.set.id) : undefined);

  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });


  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-1 pb-4">
      {all.map((lesson) => {
        const idx = all.findIndex((l) => l.id === lesson.id);
        const full = all[idx]!.topics;
        const done = full.filter((t) => cfgOf(t)).length;
        const lp = Math.round((100 * done) / full.length);
        const isOpen = open.has(lesson.id);
        return (
          <div key={lesson.id} className="shrink-0 overflow-hidden rounded-xl bg-card shadow-card">
            <button type="button" aria-expanded={isOpen} onClick={() => toggle(lesson.id)} className="flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left hover:bg-background sm:px-5">
              <ChevronForward className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-90")} />
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-background text-[13px] font-medium tabular-nums shadow-[inset_0_0_0_1px_hsl(var(--border))]">{idx + 1}</span>
              <span className="min-w-0 flex-1 text-base font-semibold leading-6">{lesson.name}</span>
              <span className="flex shrink-0 items-center gap-3">
                <span className="hidden text-xs tabular-nums text-muted-foreground sm:inline">{lp}%</span>
                <span aria-hidden className="block h-1 w-14 overflow-hidden rounded-full bg-muted">
                  <span className={cn("block h-1 transition-[width]", tone(lp))} style={{ width: `${lp}%` }} />
                </span>
              </span>
            </button>
            {isOpen && (
              <ol className="flex flex-col gap-1 border-t border-border p-2">
                {lesson.topics.map((t) => {
                  const row = cfgOf(t);
                  const w = row ? WINDOW_BADGE[scoreWindow(row)] : null;
                  const no = `${idx + 1}.${full.indexOf(t) + 1}`;
                  return (
                    <li
                      key={t.id}
                      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg px-3 py-2.5 hover:bg-muted sm:flex-nowrap"
                    >
                      {(() => {
                        const label = (
                          <>
                            <span className="w-9 shrink-0 text-[13px] tabular-nums text-muted-foreground">{no}</span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-medium">{t.name}</span>
                              <span className="mt-0.5 block text-xs tabular-nums text-muted-foreground">
                                {row ? `ส่งแล้ว ${row.done} คน ผ่าน ${row.passed}` : `คลังโจทย์ ${t.pool} ข้อ`}
                              </span>
                            </span>
                          </>
                        );
                        return row ? (
                          <button type="button" onClick={() => setViewing({ topic: t, row })} aria-label={`ดูรายชื่อนักเรียน ${t.name}`} className="flex min-w-0 flex-1 basis-40 items-center gap-0 text-left">
                            {label}
                            <ChevronForward className="ml-2 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                          </button>
                        ) : (
                          <div className="flex min-w-0 flex-1 basis-40 items-center">{label}</div>
                        );
                      })()}
                      {row && w ? (
                        <>
                          <span className={cn("shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium", w.badge)}>{w.label}</span>
                          <div className="flex shrink-0">
                            <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => setEditing({ topic: t, row })} aria-label="แก้ไข" title="แก้ไข"><PencilIcon className="h-4 w-4" /></Button>
                            {siblings.length > 0 && <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => setCopying(row)} aria-label="คัดลอกไปห้องอื่น" title="คัดลอกไปห้องอื่น"><CopyIcon className="h-4 w-4" /></Button>}
                            <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => setDeleting(row)} aria-label="ลบ" title="ลบ"><TrashIcon className="h-4 w-4" /></Button>
                          </div>
                        </>
                      ) : (
                        <Button size="sm" variant="ghost" className="shrink-0 font-medium text-accent hover:bg-accent-soft" onClick={() => setEditing({ topic: t, row: null })}>
                          ตั้งเก็บคะแนน
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        );
      })}

      {viewing && <ResultsSheet key={viewing.row.id} assignment={assignment} topic={viewing.topic} row={viewing.row} onClose={() => setViewing(null)} />}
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

const STATUS = {
  none: ["ยังไม่ทำ", "bg-muted text-muted-foreground"],
  doing: ["กำลังทำ", "bg-accent-soft text-accent"],
  pass: ["ผ่าน", "bg-success/15 text-success"],
  fail: ["ไม่ผ่าน", "bg-destructive/10 text-destructive"],
} as const;

/** Every student of the room with their best score on one scored set, in roster (student code) order. */
function ResultsSheet({ assignment, topic, row, onClose }: { assignment: TeachingAssignment; topic: PlanPracticeTopic; row: PracticeScoreConfigRow; onClose: () => void }) {
  const { data: roster, isLoading } = useClassroomRoster(assignment.classroom_id, assignment.academic_year);
  const { data: stats, error } = usePracticeScoreStudents(row.id);
  const byStudent = new Map((stats ?? []).map((r) => [r.student_id, r]));
  const lines = (roster ?? []).map((st) => {
    const r = byStudent.get(st.id);
    const tried = !!r && r.attempts > 0;
    const state = tried ? ((r.best_pct ?? 0) >= row.pass_pct ? "pass" : "fail") : r?.in_progress ? "doing" : "none";
    return { st, tried, state, attempts: r?.attempts ?? 0, score: tried ? Number((((r.best_pct ?? 0) / 100) * row.max_score).toFixed(2)) : null } as const;
  });
  const done = lines.filter((l) => l.tried).length;
  const passed = lines.filter((l) => l.state === "pass").length;
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={topic.name}
      description={roster ? `ทำแล้ว ${done} จาก ${roster.length} คน ผ่าน ${passed} คน` : undefined}
      footer={<Button variant="outline" className="w-full" onClick={onClose}>ปิด</Button>}
    >
      {isLoading || (!stats && !error) ? (
        <Skeleton className="h-24 w-full" />
      ) : error ? (
        <EmptyState title="โหลดไม่สำเร็จ" description={error.message} />
      ) : lines.length === 0 ? (
        <EmptyState title="ยังไม่มีนักเรียนในห้องนี้" description="" />
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-xl bg-muted">
          {lines.map(({ st, state, attempts, score }) => {
            const [label, tone] = STATUS[state];
            return (
              <li key={st.id} className="flex items-center gap-3 px-4 py-2.5">
                <span className="w-16 shrink-0 text-xs tabular-nums text-muted-foreground">{st.student_code}</span>
                <span className="min-w-0 flex-1 truncate text-sm">{`${st.prefix ?? ""}${st.first_name} ${st.last_name}`}</span>
                <span className="w-24 shrink-0 text-right text-sm tabular-nums">
                  {score === null ? <span className="text-muted-foreground">-</span> : <><span className="font-semibold">{score}</span><span className="text-muted-foreground">/{row.max_score}</span></>}
                  {attempts > 0 && <span className="block text-[11px] text-muted-foreground">{attempts} ครั้ง</span>}
                </span>
                <span className={cn("w-16 shrink-0 rounded-full px-2 py-0.5 text-center text-xs font-medium", tone)}>{label}</span>
              </li>
            );
          })}
        </ul>
      )}
    </Sheet>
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
      description={`${topic.name} โจทย์ในคลัง ${topic.pool} ข้อ`}
      footer={
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" onClick={onClose}>ยกเลิก</Button>
          <Button className="flex-1" onClick={submit} disabled={save.isPending}>บันทึก</Button>
        </div>
      }
    >
      <div className="space-y-4">
        <FormSection title="การสุ่มและคะแนน">
          <Field label="สุ่มกี่ข้อ" required>
            <Input type="number" min={1} max={topic.pool} value={count} onChange={(e) => setCount(e.target.value)} />
          </Field>
          <Field label="คะแนนเต็ม" required>
            <Input type="number" min={1} value={max} onChange={(e) => setMax(e.target.value)} />
          </Field>
          <Field label="ทำได้วันละ (ครั้ง)" required>
            <Input type="number" min={1} value={perDay} onChange={(e) => setPerDay(e.target.value)} />
          </Field>
          <Field label="เกณฑ์ผ่าน (%)" required>
            <Input type="number" min={0} max={100} value={pass} onChange={(e) => setPass(e.target.value)} />
          </Field>
        </FormSection>
        <FormSection title="ช่วงเวลารับคะแนน">
          <Field label="เปิดรับ">
            <Input type="datetime-local" value={opens} onChange={(e) => setOpens(e.target.value)} />
          </Field>
          <Field label="ปิดรับ">
            <Input type="datetime-local" value={closes} onChange={(e) => setCloses(e.target.value)} />
          </Field>
        </FormSection>
        <p className="px-1 text-xs text-muted-foreground">
          เว้นว่างเปิดรับ = รับทันที เว้นว่างปิดรับ = ไม่กำหนด
          <br />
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
