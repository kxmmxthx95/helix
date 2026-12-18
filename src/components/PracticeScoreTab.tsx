import { useEffect, useState } from "react";
import { useClassroomRoster } from "@/hooks/useAttendance";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { AppsIcon, ChevronForward, CopyIcon, ListIcon, PencilIcon, TrashIcon } from "@/components/icons";
import { Sheet } from "@/components/Sheet";
import { useToast } from "@/components/Toast";
import { Avatar, Button, EmptyState, Field, FormSection, Input, Skeleton, Switch } from "@/components/ui";
import { avatarUrl, studentAvatarUrl } from "@/hooks/useAvatar";
import {
  scoreWindow,
  useAssignmentPracticeConfigs,
  useCopyPracticeScoreConfig,
  useDeletePracticeScoreConfig,
  useDeletePracticeScorePreset,
  useHiddenLessons,
  useHiddenTopics,
  useSetLessonHidden,
  useSetPracticeBudget,
  useSetTopicHidden,
  usePracticeScorePresets,
  useSavePracticeScorePreset,
  useSavePracticeScoreConfig,
  usePracticeScoreStudents,
  useSubjectPlanPractice,
  type PlanPracticeTopic,
} from "@/hooks/usePracticeScore";
import type { PracticeScoreConfigRow, PracticeScorePreset, TeachingAssignment } from "@/lib/database.types";
import { cn } from "@/lib/utils";

/** "2026-12-05T08:30:00.000Z" → value for <input type="datetime-local"> in the teacher's own zone. */
const toLocalInput = (iso: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
};
const fromLocalInput = (v: string) => (v ? new Date(v).toISOString() : null);

const VIEW_KEY = "practice-score-view";

/** Time left until a set stops taking scores: "2 วัน 3 ชม." / "5 ชม. 10 นาที" / "12 นาที"; no close time = ไม่กำหนด. */
export function timeLeft(c: { opens_at: string | null; closes_at: string | null }, now = Date.now()): string {
  if (scoreWindow(c, now) === "closed") return "หมดเวลา";
  if (!c.closes_at) return "ไม่กำหนด";
  const mins = Math.max(1, Math.ceil((Date.parse(c.closes_at) - now) / 60_000));
  const d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
  if (d > 0) return `${d} วัน${h ? ` ${h} ชม.` : ""}`;
  if (h > 0) return `${h} ชม.${m ? ` ${m} นาที` : ""}`;
  return `${m} นาที`;
}

const WINDOW_BADGE = {
  upcoming: { label: "ยังไม่เปิด", badge: "bg-warning/15 text-warning" },
  open: { label: "เปิดอยู่", badge: "bg-success/15 text-success" },
  closed: { label: "ปิดแล้ว", badge: "bg-muted text-muted-foreground" },
} as const;


/** macOS-style progress: a thin ring around the lesson number, filled to the share of topics set up. */
function ProgressRing({ pct, label }: { pct: number; label: number }) {
  const r = 12;
  const c = 2 * Math.PI * r;
  return (
    <span className="relative flex size-7 shrink-0 items-center justify-center" role="img" aria-label={`ตั้งค่าแล้ว ${pct}%`}>
      <svg className="absolute inset-0 -rotate-90" viewBox="0 0 28 28" aria-hidden>
        <circle cx="14" cy="14" r={r} fill="none" strokeWidth="2.5" className="stroke-fill-strong" />
        <circle cx="14" cy="14" r={r} fill="none" strokeWidth="2.5" strokeLinecap="round" className="stroke-accent transition-[stroke-dasharray] duration-300" strokeDasharray={`${(c * pct) / 100} ${c}`} />
      </svg>
      <span className="text-[11px] font-semibold tabular-nums">{label}</span>
    </span>
  );
}

/** The practice budget: how many of the collect share's points แบบฝึกหัด fills. Empty = each topic is its own column weighted by its max score (the old way). */
function BudgetField({ assignment, count }: { assignment: TeachingAssignment; count: number }) {
  const save = useSetPracticeBudget(assignment.id);
  const toast = useToast();
  const current = assignment.practice_budget;
  const [v, setV] = useState(current != null ? String(current) : "");
  const dirty = v.trim() !== (current != null ? String(current) : "");
  const submit = () => save.mutate(v.trim() === "" ? null : Number(v), { onError: (e) => toast(e.message, "error") });
  return (
    <div className="mr-auto flex flex-wrap items-center gap-2">
      <label htmlFor="practice-budget" className="text-[13px] font-medium">คะแนนเต็มรวมแบบฝึกหัด</label>
      <Input
        id="practice-budget"
        type="number"
        min={0}
        step="any"
        inputMode="decimal"
        className="ui-control-compact h-8 w-24 text-[13px]"
        placeholder="ไม่กำหนด"
        value={v}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && dirty && submit()}
      />
      {dirty && <Button size="sm" className="ui-control-compact h-8" onClick={submit} disabled={save.isPending}>บันทึก</Button>}
      {current != null && !dirty && count > 0 && (
        <span className="text-[11px] tabular-nums text-muted-foreground">นับ {count} หัวข้อ · หัวข้อละ ~{(current / count).toFixed(2)} แต้ม</span>
      )}
    </div>
  );
}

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
  const { data: hiddenLessons } = useHiddenLessons(assignment.id);
  const setHidden = useSetLessonHidden(assignment.id);
  const { data: hiddenTopics } = useHiddenTopics(assignment.id);
  const setTopicHidden = useSetTopicHidden(assignment.id);
  const del = useDeletePracticeScoreConfig();
  const toast = useToast();
  const [editing, setEditing] = useState<{ topic: PlanPracticeTopic; row: PracticeScoreConfigRow | null } | null>(null);
  const [copying, setCopying] = useState<PracticeScoreConfigRow | null>(null);
  const [viewing, setViewing] = useState<{ topic: PlanPracticeTopic; row: PracticeScoreConfigRow } | null>(null);
  const [deleting, setDeleting] = useState<PracticeScoreConfigRow | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [bulkOpen, setBulkOpen] = useState(false);
  const [lessonBulk, setLessonBulk] = useState<{ name: string; topics: PlanPracticeTopic[] } | null>(null);
  const [view, setViewState] = useState<"card" | "table">(() => (localStorage.getItem(VIEW_KEY) === "table" ? "table" : "card"));
  const setView = (v: "card" | "table") => { setViewState(v); localStorage.setItem(VIEW_KEY, v); };
  // Phones only get the card view; the table and its toggle are desktop-only (lg).
  const [isDesktop, setIsDesktop] = useState(() => window.matchMedia("(min-width: 1024px)").matches);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const on = () => setIsDesktop(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  const cardView = view === "card" || !isDesktop;

  if (isLoading) return <Skeleton className="h-24 w-full" />;
  if (error || rowsError) return <EmptyState title="โหลดไม่สำเร็จ" description={(error ?? rowsError)!.message} />;
  // only topics that already have exercises; lessons left empty are dropped
  const all = (lessons ?? [])
    .filter((l) => !gradeLevelId || l.gradeLevelId === gradeLevelId)
    .map((l) => ({ ...l, topics: l.topics.filter((t) => t.set && t.pool > 0) }))
    .filter((l) => l.topics.length > 0);
  if (all.length === 0) return <EmptyState title="ยังไม่มีแบบฝึกหัด" description="ยังไม่มีหัวข้อของวิชานี้ในระดับชั้นนี้ที่มีโจทย์แบบฝึกหัด" />;
  const byTopic = new Map((rows ?? []).map((r) => [r.set_id, r]));
  const byTopicSet = byTopic; // set id -> its existing config (a lesson-wide save updates these in place)
  const cfgOf = (t: PlanPracticeTopic) => (t.set ? byTopic.get(t.set.id) : undefined);
  const everyTopic = all.flatMap((l) => l.topics);
  const todo = everyTopic.filter((t) => !cfgOf(t));
  const skipped = everyTopic.length - todo.length;

  const toggle = (id: string) => setOpen((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });

  /** The "show this lesson's card to students" switch, shared by both views. */
  const lessonBulkButton = (lesson: { name: string; topics: PlanPracticeTopic[] }) => (
    <Button size="sm" variant="outline" className="h-7 px-2.5 text-[12px] transition-transform active:scale-[0.97]" onClick={() => setLessonBulk({ name: lesson.name, topics: lesson.topics })}>
      ตั้งเก็บคะแนน
    </Button>
  );
  const lessonToggle = (lesson: { id: string; name: string }, hidden: boolean) => (
    <span title="เปิดให้นักเรียนเห็นการ์ดบทเรียนนี้" className="flex items-center">
      <Switch
        checked={!hidden}
        disabled={setHidden.isPending}
        label={`แสดงบทเรียน ${lesson.name} ให้นักเรียน`}
        size="xs"
        onChange={(on) => setHidden.mutate({ lessonId: lesson.id, hidden: !on }, { onError: () => toast("บันทึกไม่สำเร็จ", "error") })}
      />
    </span>
  );
  const lessonSwitch = (lesson: { id: string; name: string; topics: PlanPracticeTopic[] }, hidden: boolean) => (
    <span className="flex shrink-0 items-center gap-3">
      {lessonBulkButton(lesson)}
      {lessonToggle(lesson, hidden)}
    </span>
  );
  /** The "show this topic's card to students" switch, shared by both views. A hidden lesson hides every topic: shown off and locked, each topic's own choice is kept for when the lesson is shown again. */
  const topicSwitch = (t: PlanPracticeTopic, lessonHidden: boolean) => (
    <Switch
      checked={!lessonHidden && !hiddenTopics?.has(t.id)}
      disabled={lessonHidden || setTopicHidden.isPending}
      label={`แสดงหัวข้อ ${t.name} ให้นักเรียน`}
      size="xs"
      onChange={(on) => setTopicHidden.mutate({ topicId: t.id, hidden: !on }, { onError: () => toast("บันทึกไม่สำเร็จ", "error") })}
    />
  );
  /** A topic's status chip + edit/copy/delete, or the "ตั้งเก็บคะแนน" button when it is not set up yet. */
  const actions = (t: PlanPracticeTopic, row: PracticeScoreConfigRow | undefined, w: (typeof WINDOW_BADGE)[keyof typeof WINDOW_BADGE] | null, chip = true) =>
    row && w ? (
      <>
        {chip && <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium", w.badge)}>{w.label}</span>}
        <div className="flex shrink-0 items-center">
          <Button size="icon" variant="ghost" className="h-7 w-7 transition-transform active:scale-[0.97]" onClick={() => setEditing({ topic: t, row })} aria-label="แก้ไข" title="แก้ไข"><PencilIcon className="h-3.5 w-3.5" /></Button>
          {siblings.length > 0 && <Button size="icon" variant="ghost" className="h-7 w-7 transition-transform active:scale-[0.97]" onClick={() => setCopying(row)} aria-label="คัดลอกไปห้องอื่น" title="คัดลอกไปห้องอื่น"><CopyIcon className="h-3.5 w-3.5" /></Button>}
          <Button size="icon" variant="ghost" className="h-7 w-7 transition-transform hover:text-destructive active:scale-[0.97]" onClick={() => setDeleting(row)} aria-label="ลบ" title="ลบ"><TrashIcon className="h-3.5 w-3.5" /></Button>
        </div>
      </>
    ) : (
      <Button size="sm" variant="ghost" className="h-7 shrink-0 px-2.5 text-[12px] font-medium text-accent hover:bg-accent-soft" onClick={() => setEditing({ topic: t, row: null })}>
        ตั้งเก็บคะแนน
      </Button>
    );


  return (
    <div className="min-h-0 flex-1 space-y-5 overflow-y-auto p-1 pb-6">
      <div className="flex flex-wrap items-center justify-end gap-2">
        <BudgetField key={assignment.practice_budget ?? "none"} assignment={assignment} count={everyTopic.filter((t) => cfgOf(t) && !hiddenTopics?.has(t.id)).length} />
        {todo.length > 0 && (
          <Button size="sm" variant="outline" className="ui-control-compact h-8" onClick={() => setBulkOpen(true)}>
            ตั้งเก็บคะแนนทั้งหมด
          </Button>
        )}
        <div role="group" aria-label="มุมมองรายการ" className="hidden h-8 lg:inline-flex items-center gap-0.5 rounded-[9px] bg-secondary p-0.5">
          {([["card", "การ์ด", AppsIcon], ["table", "ตาราง", ListIcon]] as const).map(([v, label, Icon]) => (
            <button
              key={v}
              type="button"
              aria-label={label}
              title={label}
              aria-pressed={view === v}
              onClick={() => setView(v)}
              className={cn(
                "flex h-full items-center rounded-[7px] px-2.5 transition-[background-color,color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                view === v ? "bg-card font-semibold text-foreground shadow-card" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="h-3.5 w-3.5" />
            </button>
          ))}
        </div>
      </div>
      {cardView ? all.map((lesson) => {
        const idx = all.findIndex((l) => l.id === lesson.id);
        const full = all[idx]!.topics;
        const done = full.filter((t) => cfgOf(t)).length;
        const lp = Math.round((100 * done) / full.length);
        const isOpen = open.has(lesson.id);
        const hidden = hiddenLessons?.has(lesson.id) ?? false;
        return (
          <section
            key={lesson.id}
            className={cn("shrink-0 overflow-hidden rounded-[10px] bg-card shadow-card transition-opacity duration-200", hidden && "opacity-60")}
          >
            <div className="flex min-h-12 items-center gap-3 py-2 pl-2 pr-4">
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => toggle(lesson.id)}
                className="flex min-w-0 flex-1 items-center gap-3 rounded-lg py-1 pl-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <ChevronForward className={cn("h-3 w-3 shrink-0 text-muted-foreground transition-transform duration-200", isOpen && "rotate-90")} />
                <ProgressRing pct={lp} label={idx + 1} />
                <span className="min-w-0 flex-1">
                  <span className={cn("block truncate text-[13px] font-medium", hidden && "text-muted-foreground")}>{lesson.name}</span>
                  <span className="block text-[11px] tabular-nums text-muted-foreground">
                    ตั้งค่าแล้ว {done}/{full.length} หัวข้อ
                  </span>
                </span>
              </button>
              {lessonSwitch(lesson, hidden)}
            </div>
            {isOpen && (
              <ol className="border-t border-border/70 py-1 pl-[58px] pr-3">
                {lesson.topics.map((t) => {
                  const row = cfgOf(t);
                  const w = row ? WINDOW_BADGE[scoreWindow(row)] : null;
                  const no = `${idx + 1}.${full.indexOf(t) + 1}`;
                  return (
                    <li key={t.id} className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/50 py-2.5 last:border-b-0 sm:flex-nowrap", hiddenTopics?.has(t.id) && "opacity-60")}>
                      {(() => {
                        const label = (
                          <>
                            <span className="w-10 shrink-0 text-[12px] tabular-nums text-muted-foreground">{no}</span>
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-[13px] font-medium">{t.name}</span>
                              <span className="mt-0.5 block text-[11px] tabular-nums text-muted-foreground">
                                {row ? `ส่งแล้ว ${row.done} คน · ผ่าน ${row.done > 0 ? Math.round((100 * row.passed) / row.done) : 0}%` : `คลังโจทย์ ${t.pool} ข้อ`}
                              </span>
                            </span>
                          </>
                        );
                        return row ? (
                          <button type="button" onClick={() => setViewing({ topic: t, row })} aria-label={`ดูรายชื่อนักเรียน ${t.name}`} className="flex min-w-0 flex-1 basis-40 items-center text-left">
                            {label}
                            <ChevronForward className="ml-2 h-3 w-3 shrink-0 text-muted-foreground" />
                          </button>
                        ) : (
                          <div className="flex min-w-0 flex-1 basis-40 items-center">{label}</div>
                        );
                      })()}
                      <div className="flex w-10 shrink-0 justify-center">{topicSwitch(t, hidden)}</div>
                      <div className="flex w-[4.5rem] shrink-0 justify-end">
                        {w && <span className={cn("whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium", w.badge)}>{w.label}</span>}
                      </div>
                      <div className="flex w-[6.5rem] shrink-0 items-center justify-end">{actions(t, row, w, false)}</div>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>
        );
      }) : (
        <div className="shrink-0 overflow-x-auto rounded-[10px] bg-card shadow-card">
          <table className="w-full min-w-[40rem] text-[13px]">
            <thead>
              <tr className="bg-muted text-left text-xs text-foreground">
                <th className="w-16 px-4 py-2.5 font-semibold">ที่</th>
                <th className="px-4 py-2.5 font-semibold">หัวข้อ</th>
                <th className="px-4 py-2.5 text-right font-semibold">คลังโจทย์</th>
                <th className="px-4 py-2.5 text-right font-semibold">สุ่ม (ข้อ)</th>
                <th className="px-4 py-2.5 text-right font-semibold">คะแนนเต็ม</th>
                <th className="px-4 py-2.5 font-semibold">สถานะ</th>
                <th className="px-4 py-2.5 font-semibold">สิ้นสุด</th>
                <th className="px-4 py-2.5 text-right font-semibold">ส่งแล้ว</th>
                <th className="px-4 py-2.5 text-right font-semibold">ผ่าน</th>
                <th className="w-16 px-4 py-2.5 text-center font-semibold">แสดง</th>
                <th className="w-32 px-4 py-2.5" />
              </tr>
            </thead>
            {all.map((lesson, idx) => {
              const hidden = hiddenLessons?.has(lesson.id) ?? false;
              return (
                <tbody key={lesson.id}>
                  <tr className="bg-muted/50">
                    <th colSpan={9} className={cn("px-4 py-2 text-left font-semibold transition-opacity duration-200", hidden && "opacity-60")}>
                      <span className="block min-w-0 truncate">{idx + 1}. {lesson.name}</span>
                    </th>
                    <th className="px-4 py-2"><div className="flex justify-center">{lessonToggle(lesson, hidden)}</div></th>
                    <th className="px-4 py-2"><div className="flex justify-end">{lessonBulkButton(lesson)}</div></th>
                  </tr>
                  {lesson.topics.map((t, n) => {
                    const row = cfgOf(t);
                    const w = row ? WINDOW_BADGE[scoreWindow(row)] : null;
                    // dim the data of a topic students cannot see, never its switch or its action
                    const dim = (hidden || hiddenTopics?.has(t.id)) && "opacity-60";
                    return (
                      <tr key={t.id} onClick={row ? () => setViewing({ topic: t, row }) : undefined} className={cn("h-11 transition-colors duration-150 [@media(hover:hover)]:hover:bg-muted/40", row && "cursor-pointer")}>
                        <td className={cn("px-4 py-0 tabular-nums text-muted-foreground", dim)}>{idx + 1}.{n + 1}</td>
                        <td className={cn("px-4 py-0", dim)}>
                          {row ? (
                            <button type="button" onClick={(e) => { e.stopPropagation(); setViewing({ topic: t, row }); }} aria-label={`ดูรายชื่อนักเรียน ${t.name}`} className="flex w-full items-center justify-between gap-2 text-left font-medium">
                              {t.name}
                              <ChevronForward className="h-3 w-3 shrink-0 text-muted-foreground" />
                            </button>
                          ) : (
                            <span className="font-medium">{t.name}</span>
                          )}
                        </td>
                        <td className={cn("px-4 py-0 text-right tabular-nums", dim)}>{t.pool}</td>
                        <td className={cn("px-4 py-0 text-right tabular-nums", dim)}>{row ? row.question_count : "—"}</td>
                        <td className={cn("px-4 py-0 text-right tabular-nums", assignment.practice_budget != null && "text-muted-foreground", dim)} title={assignment.practice_budget != null ? "ไม่มีผลต่อน้ำหนัก เมื่อตั้งคะแนนเต็มรวมแบบฝึกหัด" : undefined}>{row ? row.max_score : "—"}</td>
                        <td className={cn("px-4 py-0", dim)}>
                          {w ? <span className={cn("whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium", w.badge)}>{w.label}</span> : <span className="whitespace-nowrap rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground">ยังไม่ตั้ง</span>}
                        </td>
                        <td className={cn("px-4 py-0 text-[12px] tabular-nums whitespace-nowrap", dim)}>{row ? timeLeft(row) : "—"}</td>
                        <td className={cn("px-4 py-0 text-right tabular-nums", dim)}>{row ? row.done : "—"}</td>
                        <td className={cn("px-4 py-0 text-right tabular-nums", dim)}>{row ? (row.done > 0 ? `${Math.round((100 * row.passed) / row.done)}%` : "—") : "—"}</td>
                        <td className="px-4 py-0" onClick={(e) => e.stopPropagation()}><div className="flex justify-center">{topicSwitch(t, hidden)}</div></td>
                        <td className="px-4 py-0" onClick={(e) => e.stopPropagation()}><div className="flex justify-end">{actions(t, row, w, false)}</div></td>
                      </tr>
                    );
                  })}
                </tbody>
              );
            })}
          </table>
        </div>
      )}

      {viewing && <ResultsSheet key={viewing.row.id} assignment={assignment} topic={viewing.topic} row={viewing.row} onClose={() => setViewing(null)} />}
      {editing && <ConfigSheet key={editing.topic.id} assignment={assignment} topics={[editing.topic]} row={editing.row} onClose={() => setEditing(null)} />}
      {bulkOpen && <ConfigSheet key="bulk" assignment={assignment} topics={todo} row={null} bulk={{ skipped }} onClose={() => setBulkOpen(false)} />}
      {lessonBulk && <ConfigSheet key={`lesson-${lessonBulk.name}`} assignment={assignment} topics={lessonBulk.topics} row={null} bulk={{ skipped: 0, label: lessonBulk.name, existing: byTopicSet }} onClose={() => setLessonBulk(null)} />}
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
  const count = (k: keyof typeof STATUS) => lines.filter((l) => l.state === k).length;
  const total = lines.length;
  const done = lines.filter((l) => l.tried).length;
  const BAR = { pass: "bg-success", fail: "bg-destructive", doing: "bg-accent", none: "bg-transparent" } as const;
  const TEXT = { pass: "text-success", fail: "text-destructive", doing: "text-accent", none: "text-muted-foreground" } as const;
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={topic.name}
      footer={<Button variant="outline" className="w-full" onClick={onClose}>ปิด</Button>}
    >
      {isLoading || (!stats && !error) ? (
        <Skeleton className="h-24 w-full" />
      ) : error ? (
        <EmptyState title="โหลดไม่สำเร็จ" description={error.message} />
      ) : total === 0 ? (
        <EmptyState title="ยังไม่มีนักเรียนในห้องนี้" description="" />
      ) : (
        <div className="space-y-4">
          {/* the whole room at a glance: one bar split by outcome */}
          <section className="flex items-center gap-4 rounded-xl bg-muted px-3 py-2">
            <p className="shrink-0 text-sm tabular-nums">
              <span className="text-lg font-semibold">{done}</span>
              <span className="text-muted-foreground">/{total} ทำแล้ว</span>
            </p>
            <div role="img" aria-label={`ผ่าน ${count("pass")} ไม่ผ่าน ${count("fail")} กำลังทำ ${count("doing")} ยังไม่ทำ ${count("none")}`} className="flex h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-secondary">
              {(["pass", "fail", "doing"] as const).map((k) => (
                <span key={k} className={cn("h-full transition-[width]", BAR[k])} style={{ width: `${(100 * count(k)) / total}%` }} />
              ))}
            </div>
            <dl className="flex shrink-0 gap-3 text-center text-xs tabular-nums">
              {(Object.keys(STATUS) as (keyof typeof STATUS)[]).map((k) => (
                <div key={k}>
                  <dd className={cn("font-semibold", TEXT[k])}>{count(k)}</dd>
                  <dt className="text-[10px] text-muted-foreground">{STATUS[k][0]}</dt>
                </div>
              ))}
            </dl>
          </section>

          <ul className="flex flex-col">
            {lines.map(({ st, state, attempts, score }) => {
              const [label, tone] = STATUS[state];
              return (
                <li key={st.id} className="flex items-center gap-3 border-t border-border px-4 py-3 first:border-t-0">
                  <div className="relative shrink-0">
                    <Avatar name={`${st.first_name} ${st.last_name}`} src={studentAvatarUrl(st) ?? (st.profile ? avatarUrl(st.profile) : null)} className="h-10 w-10" />
                    {score !== null && <span className="absolute -bottom-1 -right-1 min-w-5 rounded-full bg-primary px-1 text-center text-[10px] font-semibold leading-4 tabular-nums text-primary-foreground ring-2 ring-background">{attempts}</span>}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium leading-5">{`${st.prefix ?? ""}${st.first_name} ${st.last_name}`}</p>
                    <p className="text-xs tabular-nums text-muted-foreground">{st.student_code}</p>
                  </div>
                  <span className={cn("flex min-w-[4.25rem] shrink-0 items-center justify-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium tabular-nums", tone)}>
                    {score === null && label}
                    {score !== null && <span className="font-semibold">{score}/{row.max_score}</span>}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </Sheet>
  );
}

/** Sets up one topic (`row` = its existing config) or, with `bulk`, every topic in `topics` at once with the same values. The caller leaves out topics it does not want touched (`bulk.skipped` counts them);
 *  `bulk.existing` (set id -> config) makes the save update a topic's existing config in place instead of creating one. */
function ConfigSheet({ assignment, topics, row, bulk, onClose }: { assignment: TeachingAssignment; topics: PlanPracticeTopic[]; row: PracticeScoreConfigRow | null; bulk?: { skipped: number; label?: string; existing?: Map<string, PracticeScoreConfigRow> }; onClose: () => void }) {
  const topic = topics[0]!;
  const maxPool = Math.max(...topics.map((t) => t.pool));
  const save = useSavePracticeScoreConfig();
  const toast = useToast();
  const [count, setCount] = useState(String(row?.question_count ?? Math.min(10, maxPool)));
  const [opens, setOpens] = useState(toLocalInput(row?.opens_at ?? null));
  const [closes, setCloses] = useState(toLocalInput(row?.closes_at ?? null));
  const [perDay, setPerDay] = useState(String(row?.attempts_per_day ?? 1));
  const [pass, setPass] = useState(String(row?.pass_pct ?? 50));
  const [max, setMax] = useState(String(row?.max_score ?? 10));
  const [minutes, setMinutes] = useState(row?.duration_minutes ? String(row.duration_minutes) : "");
  const { data: presets = [] } = usePracticeScorePresets();
  const delPreset = useDeletePracticeScorePreset();
  const [naming, setNaming] = useState(false);
  const [removing, setRemoving] = useState<PracticeScorePreset | null>(null);

  /** Fills only the values the preset stores; the rest of the form stays as it is. A draw size above this set's pool is capped to the pool. */
  const apply = (p: PracticeScorePreset) => {
    if (p.question_count !== null) setCount(String(Math.min(p.question_count, maxPool)));
    if (p.max_score !== null) setMax(String(p.max_score));
    if (p.attempts_per_day !== null) setPerDay(String(p.attempts_per_day));
    if (p.pass_pct !== null) setPass(String(p.pass_pct));
    if (p.duration_minutes !== null) setMinutes(String(p.duration_minutes));
    if (p.opens_at !== null) setOpens(toLocalInput(p.opens_at));
    if (p.closes_at !== null) setCloses(toLocalInput(p.closes_at));
  };

  const draft = (t: PlanPracticeTopic, id?: string) => ({ id, assignmentId: assignment.id, setId: t.set!.id, questionCount: Math.min(Number(count), t.pool), opensAt: fromLocalInput(opens), closesAt: fromLocalInput(closes), attemptsPerDay: Number(perDay), passPct: Number(pass), maxScore: Number(max), durationMinutes: minutes.trim() === "" ? null : Number(minutes) });
  const capped = bulk ? topics.filter((t) => t.pool < Number(count)).length : 0;
  const existingOf = (t: PlanPracticeTopic) => (t.set ? bulk?.existing?.get(t.set.id) : undefined);
  const overwritten = bulk ? topics.filter((t) => existingOf(t)).length : 0;
  const tried = bulk ? topics.filter((t) => (existingOf(t)?.done ?? 0) > 0).length : 0;
  const [running, setRunning] = useState(false);
  // One topic after another through the same save as a single topic; a failure (e.g. a locked term) does not stop the rest.
  const submitAll = async () => {
    setRunning(true);
    let ok = 0;
    const errors: string[] = [];
    for (const t of topics) {
      try { await save.mutateAsync(draft(t, existingOf(t)?.id)); ok++; } catch (e) { errors.push((e as Error).message); }
    }
    setRunning(false);
    if (errors.length === 0) toast(`ตั้งเก็บคะแนนแล้ว ${ok} หัวข้อ`);
    else toast(`ตั้งสำเร็จ ${ok} หัวข้อ ไม่สำเร็จ ${errors.length} หัวข้อ: ${errors[0]}`, "error");
    onClose();
  };
  const submit = () =>
    bulk
      ? void submitAll()
      : save.mutate(draft(topic, row?.id), { onSuccess: onClose, onError: (e) => toast(e.message, "error") });

  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={bulk ? (bulk.label ? `ตั้งเก็บคะแนน · ${bulk.label}` : "ตั้งเก็บคะแนนทั้งหมด") : row ? "แก้ไขการเก็บคะแนน" : "ตั้งเก็บคะแนน"}
      description={bulk ? `ตั้ง ${topics.length} หัวข้อ${overwritten > 0 ? ` · ทับค่าเดิม ${overwritten} หัวข้อ` : ""}${bulk.skipped > 0 ? ` · ข้าม ${bulk.skipped} หัวข้อที่ตั้งไว้แล้ว` : ""}${capped > 0 ? ` · ${capped} หัวข้อปรับจำนวนสุ่มตามคลังโจทย์` : ""}${tried > 0 ? ` · ${tried} หัวข้อมีนักเรียนทำแล้ว คะแนนเต็มที่เปลี่ยนจะคิดคะแนนดีที่สุดของพวกเขาใหม่` : ""}` : `${topic.name} โจทย์ในคลัง ${topic.pool} ข้อ`}
      footer={
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" onClick={onClose}>ยกเลิก</Button>
          <Button className="flex-1" onClick={submit} disabled={save.isPending || running}>บันทึก</Button>
        </div>
      }
    >
      <div className="space-y-4">
        {presets.length > 0 && (
          <section aria-label="ค่าสำเร็จรูปของฉัน">
            <h3 className="font-heading mb-2 px-0.5 text-[15px] font-semibold leading-tight">ค่าสำเร็จรูปของฉัน</h3>
            <ul className="flex flex-wrap gap-2">
              {presets.map((p) => (
                <li key={p.id} className="flex items-center overflow-hidden rounded-full bg-secondary text-sm">
                  <button type="button" onClick={() => apply(p)} className="tappable py-1.5 pl-3.5 pr-2 font-medium hover:bg-fill-strong">{p.name}</button>
                  <button type="button" onClick={() => setRemoving(p)} aria-label={`ลบ preset ${p.name}`} className="tappable py-1.5 pl-1 pr-3 text-muted-foreground hover:text-destructive">×</button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <FormSection title="การสุ่มและคะแนน">
          <Field label="สุ่มกี่ข้อ" required>
            <Input type="number" min={1} max={maxPool} value={count} onChange={(e) => setCount(e.target.value)} />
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
          <Field label="จับเวลา (นาที)">
            <Input type="number" min={1} max={600} placeholder="ไม่จำกัด" value={minutes} onChange={(e) => setMinutes(e.target.value)} />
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
        <Button variant="ghost" size="sm" className="w-full text-accent hover:bg-accent-soft" onClick={() => setNaming(true)}>บันทึกค่านี้เป็น preset</Button>
      </div>

      {naming && <PresetSaveSheet values={{ count, max, perDay, pass, minutes, opens, closes }} onClose={() => setNaming(false)} />}
      <ConfirmDialog
        open={!!removing}
        title="ลบ preset นี้"
        description={`ลบ “${removing?.name ?? ""}” ออกจากค่าสำเร็จรูปของคุณ การตั้งเก็บคะแนนที่ใช้ค่านี้ไปแล้วไม่เปลี่ยน`}
        pending={delPreset.isPending}
        onCancel={() => setRemoving(null)}
        onConfirm={() => removing && delPreset.mutate(removing.id, { onSuccess: () => setRemoving(null), onError: (e) => toast(e.message, "error") })}
      />
    </Sheet>
  );
}

/** Names a preset and picks which of the form's current values it keeps (dates are off by default: a fixed date rarely fits the next set). Same name overwrites. */
function PresetSaveSheet({ values, onClose }: { values: { count: string; max: string; perDay: string; pass: string; minutes: string; opens: string; closes: string }; onClose: () => void }) {
  const save = useSavePracticeScorePreset();
  const toast = useToast();
  const [name, setName] = useState("");
  const fields = [
    ["count", "สุ่มกี่ข้อ", values.count, true],
    ["max", "คะแนนเต็ม", values.max, true],
    ["perDay", "ทำได้วันละ (ครั้ง)", values.perDay, true],
    ["pass", "เกณฑ์ผ่าน (%)", values.pass, true],
    ["minutes", "จับเวลา (นาที)", values.minutes, true],
    ["opens", "เปิดรับ", values.opens, false],
    ["closes", "ปิดรับ", values.closes, false],
  ] as const;
  const [keep, setKeep] = useState<Record<string, boolean>>(() => Object.fromEntries(fields.map(([k, , v, on]) => [k, on && v !== ""])));
  const pick = (k: string) => (keep[k] ? values[k as keyof typeof values] : "");
  const num = (k: string) => (pick(k) === "" ? null : Number(pick(k)));
  const none = !fields.some(([k]) => keep[k] && values[k] !== "");

  const submit = () =>
    save.mutate(
      { name: name.trim(), question_count: num("count"), max_score: num("max"), attempts_per_day: num("perDay"), pass_pct: num("pass"), duration_minutes: num("minutes"), opens_at: fromLocalInput(pick("opens")), closes_at: fromLocalInput(pick("closes")) },
      { onSuccess: () => { toast("บันทึก preset แล้ว"); onClose(); }, onError: (e) => toast(e.message, "error") },
    );

  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title="บันทึกเป็น preset"
      footer={
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" onClick={onClose}>ยกเลิก</Button>
          <Button className="flex-1" onClick={submit} disabled={save.isPending || !name.trim() || none}>บันทึก</Button>
        </div>
      }
    >
      <div className="space-y-4">
        <FormSection title="ชื่อ preset">
          <Field label="ชื่อ" required>
            <Input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
          </Field>
        </FormSection>
        <FormSection title="ค่าที่จะเก็บ">
          {fields.map(([k, label, v]) => (
            <div key={k} className="flex min-h-9 items-center justify-between gap-4 text-sm">
              <div className="min-w-0">
                <p>{label}</p>
                <p className="text-xs tabular-nums text-muted-foreground">{v === "" ? "ไม่ได้ตั้ง" : v.replace("T", " ")}</p>
              </div>
              <Switch size="xs" checked={!!keep[k] && v !== ""} disabled={v === ""} onChange={(on) => setKeep((s) => ({ ...s, [k]: on }))} label={`เก็บ ${label}`} />
            </div>
          ))}
        </FormSection>
        <p className="px-1 text-xs text-muted-foreground">ใช้ชื่อเดิมซ้ำเพื่อทับ preset ที่มีอยู่ ค่าที่ไม่เก็บจะไม่ถูกเปลี่ยนตอนนำ preset ไปใช้</p>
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
