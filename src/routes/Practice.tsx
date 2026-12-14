import { useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { useAuth } from "@/auth/AuthProvider";
import { preloadQuestionPromptView, QuestionPromptView } from "@/components/editor/LazyQuestionPromptView";
import {
  AppsIcon,
  CartIcon,
  ChevronBack,
  CheckmarkCircleIcon,
  ChevronForward,
  ListIcon,
  PencilIcon,
  Plus,
  PrintIcon,
  Search,
  X,
  DocumentTextIcon,
} from "@/components/icons";
import { ExamPaper, type PaperQuestion } from "@/components/ExamPaper";
import { Modal } from "@/components/Modal";
import { PracticeBasketProvider, usePracticeBasket } from "@/components/PracticeBasket";
import { PrintQuestionSheet } from "@/components/PrintQuestionSheet";
import { Sheet } from "@/components/Sheet";
import { useToast } from "@/components/Toast";
import {
  Button,
  Card,
  EmptyState,
  Input,
  Select,
  Skeleton,
} from "@/components/ui";
import { useMyChildren } from "@/hooks/useAttendance";
import { subjectCoverUrl, useLearningAreas } from "@/hooks/useCurriculum";
import { useGradeLevels } from "@/hooks/useCurriculumStructure";
import { useSubjectColors } from "@/hooks/useSubjectColors";
import {
  useSubjectsByIds,
  type ExamQuestionWithChoices,
} from "@/hooks/useExamBank";
import { GlyphTile } from "@/components/IconTile";
import { useRoomLabel } from "@/routes/Exams";
import { levelTone } from "@/lib/gradeLevels";
import {
  useCreatePracticeSet,
  useTopicPracticeSet,
  useExamQuestionsByIds,
  useMyPracticeAttempts,
  usePracticeHome,
  usePracticeAttemptAnswers,
  usePracticeSetProgress,
  usePracticeSetQuestions,
  usePracticeTopicsByIds,
  useTopicPracticeCounts,
  useSavePracticeAnswer,
  DEFAULT_DRAW,
  DRAW_ALL,
  useSetPracticeDrawCount,
  useSetPracticeSetQuestions,
  useStartPracticeAttempt,
  useSubmitPracticeAttempt,
} from "@/hooks/usePractice";
import type { PracticeHomeSet, PracticeSubject } from "@/lib/practiceHome";
import { useDepartments } from "@/hooks/useProfiles";
import { useDocStatus } from "@/hooks/useTeachingDoc";
import { scoreWindow, useMyPracticeScoreConfigs, useStartScoredAttempt } from "@/hooks/usePracticeScore";
import { usePlanOutline, usePlanSubjects, type PlanLessonNode } from "@/hooks/usePlan";
import { gradeShortLabel } from "@/lib/gradeLevels";
import { canManage, isOrgWide } from "@/lib/roles";
import { GradeBadges, SubjectTile } from "@/routes/CurriculumMap";
import { QuestionSheet } from "@/routes/ExamBank";
import { AreaRow, areaOf, blueChip, chip, type CardSubject } from "@/routes/MyCurriculum";
import type {
  PracticeAttempt,
  GradeLevel,
  PracticeScoreMine,
  PracticeSet,
  Student,
} from "@/lib/database.types";
import { cn } from "@/lib/utils";
import { serverNow } from "@/lib/serverClock";

import { DIFFICULTY_BADGE_CLASS, DIFFICULTY_LABEL, QUESTION_TYPE_LABEL } from "@/lib/examDifficulty";

/**
 * Both teacher/manager (curate sets) and student/parent (practice) render
 * from here — role-branched, same shape as Exams.tsx. A manager
 * (canManage — super_admin/director/staff/dept_head) gets the teacher-side
 * view scoped to every subject in their department rather than "my
 * assignments", mirroring can_write_practice_subject's can_manage()+
 * department grant in migration 0053 (same as ExamBank's fix). See
 * migration 0053.
 */
export function Practice() {
  const { profile: me, myStudent } = useAuth();
  const isTeacher = me?.roles.includes("teacher") ?? false;
  const isManager = me ? canManage(me.roles) : false;
  const isParent = me?.roles.includes("parent") ?? false;
  useEffect(() => preloadQuestionPromptView(), []); // editor chunk downloads while the first data loads

  if (isTeacher || isManager) return <PracticeBasketProvider><TeacherPractice me={me!} /></PracticeBasketProvider>;
  if (myStudent || isParent) return <StudentPractice />;
  return (
    <Card className="text-sm text-muted-foreground">
      ไม่มีสิทธิ์เข้าถึงเมนูนี้
    </Card>
  );
}

// ============================================================== teacher side

/** Cards of the ผังการเรียน subjects of the teacher's department -> ชั้น -> บทเรียน -> หัวข้อ -> แบบฝึกหัดของหัวข้อ. Not tied to catalog subjects (0174). */
function TeacherPractice({
  me,
}: {
  me: NonNullable<ReturnType<typeof useAuth>["profile"]>;
}) {
  const orgWide = isOrgWide(me.roles);
  const { data: departments = [] } = useDepartments();
  const [pickedDept, setPickedDept] = useState("");
  const departmentId = orgWide ? pickedDept : (me.department_id ?? "");
  const { data: planSubjects = [] } = usePlanSubjects(departmentId || null);
  const { data: grades = [] } = useGradeLevels(departmentId || null);
  const [search, setSearch] = useState("");
  const [view, setView] = useState<"grid" | "list">("grid");
  const [subjectId, setSubjectId] = useState("");
  const [gradeId, setGradeId] = useState("");
  const [topic, setTopic] = useState<{ id: string; name: string } | null>(null);

  useEffect(() => {
    setSubjectId("");
    setGradeId("");
    setTopic(null);
  }, [departmentId]);

  const subject = planSubjects.find((s) => s.id === subjectId) ?? null;
  if (subject) {
    return (
      <PlanOutline
        subject={subject}
        grades={grades}
        gradeId={gradeId}
        topic={topic}
        setGradeId={setGradeId}
        setTopic={setTopic}
        onExit={() => {
          setSubjectId("");
          setGradeId("");
        }}
      />
    );
  }

  const q = search.trim().toLowerCase();
  const shown = planSubjects.filter((s) => !q || s.name.toLowerCase().includes(q));
  const gradeOf = (s: (typeof planSubjects)[number]) =>
    grades.filter((g) => s.gradeLevelIds.includes(g.id)).sort((a, b) => a.sort_order - b.sort_order);

  return (
    <div className="page-fill gap-5">
      <div className="flex shrink-0 flex-wrap gap-2">
        {orgWide && (
          <Select
            className="w-auto min-w-[10rem]"
            value={pickedDept}
            onChange={(e) => setPickedDept(e.target.value)}
            aria-label="แผนก"
            placeholder="เลือกแผนก"
          >
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </Select>
        )}
        <div className="relative min-w-[12rem] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ค้นหาวิชา..."
            className="pl-9"
            aria-label="ค้นหา"
          />
        </div>
        <div className="flex h-8 rounded-lg border border-border bg-card p-0.5">
          {(["grid", "list"] as const).map((v) => (
            <button
              key={v}
              type="button"
              aria-label={v === "grid" ? "มุมมองกริด" : "มุมมองรายการ"}
              aria-pressed={view === v}
              onClick={() => setView(v)}
              className={cn(
                "flex h-full w-8 items-center justify-center rounded-md",
                view === v ? "bg-muted text-foreground" : "text-muted-foreground",
              )}
            >
              {v === "grid" ? <AppsIcon className="h-3.5 w-3.5" /> : <ListIcon className="h-3.5 w-3.5" />}
            </button>
          ))}
        </div>
      </div>

      {!departmentId ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState title="เลือกแผนก" description="เลือกแผนกเพื่อดูวิชาในผังการเรียน" />
        </div>
      ) : shown.length === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            title="ไม่พบรายวิชา"
            description={planSubjects.length === 0 ? "ยังไม่มีวิชาในผังการเรียน" : "ลองเปลี่ยนคำค้นหา"}
          />
        </div>
      ) : view === "list" ? (
        <div className="table-panel rounded-none border-t border-border shadow-none">
          <div className="table-panel-scroll scrollbar-hidden">
            <table className="w-full min-w-[32rem] text-[13px]">
              <thead className="text-left text-xs">
                <tr>
                  <th className="px-4 py-3">วิชา</th>
                  <th className="px-4 py-3">ระดับชั้น</th>
                  <th className="px-4 py-3 text-right">บท</th>
                  <th className="px-4 py-3 text-right">หัวข้อ</th>
                  <th className="w-10 px-4 py-3" />
                </tr>
              </thead>
              <tbody>
                {shown.map((s) => (
                  <tr
                    key={s.id}
                    onClick={() => setSubjectId(s.id)}
                    className="h-14 cursor-pointer border-t border-border first:border-t-0 active:bg-muted"
                  >
                    <td className="max-w-xs px-4 py-2">
                      <span className="flex items-center gap-3">
                        <SubjectTile subject={s} size="sm" />
                        <span className="truncate">{s.name}</span>
                      </span>
                    </td>
                    <td className="px-4 py-2">
                      <GradeBadges grades={gradeOf(s)} />
                    </td>
                    <td className="px-4 py-2 text-right">{s.lessonCount}</td>
                    <td className="px-4 py-2 text-right">{s.topicCount}</td>
                    <td className="px-4 py-2 text-muted-foreground">
                      <ChevronForward className="h-3 w-3" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {shown.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setSubjectId(s.id)}
              className="group flex flex-col gap-3 rounded-xl bg-card p-4 text-left shadow-card transition-shadow hover:shadow-float"
            >
              <div className="flex min-w-0 items-start gap-3">
                <SubjectTile subject={s} />
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <div className="truncate text-sm font-bold">{s.name}</div>
                  <div className="text-[11px] text-muted-foreground">
                    {s.lessonCount} บท · {s.topicCount} หัวข้อ
                  </div>
                  <GradeBadges grades={gradeOf(s)} />
                </div>
              </div>
              <div className="mt-auto flex justify-end pt-2">
                <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-muted text-foreground">
                  <ChevronForward className="h-3.5 w-3.5" />
                </span>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** ชั้น -> บทเรียน -> หัวข้อ of one ผังการเรียน subject, read-only. The ชั้น level is skipped when the subject only has one grade. */
function PlanOutline({
  subject,
  grades,
  gradeId,
  topic,
  setGradeId,
  setTopic,
  onExit,
}: {
  subject: { id: string; name: string };
  grades: GradeLevel[];
  gradeId: string;
  topic: { id: string; name: string } | null;
  setGradeId: (id: string) => void;
  setTopic: (t: { id: string; name: string } | null) => void;
  onExit: () => void;
}) {
  const { data: lessons = [] } = usePlanOutline(subject.id);
  const gradeIds = [...new Set(lessons.map((l) => l.grade_level_id))];
  const sortedGrades = grades.filter((g) => gradeIds.includes(g.id)).sort((a, b) => a.sort_order - b.sort_order);
  const activeGradeId = sortedGrades.find((g) => g.id === gradeId)?.id ?? sortedGrades[0]?.id ?? "";

  const gradeLessons = lessons.filter((l) => l.grade_level_id === activeGradeId);
  // One query for the whole grade: the summary and every lesson's meter need counts while collapsed.
  const { data: counts } = useTopicPracticeCounts(gradeLessons.flatMap((l) => l.topics.map((t) => t.id)));
  // The page-wide draw button covers every grade of the subject; topics with no set yet have nothing to store it on.
  const { data: allSets } = useTopicPracticeCounts(lessons.flatMap((l) => l.topics.map((t) => t.id)));
  const [drawOpen, setDrawOpen] = useState(false);
  const [drawDraft, setDrawDraft] = useState(String(DEFAULT_DRAW));
  const setDraw = useSetPracticeDrawCount();
  const toast = useToast();

  if (topic) {
    return <TopicExercises topic={topic} onBack={() => setTopic(null)} />;
  }

  return (
    <div className="page-fill">
      <div className="toolbar shrink-0">
        <Button size="sm" variant="ghost" onClick={onExit}>
          <ChevronForward className="h-3 w-3 rotate-180" /> {subject.name}
        </Button>
        <div className="flex-1" />
        <Button size="sm" variant="outline" disabled={!allSets?.size} onClick={() => { setDrawDraft(String(DEFAULT_DRAW)); setDrawOpen(true); }}>
          ตั้งค่าการสุ่มทุกหัวข้อ
        </Button>
      </div>
      <DrawModal
        open={drawOpen}
        onOpenChange={setDrawOpen}
        draft={drawDraft}
        setDraft={setDrawDraft}
        pending={setDraw.isPending}
        hint={`ใช้กับ ${allSets?.size ?? 0} ชุดของทุกชั้นในวิชานี้ ทับค่าเดิม`}
        onSave={(count) =>
          setDraw.mutate(
            { setIds: [...(allSets?.values() ?? [])].map((v) => v.setId), count },
            { onSuccess: () => { setDrawOpen(false); toast(`ตั้งค่าการสุ่มให้ ${allSets?.size ?? 0} ชุดแล้ว`); }, onError: () => toast("บันทึกไม่สำเร็จ", "error") },
          )
        }
      />
      {sortedGrades.length > 1 && (
        <div className="scrollbar-hidden flex w-full shrink-0 gap-0 overflow-x-auto border-b border-border" role="tablist">
          {sortedGrades.map((g) => (
            <button
              key={g.id}
              type="button"
              role="tab"
              aria-selected={activeGradeId === g.id}
              onClick={() => setGradeId(g.id)}
              className={cn(
                "-mb-px inline-flex h-8 min-w-0 flex-1 items-center justify-center border-b-2 px-3 text-xs font-medium transition-colors",
                activeGradeId === g.id
                  ? "border-foreground text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              <span className="truncate">{gradeShortLabel(g.code)}</span>
            </button>
          ))}
        </div>
      )}

      {gradeLessons.length === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            title="ยังไม่มีบทเรียนในผังการเรียน"
            description="เพิ่มได้ที่หน้าผังการเรียน (ฝ่ายวิชาการ)"
            action={
              <Link to="/curriculum-map" className="text-xs underline">
                ไปที่ผังการเรียน
              </Link>
            }
          />
        </div>
      ) : (
        <div className="scrollbar-hidden -mx-2 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-2 pb-2 pt-3">
          {gradeLessons.map((l, i) => (
            <PlanLessonCard key={l.id} lesson={l} index={i} counts={counts} grades={grades} onOpenTopic={setTopic} />
          ))}
        </div>
      )}
    </div>
  );
}

/** Meter fill by how much is covered: red under 40%, amber under 80%, green from 80% — the percentage is always printed beside it, so colour is not the only cue. */
/** A lesson can be tagged with subjects of other grades (ม.4–6 share lessons); show only those suggested for the lesson's own grade. Subjects with no suggested grade stay. */
const gradeTags = (l: PlanLessonNode) =>
  l.tags.filter((t) => !t.subject.suggested_grade_level_id || t.subject.suggested_grade_level_id === l.grade_level_id);

const coverageTone = (pct: number) => (pct < 40 ? "bg-destructive" : pct < 80 ? "bg-warning" : "bg-success");

type TopicCounts = Map<string, { setId: string; count: number }> | undefined;

/** One ผังการเรียน lesson as a collapsible card — its topics show their question count, open that topic's แบบฝึกหัด, and print. */
function PlanLessonCard({
  lesson,
  index,
  counts,
  grades,
  onOpenTopic,
}: {
  lesson: PlanLessonNode;
  index: number;
  counts: TopicCounts;
  grades: GradeLevel[];
  onOpenTopic: (t: { id: string; name: string }) => void;
}) {
  const [open, setOpen] = useState(false);
  const [printTopic, setPrintTopic] = useState<{ id: string; name: string; setId: string; no: string } | null>(null);
  const colors = useSubjectColors(grades); // badge hue = กลุ่มสาระ of the subject, shade = grade — same as the timetable
  const covered = lesson.topics.filter((t) => (counts?.get(t.id)?.count ?? 0) > 0).length;
  const pct = lesson.topics.length ? Math.round((100 * covered) / lesson.topics.length) : 0;
  return (
    <div className="shrink-0 overflow-hidden rounded-xl bg-card shadow-card">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-16 w-full items-center gap-3 px-4 py-3 text-left hover:bg-background sm:px-5"
      >
        <ChevronForward className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-background text-[13px] font-medium tabular-nums shadow-[inset_0_0_0_1px_hsl(var(--border))]">
          {index + 1}
        </span>
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-base font-semibold leading-6">{lesson.name}</span>
          {gradeTags(lesson).map(({ linkId, subject }) => (
            <span key={linkId} title={subject.name_th} className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium uppercase", colors.shade(subject.learning_area_id, lesson.grade_level_id))}>
              {subject.code}
            </span>
          ))}
        </div>
        {counts && lesson.topics.length > 0 && (
          <span className="flex shrink-0 items-center gap-3">
            <span className="hidden text-xs tabular-nums text-muted-foreground sm:inline">
              {pct}%
            </span>
            <span aria-hidden className="block h-1 w-14 overflow-hidden rounded-full bg-muted">
              <span className={cn("block h-1 transition-[width]", coverageTone(pct))} style={{ width: `${pct}%` }} />
            </span>
          </span>
        )}
        {!counts && <span className="shrink-0 text-xs text-muted-foreground">{lesson.topics.length} หัวข้อ</span>}
      </button>
      {open && (
        <ol className="flex flex-col border-t border-border px-2 pb-2 pt-1">
          {lesson.topics.length === 0 && <li className="px-3 py-2 text-xs text-muted-foreground">ยังไม่มีหัวข้อ</li>}
          {lesson.topics.map((t, i) => {
            const info = counts?.get(t.id);
            const n = info?.count ?? 0;
            const no = `${index + 1}.${i + 1}`;
            return (
              <li key={t.id} className="flex items-center rounded-md hover:bg-muted">
                <button
                  type="button"
                  onClick={() => onOpenTopic({ id: t.id, name: t.name })}
                  className="flex min-h-12 min-w-0 flex-1 items-center gap-3 px-3 text-left text-sm"
                >
                  <span className="w-10 shrink-0 text-[13px] tabular-nums text-muted-foreground">{no}</span>
                  <span className="min-w-0 flex-1 truncate">{t.name}</span>
                  {counts &&
                    (n > 0 ? (
                      <span className="shrink-0 rounded-full bg-success/15 px-2.5 py-0.5 text-xs font-medium tabular-nums text-success">{n} ข้อ</span>
                    ) : (
                      <span className="shrink-0 rounded-full bg-warning/15 px-2.5 py-0.5 text-xs font-medium text-warning">ยังไม่มีโจทย์</span>
                    ))}
                  <ChevronForward className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                </button>
                {/* Print only with questions; the empty row gets "+" to the same editor (the row itself opens it too). */}
                {n > 0 && info ? (
                  <Button size="icon" variant="ghost" className="mr-1 h-8 w-8 shrink-0" aria-label={`พิมพ์แบบฝึกหัด ${t.name}`} title="พิมพ์แบบฝึกหัด" onClick={() => setPrintTopic({ id: t.id, name: t.name, setId: info.setId, no })}>
                    <PrintIcon className="h-4 w-4" />
                  </Button>
                ) : counts ? (
                  <Button size="icon" variant="ghost" className="mr-1 h-8 w-8 shrink-0" aria-label={`เพิ่มโจทย์ ${t.name}`} title="เพิ่มโจทย์" onClick={() => onOpenTopic({ id: t.id, name: t.name })}>
                    <Plus className="h-4 w-4" />
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
      {printTopic && <TopicPrint lesson={lesson} lessonNo={index + 1} topic={printTopic} onDone={() => setPrintTopic(null)} />}
    </div>
  );
}

/** Print preview of one topic's แบบฝึกหัด: loads the set's bank questions in set order, with a student/answer-key toggle. Teacher-only (the lesson card is). */
function TopicPrint({ lesson, lessonNo, topic, onDone }: { lesson: PlanLessonNode; lessonNo: number; topic: { name: string; setId: string; no: string }; onDone: () => void }) {
  const { data: rows } = usePracticeSetQuestions(topic.setId);
  const ids = rows?.map((r) => r.question_id) ?? [];
  const { data: bank } = useExamQuestionsByIds(ids);
  if (!rows || !bank) return null;
  const byId = new Map(bank.map((q) => [q.id, q]));
  const questions = ids.map((id) => byId.get(id)).filter((q): q is ExamQuestionWithChoices => !!q);
  const subjects = gradeTags(lesson).map((t) => `${t.subject.code} ${t.subject.name_th}`).join(", ");
  return (
    <PrintQuestionSheet
      heading="แบบฝึกหัด"
      lines={[
        ...(subjects ? [`วิชา ${subjects}`] : []),
        `ด่าน ${lessonNo} ${lesson.name} · ${topic.no} ${topic.name}`,
        `${questions.length} ข้อ\u2003${questions.reduce((n, q) => n + q.points, 0)} คะแนน`,
      ]}
      questions={questions}
      onDone={onDone}
    />
  );
}

/** แบบฝึกหัดของหัวข้อ — one teacher-curated set per topic (0174), created on the first add. Opens SetDetail, whose "เพิ่มโจทย์" is a centered pop-up. */
function TopicExercises({ topic, onBack }: { topic: { id: string; name: string }; onBack: () => void }) {
  const { profile: me } = useAuth();
  const { data: existing, isLoading } = useTopicPracticeSet(topic.id);
  const createSet = useCreatePracticeSet();
  const toast = useToast();
  const [created, setCreated] = useState<PracticeSet | null>(null);
  const set = existing ?? created;

  if (set) return <SetDetail set={set} onBack={onBack} autoAdd={!!created && !existing} topicName={topic.name} />;

  return (
    <div className="page-fill">
      <div className="toolbar shrink-0">
        <Button size="sm" variant="ghost" onClick={onBack}>
          <ChevronForward className="h-3 w-3 rotate-180" /> {topic.name}
        </Button>
      </div>
      <div className="flex flex-1 items-center justify-center">
        {isLoading ? (
          <Skeleton className="h-24 w-64" />
        ) : (
          <EmptyState
            title="ยังไม่มีแบบฝึกหัด"
            description="เพิ่มแบบฝึกหัดเพื่อเริ่มใส่โจทย์"
            action={
              <Button
                size="sm"
                variant="outline"
                disabled={createSet.isPending || !me}
                onClick={() =>
                  createSet.mutate(
                    { subject_id: null, created_by: me!.id, topic_id: topic.id },
                    {
                      onSuccess: setCreated,
                      onError: () => toast("เพิ่มไม่สำเร็จ", "error"),
                    },
                  )
                }
              >
                <Plus className="h-3 w-3" /> เพิ่มแบบฝึกหัด
              </Button>
            }
          />
        )}
      </div>
    </div>
  );
}

/** Click-to-edit name — swaps to an Input on click, saves on blur/Enter. Used for both lesson and topic rename. */
export function EditableName({
  value,
  onSave,
  noMotion,
}: {
  value: string;
  onSave: (name: string) => void;
  /** Drops the press-scale animation on the pencil button. */
  noMotion?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);

  function save() {
    setEditing(false);
    const name = draft.trim();
    if (name && name !== value) onSave(name);
  }

  return (
    <>
      <Button
        size="icon"
        variant="ghost"
        aria-label="แก้ไขชื่อ"
        className={noMotion ? "active:scale-100" : undefined}
        onClick={() => {
          setDraft(value);
          setEditing(true);
        }}
      >
        <PencilIcon className="h-3 w-3" />
      </Button>
      {editing && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
          onMouseDown={(e) => e.target === e.currentTarget && setEditing(false)}
          onKeyDown={(e) => e.key === "Escape" && setEditing(false)}
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-label="แก้ไขชื่อ"
            className="flex w-full max-w-md flex-col gap-4 rounded-2xl border border-border bg-card p-5 shadow-xl"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <h2 className="text-sm font-bold">แก้ไขชื่อ</h2>
            <Input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="ชื่อ" />
            <div className="flex gap-2">
              <Button type="button" variant="outline" className="flex-1" onClick={() => setEditing(false)}>
                ยกเลิก
              </Button>
              <Button type="submit" className="flex-1" disabled={!draft.trim()}>
                บันทึก
              </Button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}

const drawToDraft = (n: number | null) => ((n ?? DEFAULT_DRAW) >= DRAW_ALL ? "" : String(n ?? DEFAULT_DRAW));
const drawLabel = (n: number | null) => ((n ?? DEFAULT_DRAW) >= DRAW_ALL ? "ทั้งหมด" : `${n ?? DEFAULT_DRAW} ข้อ`);

/** "สุ่ม N ข้อต่อรอบ" form shared by one set and the whole-subject button. Empty = ทั้งหมด. */
function DrawModal({ open, onOpenChange, draft, setDraft, pending, hint, onSave }: { open: boolean; onOpenChange: (o: boolean) => void; draft: string; setDraft: (v: string) => void; pending: boolean; hint: string; onSave: (count: number) => void }) {
  return (
    <Modal
      open={open}
      onOpenChange={onOpenChange}
      title="ตั้งค่าการสุ่มโจทย์ (โหมดฝึก)"
      description="นักเรียนฝึกแต่ละรอบจะได้โจทย์สุ่มกี่ข้อ เว้นว่างไว้ = ทำครบทุกข้อ ชุดที่ไม่เคยตั้งค่าสุ่ม 10 ข้อ มีผลกับรอบฝึกถัดไป ไม่กระทบโหมดเก็บคะแนน"
      footer={
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" onClick={() => onOpenChange(false)}>ยกเลิก</Button>
          <Button className="flex-1" disabled={pending} onClick={() => { const n = Math.floor(Number(draft)); onSave(draft.trim() && n > 0 ? n : DRAW_ALL); }}>บันทึก</Button>
        </div>
      }
    >
      <label className="flex flex-wrap items-center gap-2 text-sm">
        สุ่ม
        <Input type="number" min={1} inputMode="numeric" className="w-24" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="ทั้งหมด" aria-label="จำนวนข้อที่สุ่มต่อรอบ" />
        ข้อต่อรอบ <span className="text-muted-foreground">({hint})</span>
      </label>
    </Modal>
  );
}

/** A tag that names a ระดับชั้น (ม.1, ป.4, ปวช.2…) gets that grade's hue; other tags stay neutral. */
const GRADE_TAG = /^(ม|ป|อ|ปวช|ปวส)\.?\s*\d/;
const PAGE_SIZE_KEY = "helix.practice.pageSize";
const PAGE_SIZES = [5, 10, 20, 0]; // 0 = ทั้งหมด

function SetDetail({
  set,
  onBack,
  autoAdd = false,
  topicName,
}: {
  set: PracticeSet;
  onBack: () => void;
  autoAdd?: boolean;
  /** Known up front by the topic page; avoids waiting on the topic lookup so the form can prefill "ชื่อเนื้อหา" on first render. */
  topicName?: string;
}) {
  const { profile: me } = useAuth();
  const { data: setQuestions = [] } = usePracticeSetQuestions(set.id);
  const { data: progress, isLoading } = usePracticeSetProgress(set.id);

  const questionById = new Map(setQuestions.map((q) => [q.question_id, q]));
  const { data: fullQuestions = [] } = useExamQuestionsByIds(
    setQuestions.map((q) => q.question_id),
  );
  const submittedCount = progress?.attempts.length ?? 0;
  const avgScore =
    submittedCount > 0
      ? (
          progress!.attempts.reduce((s, a) => s + (a.score ?? 0), 0) /
          submittedCount
        ).toFixed(1)
      : null;
  const [pageSize, setPageSize] = useState(() => Number(localStorage.getItem(PAGE_SIZE_KEY)) || 10);
  const [page, setPage] = useState(0);
  const [drawOpen, setDrawOpen] = useState(false);
  const [drawDraft, setDrawDraft] = useState("");
  const setDraw = useSetPracticeDrawCount();
  const [addingQuestion, setAddingQuestion] = useState(autoAdd);
  const [editingQuestion, setEditingQuestion] =
    useState<ExamQuestionWithChoices | null>(null);
  const setSetQuestions = useSetPracticeSetQuestions();
  const basket = usePracticeBasket();
  const toast = useToast();
  const { data: [topic] = [] } = usePracticeTopicsByIds(
    set.topic_id ? [set.topic_id] : [],
  );
  const displayName = set.title ?? topic?.name ?? "—";
  const sortedQuestions = [...fullQuestions].sort(
    (a, b) => (questionById.get(a.id)?.position ?? 0) - (questionById.get(b.id)?.position ?? 0),
  );
  const size = pageSize || sortedQuestions.length || 1;
  const pageCount = Math.max(1, Math.ceil(sortedQuestions.length / size));
  const curPage = Math.min(page, pageCount - 1); // a delete on the last page can leave it empty
  const start = curPage * size;

  return (
    <div className="page-fill">
      <div className="toolbar shrink-0">
        <Button
          size="icon"
          variant="ghost"
          onClick={onBack}
          aria-label="ย้อนกลับ"
        >
          <ChevronBack className="h-4 w-4" />
        </Button>
        <div className="min-w-0 flex-1">
          <p className="font-heading truncate text-sm font-semibold">
            {displayName}
          </p>
          <p className="text-xs text-muted-foreground">
            {setQuestions.length} ข้อ · ทำแล้ว {submittedCount} ครั้ง
            {avgScore != null && ` · เฉลี่ย ${avgScore} คะแนน`}
          </p>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setDrawDraft(drawToDraft(set.practice_draw_count));
            setDrawOpen(true);
          }}
        >
          {`สุ่ม ${drawLabel(set.practice_draw_count)}`}
        </Button>
        <Button size="sm" onClick={() => setAddingQuestion(true)}>
          <Plus className="h-3 w-3" /> เพิ่มโจทย์
        </Button>
      </div>

      <DrawModal
        open={drawOpen}
        onOpenChange={setDrawOpen}
        draft={drawDraft}
        setDraft={setDrawDraft}
        pending={setDraw.isPending}
        hint={`ชุดนี้มี ${setQuestions.length} ข้อ`}
        onSave={(count) => setDraw.mutate({ setIds: [set.id], count }, { onSuccess: () => setDrawOpen(false), onError: () => toast("บันทึกไม่สำเร็จ", "error") })}
      />

      {me && (
        <QuestionSheet
          open={addingQuestion}
          onOpenChange={setAddingQuestion}
          subjectId={set.subject_id}
          planTopicId={set.topic_id}
          modal
          teacherId={me.id}
          question={null}
          defaultTopic={topicName ?? topic?.name}
          onSaved={(id) =>
            setSetQuestions.mutate(
              {
                setId: set.id,
                questionIds: [...setQuestions.map((q) => q.question_id), id],
              },
              { onError: () => toast("เพิ่มโจทย์เข้าชุดไม่สำเร็จ", "error") },
            )
          }
        />
      )}

      {me && (
        <QuestionSheet
          key={editingQuestion?.id ?? "none"}
          open={!!editingQuestion}
          onOpenChange={(v) => !v && setEditingQuestion(null)}
          subjectId={set.subject_id}
          planTopicId={set.topic_id}
          modal
          teacherId={me.id}
          question={editingQuestion}
        />
      )}

      {isLoading ? (
        <div className="table-panel-scroll space-y-3 py-1" role="status" aria-label="กำลังโหลด">
          {[0, 1, 2].map((i) => (
            <div key={i} className="rounded-lg border border-border bg-card p-3 text-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="flex flex-1 flex-wrap items-center gap-1.5">
                  <Skeleton className="h-4 w-6" />
                  <Skeleton className="h-4 w-16 rounded-full" />
                  <Skeleton className="h-4 w-12 rounded-full" />
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Skeleton className="h-6 w-6 rounded-md" />
                  <Skeleton className="h-6 w-6 rounded-md" />
                </div>
              </div>
              <Skeleton className="mt-2 h-3.5 w-3/4" />
              <div className="mt-3 space-y-2">
                <Skeleton className="h-3 w-1/2" />
                <Skeleton className="h-3 w-2/5" />
              </div>
            </div>
          ))}
        </div>
      ) : setQuestions.length === 0 ? (
        <EmptyState title="ชุดนี้ยังไม่มีโจทย์" description="" />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="table-panel-scroll space-y-3 py-1">
            {sortedQuestions
              .slice(start, start + size)
              .map((q, i) => (
                <div
                  key={q.id}
                  className="rounded-lg border border-border bg-card p-3 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex flex-1 flex-wrap items-center gap-1.5 text-sm font-medium">
                      <span>#{start + i + 1}</span>
                      <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-foreground">
                        {QUESTION_TYPE_LABEL[q.question_type]}
                      </span>
                      <span
                        className={cn(
                          "rounded-full px-1.5 py-0.5 text-[10px] font-normal",
                          DIFFICULTY_BADGE_CLASS[q.difficulty],
                        )}
                      >
                        {DIFFICULTY_LABEL[q.difficulty]}
                      </span>
                      {q.tags.map((t) => (
                        <span key={t} className={cn("rounded-full px-1.5 py-0.5 text-[10px]", GRADE_TAG.test(t) ? cn("font-medium", levelTone(t)) : "border border-border font-normal text-muted-foreground")}>
                          {t}
                        </span>
                      ))}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        size="sm"
                        variant={basket.has(q.id) ? "accent" : "outline"}
                        aria-pressed={basket.has(q.id)}
                        onClick={() => basket.toggle(q)}
                      >
                        <CartIcon className="mr-1 h-3.5 w-3.5" />
                        {basket.has(q.id) ? "อยู่ในตะกร้า" : "ใส่ตะกร้า"}
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label="แก้ไขโจทย์"
                        onClick={() => setEditingQuestion(q)}
                      >
                        <PencilIcon className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label="ลบ"
                        onClick={() => {
                          if (!confirm("เอาโจทย์นี้ออกจากชุด?")) return;
                          setSetQuestions.mutate(
                            {
                              setId: set.id,
                              questionIds: setQuestions
                                .filter((sq) => sq.question_id !== q.id)
                                .map((sq) => sq.question_id),
                            },
                            {
                              onError: () =>
                                toast("เอาโจทย์ออกไม่สำเร็จ", "error"),
                            },
                          );
                        }}
                      >
                        <X className="h-3 w-3" />
                      </Button>
                    </div>
                  </div>
                  <div className="mt-2 text-sm font-medium">
                    <QuestionPromptView value={q.prompt_json} />
                  </div>
                  {q.question_type === "short_answer" ? (
                    <p className="mt-3 text-muted-foreground">
                      เฉลย: {q.correct_answer}
                    </p>
                  ) : (
                    <ul className="mt-3 space-y-2">
                      {q.choices.map((c) => (
                        <li
                          key={c.id}
                          className={cn(
                            "flex items-center gap-1.5",
                            c.is_correct && "font-medium text-success",
                          )}
                        >
                          {c.is_correct ? "✓" : "○"} <QuestionPromptView value={c.label_json} />
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
          </div>
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border pt-2 text-xs font-medium text-foreground">
            <label className="flex items-center gap-2">
              ต่อหน้า
              <Select
                className="h-8 w-auto text-xs font-medium text-foreground"
                value={String(pageSize)}
                onChange={(e) => {
                  const n = Number(e.target.value);
                  setPageSize(n);
                  setPage(0);
                  localStorage.setItem(PAGE_SIZE_KEY, String(n));
                }}
                aria-label="จำนวนโจทย์ต่อหน้า"
              >
                {PAGE_SIZES.map((n) => (
                  <option key={n} value={n}>{n || "ทั้งหมด"}</option>
                ))}
              </Select>
            </label>
            {pageCount > 1 && (
              <div className="flex items-center gap-1">
                <Button size="icon" variant="ghost" aria-label="หน้าก่อนหน้า" disabled={curPage === 0} onClick={() => setPage(curPage - 1)}>
                  <ChevronBack className="h-4 w-4" />
                </Button>
                <span>
                  {start + 1}–{Math.min(start + size, sortedQuestions.length)} จาก {sortedQuestions.length}
                </span>
                <Button size="icon" variant="ghost" aria-label="หน้าถัดไป" disabled={curPage >= pageCount - 1} onClick={() => setPage(curPage + 1)}>
                  <ChevronForward className="h-4 w-4" />
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================== student side

/** Same self/child picker shape as Exams.tsx. */
function StudentPractice() {
  const { profile, myStudent } = useAuth();
  const isParent = profile?.roles.includes("parent") ?? false;
  const { data: children = [] } = useMyChildren(
    isParent ? (profile?.id ?? null) : null,
  );
  const options = [...(myStudent ? [myStudent] : []), ...children];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const current =
    options.find((s) => s.id === selectedId) ?? options[0] ?? null;
  const [active, setActive] = useState<{ set: PracticeHomeSet; cfg: PracticeScoreMine | null } | null>(null);
  // Taking a set is a history step (?play=1) so the student shell's back button and the browser's both return to the subject's list.
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const playing = params.has("play");
  useEffect(() => {
    if (!playing) setActive(null);
  }, [playing]);

  if (options.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <EmptyState
          title="ไม่มีข้อมูล"
          description="เมนูนี้สำหรับนักเรียนและผู้ปกครองเท่านั้น"
        />
      </div>
    );
  }

  if (current && active && playing) {
    return <PracticeFlow student={current} set={active.set} cfg={active.cfg} onExit={() => setParams((p) => { const n = new URLSearchParams(p); n.delete("play"); return n; }, { replace: true, state: location.state })} />;
  }

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-1 flex-col space-y-4">
      {options.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {options.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setSelectedId(s.id)}
              className={cn(
                "tappable rounded-full px-3 py-1.5 text-xs font-medium",
                current?.id === s.id
                  ? "bg-foreground/10 text-foreground"
                  : "text-muted-foreground hover:bg-muted",
              )}
            >
              {s.first_name} {s.last_name}
            </button>
          ))}
        </div>
      )}
      {current && <PracticeHome student={current} onOpen={(set, cfg) => { setActive({ set, cfg }); setParams((p) => { const n = new URLSearchParams(p); n.set("play", "1"); return n; }, { state: location.state }); }} />}
    </div>
  );
}

/** Cover strip heading an opened subject: the same cover as its card, with the code and how many topics have sets. */
function SubjectBanner({ subject, code, name, count, unit = "ชุด" }: { subject?: PracticeSubject; code?: string; name: string; count: number; unit?: string }) {
  const url = subject ? subjectCoverUrl(subject) : null;
  return (
    <div className="relative h-28 overflow-hidden rounded-lg bg-secondary ring-1 ring-border">
      {url && (
        <img
          src={url}
          alt=""
          className="absolute inset-0 h-full w-full object-cover"
          style={{ objectPosition: `${subject?.cover_focus_x ?? 50}% ${subject?.cover_focus_y ?? 50}%` }}
        />
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent" />
      <div className="absolute inset-x-0 bottom-0 flex items-end justify-between gap-2 p-3 text-white">
        <div className="min-w-0">
          {(code ?? subject?.code) && <p className="text-[11px] font-medium uppercase tracking-wide text-white/80">{code ?? subject?.code}</p>}
          <p className="truncate text-lg font-semibold leading-6">{name}</p>
        </div>
        <span className="shrink-0 rounded-md bg-white/20 px-2.5 py-1 text-xs font-medium tabular-nums backdrop-blur">{count} {unit}</span>
      </div>
    </div>
  );
}

// Match the gradebook: compare the unrounded percentage, round only for display.
const attemptPct = (a: PracticeAttempt) => a.max_score ? (a.score ?? 0) * 100 / a.max_score : 0;
const displayPct = (pct: number) => Number(pct.toFixed(2));

/** A student's own เก็บคะแนน tries on one set, newest first: each try's score and verdict, then the best one that counts. Per-question answers stay hidden (scored mode shows score + pass/fail only). */
function MyScores({ student, set, cfg }: { student: Student; set: PracticeHomeSet; cfg: PracticeScoreMine }) {
  const { data: attempts = [], isLoading } = useMyPracticeAttempts(set.id, student.id);
  const tries = attempts.filter((a) => a.config_id !== null && a.status === "submitted"); // linked subjects have a config each for the same set; the student's tries count for all
  const best = cfg.best_pct != null ? displayPct(cfg.best_pct) : null;
  const when = (iso: string) => new Date(iso).toLocaleString("th-TH", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  if (isLoading) return <Skeleton className="h-24 w-full" />;
  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 divide-x divide-border rounded-xl border border-border bg-card py-3 text-center">
        <div className="px-3">
          <dt className="text-xs text-muted-foreground">คะแนนที่ใช้ (ดีที่สุด)</dt>
          <dd className="font-heading text-lg font-semibold tabular-nums">{best != null ? `${best}%` : "—"}</dd>
        </div>
        <div className="px-3">
          <dt className="text-xs text-muted-foreground">เกณฑ์ผ่าน</dt>
          <dd className="font-heading text-lg font-semibold tabular-nums">{cfg.pass_pct}%</dd>
        </div>
      </dl>
      {tries.length === 0 ? (
        <p className="py-6 text-center text-sm text-muted-foreground">ยังไม่มีครั้งที่ส่งแล้ว</p>
      ) : (
        <ul className="space-y-2">
          {tries.map((a) => {
            const pct = attemptPct(a);
            const passed = pct >= cfg.pass_pct;
            return (
              <li key={a.id} className="flex items-center gap-3 rounded-xl bg-card p-3 shadow-card">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium tabular-nums">{a.score ?? 0}<span className="text-xs font-normal text-muted-foreground"> / {a.max_score ?? 0} ({displayPct(pct)}%)</span></p>
                  <p className="text-xs text-muted-foreground">{when(a.submitted_at ?? a.created_at)}</p>
                </div>
                <span className={cn("shrink-0 rounded-full px-2.5 py-1 text-xs font-medium", passed ? "bg-success/15 text-success" : "bg-warning/15 text-warning")}>{passed ? "ผ่าน" : "ยังไม่ผ่าน"}</span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

const GENERAL_LESSON = "general";

/** One lesson as a tappable card: tile, name, how many of its topics the student has tried, and a progress bar. */
function LessonCard({ name, total, done, icon, onOpen }: { name: string; total: number; done: number; icon: ReactNode; onOpen: () => void }) {
  const pct = total ? Math.round((done / total) * 100) : 0;
  return (
    <button type="button" onClick={onOpen} className="tappable block w-full text-left" aria-label={`เปิดบทเรียน ${name}`}>
      <Card className="flex items-center gap-3 rounded-lg p-4 shadow-float md:p-4">
        {icon}
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="text-[15px] font-semibold leading-tight">{name}</p>
          <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full rounded-full bg-success" style={{ width: `${pct}%` }} />
          </div>
          <p className="text-[11px] tabular-nums text-muted-foreground">ฝึกแล้ว {done}/{total} หัวข้อ</p>
        </div>
        <ChevronForward className="h-4 w-4 shrink-0 text-muted-foreground" />
      </Card>
    </button>
  );
}

/** A lesson's topics as a vertical path of nodes joined by a dashed line: new (grey), tried (accent), passed (green). Any order. */
function TopicMap({ lessonId, name, sets, nameOf, subLabel, state, onPick }: { lessonId: string; name: string; sets: PracticeHomeSet[]; nameOf: (s: PracticeHomeSet) => string; subLabel: (s: PracticeHomeSet) => string | null; state: (s: PracticeHomeSet) => "new" | "tried" | "passed"; onPick: (s: PracticeHomeSet) => void }) {
  const done = sets.filter((s) => state(s) !== "new").length;
  const { data: docs } = useDocStatus(lessonId); // only the documents the teacher shows to this student
  const docLinks = [
    ...(docs?.lesson ? [{ label: "เอกสารบทนี้", to: `/teaching-docs/${lessonId}` }] : []),
    ...sets.flatMap((s) => (s.topic_id && docs?.topics.has(s.topic_id) ? [{ label: nameOf(s), to: `/teaching-docs/${lessonId}?topic=${s.topic_id}` }] : [])),
  ];
  return (
    <div className="space-y-4">
      <div>
        <h2 className="text-lg font-semibold leading-6">{name}</h2>
        <p className="text-xs tabular-nums text-muted-foreground">ฝึกแล้ว {done}/{sets.length} หัวข้อ</p>
      </div>
      {docLinks.length > 0 && (
        <div className="flex flex-wrap gap-2" aria-label="เอกสารการสอน">
          {docLinks.map((d) => <Link key={d.to} to={d.to} className="tappable inline-flex items-center gap-1 rounded-full border border-input px-3 py-1 text-xs font-medium"><DocumentTextIcon className="h-3.5 w-3.5" />{d.label}</Link>)}
        </div>
      )}
      <ol className="flex flex-col">
        {sets.map((s, i) => {
          const st = state(s);
          const sub = subLabel(s);
          return (
            <li key={s.id} className="relative">
              {i < sets.length - 1 && <span aria-hidden className="absolute bottom-0 left-[21px] top-11 border-l-2 border-dashed border-border" />}
              <button type="button" onClick={() => onPick(s)} className="tappable relative flex w-full items-center gap-3 pb-5 text-left">
                <span className={cn("flex size-11 shrink-0 items-center justify-center rounded-full text-sm font-semibold tabular-nums", st === "passed" ? "bg-success text-white" : st === "tried" ? "bg-accent text-white" : "bg-muted text-muted-foreground")}>
                  {st === "passed" ? <CheckmarkCircleIcon className="h-6 w-6" /> : i + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[15px] font-medium leading-tight">{nameOf(s)}</span>
                  {sub && <span className="block text-[11px] tabular-nums text-muted-foreground">{sub}</span>}
                </span>
                <ChevronForward className="h-4 w-4 shrink-0 text-muted-foreground" />
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function PracticeHome({
  student,
  onOpen,
}: {
  student: Student;
  onOpen: (s: PracticeHomeSet, cfg: PracticeScoreMine | null) => void;
}) {
  // One request includes the room, its sets and visibility, progress and score configs.
  const { data: home, isLoading, isError, refetch } = usePracticeHome(student.id);
  const subjects = home?.subjects ?? [];
  const links = home?.links;
  const subjectIds = subjects.map((s) => s.id);
  // A parent also reads the sets of their other children's subjects (RLS lets them): keep the chosen child's, plus topic-only sets.
  const mine = new Set(subjectIds);
  const sets = (home?.sets ?? []).filter((s) => !s.subject_id || mine.has(s.subject_id));
  const topics = home?.topics ?? [];
  const scoreBySet = new Map((home?.score ?? []).map((c) => [c.set_id, c]));
  const qCounts = home?.qCounts ?? new Map<string, { setId: string; count: number }>();
  const hiddenLessons = home?.hiddenLessons;
  const hiddenTopics = home?.hiddenTopics;
  const tried = home?.tried;
  const topicById = new Map(topics.map((t) => [t.id, t]));
  const setName = (s: PracticeHomeSet) =>
    s.topic_id ? (topicById.get(s.topic_id)?.name ?? "—") : (s.title ?? "—");

  // The open subject lives in the URL so the shell's top back button (and the browser's) can step back to the cards.
  const [params, setParams] = useSearchParams();
  const openParam = params.get("subject");
  const closeSubject = () => setParams({});
  const lessonParam = params.get("lesson");
  const { profile: me } = useAuth();
  const gameShell = me?.roles.includes("student") ?? false; // student shell has its own top back button on phones
  const [query, setQuery] = useState("");
  const [scoreFor, setScoreFor] = useState<{ set: PracticeHomeSet; cfg: PracticeScoreMine; name: string } | null>(null);
  const [confirmTimed, setConfirmTimed] = useState<{ set: PracticeHomeSet; cfg: PracticeScoreMine } | null>(null);
  const reduce = useReducedMotion();
  const { data: areas = [] } = useLearningAreas();

  // A set belongs to a catalog subject directly, or — topic-only sets (0174) — to every subject its lesson is tagged with that this student studies.
  // A lesson tagged with subjects of several grades therefore lands only on the student's own subject cards.
  const setsBySubject = new Map<string, PracticeHomeSet[]>();
  const addSet = (id: string, s: PracticeHomeSet) => setsBySubject.set(id, [...(setsBySubject.get(id) ?? []), s]);
  for (const s of sets) {
    if (s.topic_id && hiddenTopics?.has(s.topic_id)) continue;
    if (hiddenLessons?.has(topicById.get(s.topic_id ?? "")?.lessonId || GENERAL_LESSON)) continue;
    if (s.subject_id) addSet(s.subject_id, s);
    else for (const id of topicById.get(s.topic_id ?? "")?.taggedSubjectIds ?? []) if (mine.has(id)) addSet(id, s);
  }
  // Subjects linked by รวมแผน collapse into one card: the lowest code stands for the group and shows every member's sets.
  const byCode = [...subjects].sort((a, b) => a.code.localeCompare(b.code, "th", { numeric: true }));
  const members = new Map<string, PracticeSubject[]>(); // representative id -> its subjects
  const repOf = new Map<string, string>();
  const repOfGroup = new Map<string, string>();
  for (const s of byCode) {
    const g = links?.get(s.id);
    const rep = (g && repOfGroup.get(g)) || s.id;
    if (g && !repOfGroup.has(g)) repOfGroup.set(g, s.id);
    repOf.set(s.id, rep);
    members.set(rep, [...(members.get(rep) ?? []), s]);
  }
  for (const [rep, list] of members) {
    const seen = new Set<string>();
    setsBySubject.set(rep, list.flatMap((m) => setsBySubject.get(m.id) ?? []).filter((x) => !seen.has(x.id) && !!seen.add(x.id)));
  }
  const groupName = new Map(subjects.map((s) => [s.id, s.name_th]));
  // The name rides in history state so the student shell's header can show it on phones.
  const openSubjectById = (id: string) => setParams({ subject: id }, { state: { title: groupName.get(id) } });
  const openLessonById = (id: string, name: string) => setParams({ subject: openParam ?? "", lesson: id }, { state: { title: name, subjectTitle: groupName.get(repOf.get(openParam ?? "") ?? openParam ?? "") } });
  const closeLesson = () => setParams({ subject: openParam ?? "" }, { state: { title: groupName.get(repOf.get(openParam ?? "") ?? openParam ?? "") } });
  const [pickSet, setPickSet] = useState<PracticeHomeSet | null>(null);
  const openSubjectId = openParam ? (repOf.get(openParam) ?? openParam) : null; // an old link to a merged-away subject opens its group
  const codesOf = (id: string) => (members.get(id) ?? []).map((m) => m.code).join(" · ");

  // Every subject the student studies gets a card, even with no sets yet.
  const subjectEntries = [...members.keys()].map((id) => ({ id, name_th: groupName.get(id) ?? "—" }));

  // Same cover cards as ผังการเรียน: one row per กลุ่มสาระ. Topic-only sets (no catalog subject) have no cover or area.
  const areaName = new Map(areas.map((a) => [a.id, a.name]));
  const catalogById = new Map(subjects.map((s) => [s.id, s]));
  const q = query.trim().toLowerCase();
  const cards: CardSubject[] = subjectEntries
    .map(({ id, name_th }): CardSubject => {
      const sub = catalogById.get(id);
      return {
        id,
        code: codesOf(id) || (sub?.code ?? ""),
        name: name_th,
        coverUrl: sub ? subjectCoverUrl(sub) : null,
        coverFocus: { x: sub?.cover_focus_x ?? 50, y: sub?.cover_focus_y ?? 50 },
        areaId: sub?.learning_area_id ?? null,
        empty: !setsBySubject.get(id)?.length,
      };
    })
    .filter((c) => !q || c.name.toLowerCase().includes(q) || c.code.toLowerCase().includes(q))
    .sort((a, b) => Number(!!a.empty) - Number(!!b.empty) || a.name.localeCompare(b.name, "th")); // วิชาที่มีชุดก่อน เหมือนผังการเรียน
  const groups = new Map<string, { label: string; items: CardSubject[] }>();
  for (const c of cards) {
    const key = c.areaId ?? `p:${c.code.trim().charAt(0)}`;
    const g = groups.get(key) ?? { label: (c.areaId && areaName.get(c.areaId)) || areaOf(c.code).label, items: [] };
    g.items.push(c);
    groups.set(key, g);
  }

  const colors = useSubjectColors([]);
  const roomLabel = useRoomLabel(student.id);
  const openSub = openSubjectId ? catalogById.get(openSubjectId) : undefined;
  const SubjectIcon = colors.icon(openSub?.learning_area_id);

  if (isLoading) {
    return (
      <div
        className="grid grid-cols-2 gap-3 sm:grid-cols-3"
        role="status"
        aria-label="กำลังโหลด"
      >
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div
            key={i}
            className="flex aspect-[3/4] flex-col justify-between rounded-xl border border-border p-3"
          >
            <Skeleton className="h-6 w-6 rounded" />
            <div className="space-y-1.5">
              <Skeleton className="h-3.5 w-4/5" />
              <Skeleton className="h-2.5 w-10" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (isError && !home) return (
    <div role="alert" className="space-y-3 text-center">
      <p>โหลดแบบฝึกหัดไม่สำเร็จ</p>
      <Button variant="outline" onClick={() => void refetch()}>ลองอีกครั้ง</Button>
    </div>
  );

  const orderOf = (s: PracticeHomeSet) => topicById.get(s.topic_id ?? "")?.order ?? [0, 0];
  const openSets = [...(setsBySubject.get(openSubjectId ?? "") ?? [])].sort((a, b) => orderOf(a)[0] - orderOf(b)[0] || orderOf(a)[1] - orderOf(b)[1]);
  // One card per ผังการเรียน lesson; sets with no lesson (old subject-level sets) gather under a last "แบบฝึกหัดทั่วไป".
  const lessons: { id: string; name: string; sets: PracticeHomeSet[] }[] = [];
  for (const s of openSets) {
    const t = topicById.get(s.topic_id ?? "");
    const id = t?.lessonId || GENERAL_LESSON;
    let l = lessons.find((x) => x.id === id);
    if (!l) lessons.push((l = { id, name: t?.lessonName || "แบบฝึกหัดทั่วไป", sets: [] }));
    l.sets.push(s);
  }
  lessons.sort((a, b) => Number(a.id === GENERAL_LESSON) - Number(b.id === GENERAL_LESSON)); // stable: the rest keep their ผังการเรียน order
  const openLesson = lessonParam ? lessons.find((l) => l.id === lessonParam) : undefined;
  const passedOf = (s: PracticeHomeSet) => { const c = scoreBySet.get(s.id); return !!c && c.best_pct != null && c.best_pct >= c.pass_pct; };
  const triedOf = (s: PracticeHomeSet) => (tried?.has(s.id) ?? false) || scoreBySet.get(s.id)?.best_pct != null;
  const openSubject = openSubjectId ? { id: openSubjectId, name_th: groupName.get(openSubjectId) ?? "—" } : null;

  return (
    <div className="flex flex-1 flex-col space-y-4">
      {openSubject ? (
        <div className="mx-auto w-full max-w-xl space-y-4">
          {/* Phones in the student shell get the name in the header and its back button; elsewhere this is the way back. */}
          <div className={cn(gameShell && "hidden lg:block")}>
            <button
              type="button"
              onClick={openLesson ? closeLesson : closeSubject}
              className="tappable flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
            >
              <ChevronBack className="h-3.5 w-3.5" /> {openLesson ? "บทเรียนทั้งหมด" : "วิชาทั้งหมด"}
            </button>
          </div>
          {openLesson ? (
            <TopicMap
              lessonId={openLesson.id}
              name={openLesson.name}
              sets={openLesson.sets}
              nameOf={setName}
              subLabel={(s) => {
                const n = qCounts.get(s.topic_id ?? "")?.count;
                return n == null ? null : (s.practice_draw_count ?? DEFAULT_DRAW) < n ? `สุ่ม ${s.practice_draw_count ?? DEFAULT_DRAW} จาก ${n} ข้อ` : `${n} ข้อ`;
              }}
              state={(s) => (passedOf(s) ? "passed" : triedOf(s) ? "tried" : "new")}
              onPick={setPickSet}
            />
          ) : (
            <>
              <SubjectBanner subject={catalogById.get(openSubject.id)} code={codesOf(openSubject.id)} name={openSubject.name_th} count={lessons.length} unit="บทเรียน" />
              {lessons.length === 0 ? (
                <EmptyState title="ยังไม่มีชุดฝึกหัด" description="ครูยังไม่ได้สร้างแบบฝึกหัดของวิชานี้" />
              ) : (
                <ul className="flex flex-col gap-3">
                  {lessons.map((l) => {
                    const done = l.sets.filter(triedOf).length;
                    return (
                      <li key={l.id}>
                        <LessonCard
                          name={l.name}
                          total={l.sets.length}
                          done={done}
                          icon={<GlyphTile icon={SubjectIcon} tone={colors.tile(openSub?.learning_area_id)} className="size-11" iconSize={26} />}
                          onOpen={() => openLessonById(l.id, l.name)}
                        />
                      </li>
                    );
                  })}
                </ul>
              )}
            </>
          )}
        </div>
      ) : subjectEntries.length === 0 ? (
        <EmptyState
          title="ยังไม่มีรายวิชา"
          description="ยังไม่มีรายวิชาในห้องเรียนของคุณสำหรับเทอมนี้"
        />
      ) : (
        <div className="space-y-7">
          <div className="flex items-center gap-3">
            <label className="relative min-w-0 flex-1">
              <span className="sr-only">ค้นหาวิชา</span>
              <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="ค้นหาวิชา"
                className="h-11 w-full rounded-lg border border-border bg-card pl-11 pr-4 text-[16px] text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
              />
            </label>
            <span className={cn(chip, "h-8 shrink-0")}>{cards.length} วิชา</span>
          </div>
          {cards.length === 0 ? (
            <p className="py-16 text-center text-[15px] text-muted-foreground">ไม่พบวิชาที่ค้นหา</p>
          ) : (
            [...groups.entries()].map(([key, g]) => (
              <AreaRow
                key={key}
                label={g.label}
                items={g.items}
                onOpen={openSubjectById}
                reduce={reduce}
                meta={(s) => (
                  <>
                    {s.empty ? <span className={chip}>ยังไม่มีชุด</span> : <span className={blueChip}>{setsBySubject.get(s.id)?.length ?? 0} ชุด</span>}
                    {(members.get(s.id)?.length ?? 0) > 1 && <span className={chip}>รวม {members.get(s.id)!.length} วิชา</span>}
                  </>
                )}
              />
            ))
          )}
        </div>
      )}
      <Sheet open={!!pickSet} onOpenChange={(o) => !o && setPickSet(null)} title={pickSet ? setName(pickSet) : ""} closable>
        {pickSet && (() => {
          const s = pickSet;
          const n = qCounts.get(s.topic_id ?? "")?.count;
          const sc = scoreBySet.get(s.id);
          const w = sc ? scoreWindow(sc, serverNow()) : null;
          const canScore = !!sc && w === "open" && (!!sc.open_attempt_id || sc.used_today < sc.attempts_per_day);
          const passed = passedOf(s);
          const note = sc && w && (!canScore || sc.open_attempt_id) ? windowNote(sc, w) : sc?.duration_minutes ? `เก็บคะแนนจับเวลา ${sc.duration_minutes} นาที นับตั้งแต่กดเริ่ม` : null;
          return (
            <div className="space-y-4 pb-2 text-xs">
              <div className="flex flex-wrap gap-1.5">
                {openSub?.code && <span className={cn("rounded-md px-2 py-0.5 text-[11px] font-medium", colors.shade(openSub.learning_area_id))}>{codesOf(openSub.id)}</span>}
                {roomLabel && <span className={cn("rounded-md px-2 py-0.5 text-[11px] font-semibold", levelTone(roomLabel))}>{roomLabel}</span>}
                {n != null && <span className="rounded-md bg-success/15 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-success">{(s.practice_draw_count ?? DEFAULT_DRAW) < n ? `สุ่ม ${s.practice_draw_count ?? DEFAULT_DRAW} จาก ${n} ข้อ` : `${n} ข้อ`}</span>}
              </div>
              {sc && sc.best_pct != null && (
                <button
                  type="button"
                  aria-label="ดูคะแนนของฉัน"
                  onClick={() => { setPickSet(null); setScoreFor({ set: s, cfg: sc, name: setName(s) }); }}
                  className={cn("tappable flex items-center gap-0.5 rounded-md px-2 py-0.5 text-[11px] font-semibold tabular-nums", passed ? "bg-success/15 text-success" : "bg-warning/15 text-warning")}
                >
                  ดีที่สุด {displayPct(sc.best_pct)}% {passed ? "ผ่าน" : "ยังไม่ผ่าน"}
                  <ChevronForward className="h-3 w-3" />
                </button>
              )}
              {note && <p className="font-medium tabular-nums text-muted-foreground">{note}</p>}
              {/* practice is always there, scoring only when the teacher set it up for this room */}
              <div className="flex gap-2">
                <Button type="button" variant="outline" className="h-10 flex-1" onClick={() => { setPickSet(null); onOpen(s, null); }}>
                  ฝึก
                </Button>
                {sc && (
                  <Button
                    type="button"
                    className="h-10 flex-1 flex-col gap-0 leading-tight"
                    disabled={!canScore}
                    onClick={() => { setPickSet(null); if (sc.duration_minutes && !sc.open_attempt_id) setConfirmTimed({ set: s, cfg: sc }); else onOpen(s, sc); }}
                  >
                    {sc.open_attempt_id && canScore ? "ทำต่อ" : "เก็บคะแนน"}
                    {w === "open" && (
                      <span className="text-[10px] font-normal tabular-nums opacity-80">
                        วันนี้ทำได้อีก {Math.max(0, sc.attempts_per_day - sc.used_today)}/{sc.attempts_per_day} ครั้ง
                      </span>
                    )}
                  </Button>
                )}
              </div>
            </div>
          );
        })()}
      </Sheet>
      <Sheet open={!!scoreFor} onOpenChange={(o) => !o && setScoreFor(null)} title={scoreFor?.name ?? "คะแนนของฉัน"} closable>
        {scoreFor && <MyScores student={student} set={scoreFor.set} cfg={scoreFor.cfg} />}
      </Sheet>
      <Modal
        open={!!confirmTimed}
        onOpenChange={(o) => !o && setConfirmTimed(null)}
        title={`เริ่มจับเวลา ${confirmTimed?.cfg.duration_minutes ?? ""} นาที?`}
        description="เริ่มแล้วออกไปพักไม่ได้ นาฬิกาเดินต่อแม้ปิดหน้านี้ หมดเวลาระบบจะส่งคำตอบที่ตอบไว้ให้ และนับเป็น 1 ครั้งของวันนี้"
        centered
        footer={
          <div className="flex gap-2">
            <Button variant="outline" className="flex-1" onClick={() => setConfirmTimed(null)}>ยกเลิก</Button>
            <Button className="flex-1" onClick={() => { const t = confirmTimed; setConfirmTimed(null); if (t) onOpen(t.set, t.cfg); }}>เริ่มทำ</Button>
          </div>
        }
      >
        {null}
      </Modal>
    </div>
  );
}

const windowNote = (c: PracticeScoreMine, w: ReturnType<typeof scoreWindow>) => {
  const at = (iso: string) => new Date(iso).toLocaleString("th-TH", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  if (w === "upcoming") return `เปิดรับ ${at(c.opens_at!)}`;
  if (w === "closed") return `ปิดรับแล้ว (${at(c.closes_at!)})`;
  if (c.open_attempt_id) return "มีรอบที่ทำค้างอยู่ ทำต่อได้";
  if (c.used_today >= c.attempts_per_day) return `ครบ ${c.attempts_per_day} ครั้งแล้ววันนี้ ลองใหม่พรุ่งนี้`;
  return c.closes_at ? `ปิดรับ ${at(c.closes_at)}` : `เหลือ ${c.attempts_per_day - c.used_today} ครั้งวันนี้`;
};

function PracticeFlow({
  student,
  set,
  cfg,
  onExit,
}: {
  student: Student;
  set: PracticeHomeSet;
  cfg: PracticeScoreMine | null;
  onExit: () => void;
}) {
  const { data: setQuestions = [], isLoading: loadingQuestions, isError: questionsFailed } = usePracticeSetQuestions(cfg ? null : set.id);
  const { data: pastAttempts = [] } = useMyPracticeAttempts(cfg ? null : set.id, student.id);
  const startPractice = useStartPracticeAttempt();
  const startScored = useStartScoredAttempt();
  const [attempt, setAttempt] = useState<PracticeAttempt | null>(null);
  const [round, setRound] = useState(0);
  const [startError, setStartError] = useState<string | null>(null);
  const toast = useToast();
  const scored = !!cfg;

  // The effect can fire twice for one round (StrictMode remount, a late questions refetch): two starts would create two open attempts with
  // different random orders, and the next visit could resume the other one. One start per round.
  const startedRound = useRef<number | null>(null);
  useEffect(() => {
    if (attempt || (!cfg && setQuestions.length === 0) || startedRound.current === round) return;
    startedRound.current = round;
    // Promises, not mutate() callbacks: StrictMode's remount unsubscribes the mutation observer, which silently drops per-call callbacks
    // and left the page blank when the start was guarded to run once.
    if (cfg) {
      startScored.mutateAsync(cfg.id).then(setAttempt, (e: Error) => {
        toast(e.message, "error");
        onExit();
      });
      return;
    }
    startPractice
      .mutateAsync({ setId: set.id, studentId: student.id, questionIds: setQuestions.map((q) => q.question_id), drawCount: set.practice_draw_count ?? DEFAULT_DRAW })
      .then(setAttempt, (e: Error) => {
        setStartError(e.message || "เริ่มฝึกไม่สำเร็จ");
        toast("เริ่มฝึกไม่สำเร็จ", "error");
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setQuestions.length, round]);

  if (!attempt && !cfg && (startError || (!loadingQuestions && setQuestions.length === 0))) {
    return (
      <div className="mx-auto max-w-xl space-y-3">
        <EmptyState title={questionsFailed ? "โหลดโจทย์ไม่สำเร็จ" : startError ? "เริ่มฝึกไม่สำเร็จ" : "ชุดนี้ยังไม่มีโจทย์"} description={questionsFailed ? "กรุณาลองอีกครั้ง" : startError ?? "ครูยังไม่ได้เพิ่มโจทย์ในหัวข้อนี้"} />
        <Button variant="outline" className="w-full" onClick={onExit}>กลับไปหน้ารายการ</Button>
      </div>
    );
  }

  if (!attempt) return <Skeleton className="h-24 w-full" />;

  if (attempt.status === "submitted") {
    return cfg ? (
      <ScoredSummary attempt={attempt} cfg={cfg} onExit={onExit} />
    ) : (
      <AttemptSummary
        attempt={attempt}
        triesSoFar={1 + pastAttempts.filter((a) => a.id !== attempt.id && !a.config_id && a.status === "submitted").length}
        onRetry={() => {
          setAttempt(null);
          setRound((r) => r + 1);
        }}
        onExit={onExit}
      />
    );
  }

  return <PracticeRunner attempt={attempt} scored={scored} header={<PracticeHeader set={set} studentId={student.id} scored={scored} />} onSubmitted={setAttempt} onExit={onExit} />;
}

/** Score ring shared by both result screens: fills from 12 o'clock to the score (animates on mount unless motion is reduced); an optional tick marks the pass line. */
function ScoreRing({ pct, score, max, tone, passPct }: { pct: number; score: number; max: number | null; tone: "success" | "warning" | "accent"; passPct?: number }) {
  const reduceMotion = useReducedMotion();
  const R = 52;
  const C = 2 * Math.PI * R;
  const [filled, setFilled] = useState(!!reduceMotion);
  useEffect(() => {
    const t = requestAnimationFrame(() => setFilled(true));
    return () => cancelAnimationFrame(t);
  }, []);
  return (
    <div className="relative aspect-square w-[min(72vw,19rem)]">
      <svg viewBox="0 0 120 120" className="h-full w-full -rotate-90" aria-hidden>
        <circle cx="60" cy="60" r={R} fill="none" strokeWidth="9" className="stroke-muted" />
        <circle
          cx="60"
          cy="60"
          r={R}
          fill="none"
          strokeWidth="9"
          strokeLinecap="round"
          className={cn("transition-[stroke-dashoffset] duration-700 ease-out motion-reduce:transition-none", tone === "success" ? "stroke-success" : tone === "warning" ? "stroke-warning" : "stroke-accent")}
          strokeDasharray={C}
          strokeDashoffset={filled ? C * (1 - Math.min(pct, 100) / 100) : C}
        />
        {passPct != null && <line x1="102" y1="60" x2="118" y2="60" strokeWidth="2.5" className="stroke-foreground" transform={`rotate(${(passPct / 100) * 360} 60 60)`} />}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <p className="font-heading text-6xl font-bold tabular-nums leading-tight">{displayPct(pct)}<span className="text-2xl font-semibold text-muted-foreground">%</span></p>
        <p className="text-base tabular-nums text-muted-foreground">{score} / {max ?? "—"} คะแนน</p>
      </div>
    </div>
  );
}

/** After a scored attempt: the share and pass mark only — no per-question verdict. */
function ScoredSummary({ attempt, cfg, onExit }: { attempt: PracticeAttempt; cfg: PracticeScoreMine; onExit: () => void }) {
  const { data: mine, isFetching } = useMyPracticeScoreConfigs();
  const now = mine?.find((c) => c.id === cfg.id);
  const pct = attemptPct(attempt);
  const passPct = now?.pass_pct ?? cfg.pass_pct;
  const passed = pct >= passPct;
  const best = displayPct(Math.max(pct, now?.best_pct ?? cfg.best_pct ?? 0));
  const left = !isFetching && now ? Math.max(0, now.attempts_per_day - now.used_today) : "—";

  const tone = passed ? "text-success" : "text-warning";

  return (
    <div className="mx-auto flex min-h-0 w-full max-w-md flex-1 flex-col px-1 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-center">
      {/* Phone: the score owns the screen (ring + verdict centred in the free space), the numbers and the exit button sit at the bottom. */}
      <div className="flex flex-1 flex-col items-center justify-center gap-6 py-6">
        <ScoreRing pct={pct} score={attempt.score ?? 0} max={attempt.max_score} tone={passed ? "success" : "warning"} passPct={passPct} />
        <div className="space-y-1">
          <p className={cn("font-heading text-2xl font-semibold", tone)}>{passed ? "ผ่านเกณฑ์" : "ยังไม่ผ่านเกณฑ์"}</p>
          <p className="text-sm text-muted-foreground">
            {passed ? `ผ่านเกณฑ์ ${passPct}% แล้ว` : `ต้องได้อย่างน้อย ${passPct}% (เส้นขีดบนวงกลม)`}
          </p>
        </div>
      </div>

      <dl className="mb-3 grid w-full grid-cols-2 divide-x divide-border rounded-xl border border-border bg-card py-3 text-center">
        <div className="px-3">
          <dt className="text-xs text-muted-foreground">คะแนนที่ใช้ (ดีที่สุด)</dt>
          <dd className="font-heading text-lg font-semibold tabular-nums">{best}%</dd>
        </div>
        <div className="px-3">
          <dt className="text-xs text-muted-foreground">ทำได้อีกวันนี้</dt>
          <dd className="font-heading text-lg font-semibold tabular-nums">{left} <span className="text-sm font-medium text-muted-foreground">/ {now?.attempts_per_day ?? cfg.attempts_per_day} ครั้ง</span></dd>
        </div>
      </dl>

      <Button className="h-12 w-full text-base" onClick={onExit}>กลับไปหน้ารายการ</Button>
    </div>
  );
}

/** Same top block as the online exam (ExamHeader): subject tile + name, then mode / subject code / room chips. */
function PracticeHeader({ set, studentId, scored }: { set: PracticeHomeSet; studentId: string; scored: boolean }) {
  // Topic-only sets have no subject of their own: the card the student opened it from is in the URL (?subject=).
  const [params] = useSearchParams();
  const subjectId = set.subject_id ?? params.get("subject");
  const { data: subjects = [] } = useSubjectsByIds(subjectId ? [subjectId] : []);
  const { data: topics = [] } = usePracticeTopicsByIds(set.topic_id ? [set.topic_id] : []);
  const colors = useSubjectColors([]);
  const roomLabel = useRoomLabel(studentId);
  const subject = subjects[0];
  const Icon = colors.icon(subject?.learning_area_id);
  return (
    <div className="flex items-center gap-3 px-1">
      <GlyphTile icon={Icon} tone={colors.tile(subject?.learning_area_id)} className="size-12" iconSize={28} />
      <div className="min-w-0 space-y-1.5">
        <p className="text-base font-semibold">{topics[0]?.name ?? set.title ?? subject?.name_th ?? "ฝึก"}</p>
        <div className="flex flex-wrap gap-1.5">
          <span className={cn("rounded-md px-2 py-0.5 text-[11px] font-medium", scored ? "bg-accent/10 text-accent" : "bg-muted text-muted-foreground")}>{scored ? "เก็บคะแนน" : "ฝึก"}</span>
          {subject && <span className={cn("rounded-md px-2 py-0.5 text-[11px] font-medium", colors.shade(subject.learning_area_id))}>{subject.code}</span>}
          {roomLabel && <span className={cn("rounded-md px-2 py-0.5 text-[11px] font-semibold", levelTone(roomLabel))}>{roomLabel}</span>}
        </div>
      </div>
    </div>
  );
}

function PracticeRunner({
  attempt,
  scored = false,
  header,
  onSubmitted,
  onExit,
}: {
  attempt: PracticeAttempt;
  /** Shown above the HUD, like the online exam. */
  header?: React.ReactNode;
  /** Scored mode shows no per-question verdict. */
  scored?: boolean;
  onSubmitted: (a: PracticeAttempt) => void;
  onExit: () => void;
}) {
  const questionsQuery = useExamQuestionsByIds(attempt.question_order);
  const answersQuery = usePracticeAttemptAnswers(attempt.id);
  const questions = questionsQuery.data ?? [];
  const answers = answersQuery.data;
  const saveAnswer = useSavePracticeAnswer();
  const submit = useSubmitPracticeAttempt();
  const toast = useToast();
  // Timed scored try: the server froze the deadline on the attempt; the clock keeps running while the page is closed (see practice_score_start).
  const deadline = scored && attempt.expires_at ? Date.parse(attempt.expires_at) : null;
  const [now, setNow] = useState(serverNow);
  useEffect(() => {
    if (deadline === null) return;
    const t = window.setInterval(() => setNow(serverNow()), 1000);
    return () => window.clearInterval(t);
  }, [deadline]);
  const remainingSec = deadline === null ? null : Math.max(0, Math.ceil((deadline - now) / 1000));
  const totalSec = deadline === null ? null : Math.round((deadline - Date.parse(attempt.started_at)) / 1000);
  const timeUp = remainingSec === 0;
  type Draft = Parameters<typeof saveAnswer.mutateAsync>[0];
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const dirty = useRef(new Map<string, Draft>());
  const saving = useRef(new Map<string, Promise<void>>());
  const sending = useRef(false);
  const [submitting, setSubmitting] = useState(false);

  // One save at a time per question. While it runs, keep just the newest edit.
  async function saveLatest(id: string) {
    while (dirty.current.has(id)) {
      const draft = dirty.current.get(id)!;
      try {
        await saveAnswer.mutateAsync(draft);
        if (dirty.current.get(id) === draft) dirty.current.delete(id);
      } catch {
        if (dirty.current.get(id) === draft) {
          toast("บันทึกคำตอบไม่สำเร็จ กรุณาลองอีกครั้ง", "error");
          break;
        }
      }
    }
    saving.current.delete(id);
  }

  function edit(id: string, choice: string | null, text: string | null) {
    if (sending.current || timeUp) return;
    const draft = { attempt_id: attempt.id, question_id: id, choice_id: choice, short_answer: text };
    setDrafts((prev) => ({ ...prev, [id]: draft }));
    dirty.current.set(id, draft);
    if (!saving.current.has(id)) saving.current.set(id, saveLatest(id));
  }

  const ordered = attempt.question_order
    .map((id) => questions.find((q) => q.id === id))
    .filter((q): q is NonNullable<typeof q> => !!q);

  // out of time: hand in what is saved (once)
  useEffect(() => {
    if (timeUp) void finish();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timeUp]);

  if (questionsQuery.isLoading || answersQuery.isLoading) return <Skeleton className="h-24 w-full" />;
  if (!answers || !ordered.length || ordered.length !== attempt.question_order.length) return (
    <div role="alert" className="space-y-3 text-center">
      <p>โหลดโจทย์หรือคำตอบไม่ครบ</p>
      <Button onClick={() => { void questionsQuery.refetch(); void answersQuery.refetch(); }}>ลองอีกครั้ง</Button>
      <Button variant="outline" onClick={onExit}>กลับไปหน้ารายการ</Button>
    </div>
  );

  // Same exam page as สอบออนไลน์ (ExamPaper); in practice mode each answer also carries its instant verdict.
  const paperQuestions: PaperQuestion[] = ordered.map((q) => {
    const ans = answers.get(q.id);
    const draft = drafts[q.id];
    const changed = draft && (draft.choice_id !== ans?.choice_id || draft.short_answer !== ans?.short_answer);
    const isShort = q.question_type === "short_answer";
    const key = isShort ? q.correct_answer : q.choices.find((c) => c.is_correct)?.label_json;
    return {
      id: q.id,
      prompt: <QuestionPromptView value={q.prompt_json} />,
      choices: isShort ? undefined : q.choices.map((c) => ({ id: c.id, label: <QuestionPromptView value={c.label_json} /> })),
      live:
        scored || changed || !ans || ans.is_correct == null
          ? undefined
          : {
              right: ans.is_correct,
              title: ans.is_correct ? "ถูกต้อง" : "ยังไม่ถูก ลองอีกครั้งได้",
              note: ans.is_correct || !key ? undefined : <>เฉลย: {isShort ? String(key) : <QuestionPromptView value={key as never} />}</>,
            },
    };
  });
  const paperAnswers = Object.fromEntries(
    ordered.map((q) => {
      const a = drafts[q.id] ?? answers.get(q.id);
      return [q.id, { choiceId: a?.choice_id ?? null, text: a?.short_answer ?? "" }];
    }),
  );

  async function finish(leave = false) {
    if (sending.current) return;
    sending.current = true;
    setSubmitting(true);
    try {
      // Retry failed saves before closing. At the deadline only server-accepted answers count.
      if (!timeUp) {
        for (const id of dirty.current.keys()) if (!saving.current.has(id)) saving.current.set(id, saveLatest(id));
      }
      await Promise.all(saving.current.values());
      const unsaved = dirty.current.size > 0 && (deadline === null || serverNow() < deadline);
      if (unsaved && (!scored || leave)) return;
      if (leave) onExit();
      else onSubmitted(await submit.mutateAsync({ attemptId: attempt.id, checkOnly: unsaved }));
    } catch {
      toast("ส่งไม่สำเร็จ กรุณาลองอีกครั้ง", "error");
    } finally {
      sending.current = false;
      setSubmitting(false);
    }
  }

  return (
    <ExamPaper
      header={header}
      hideNumber
      questions={paperQuestions}
      answers={paperAnswers}
      onChoice={(qid, cid) => edit(qid, cid, null)}
      onText={(qid, text) => edit(qid, null, text)}
      onSubmit={() => void finish()}
      submitting={submitting}
      onLeave={scored ? () => void finish(true) : onExit}
      leaveLabel={scored ? "ออกไปก่อน (ทำต่อได้ ชุดข้อเดิม)" : "ออก (กลับมาจะสุ่มโจทย์และเริ่มใหม่)"}
      hideLeave={deadline !== null}
      remainingSec={remainingSec}
      totalSec={totalSec}
    />
  );
}

function AttemptSummary({
  attempt,
  triesSoFar,
  onRetry,
  onExit,
}: {
  attempt: PracticeAttempt;
  triesSoFar: number;
  onRetry: () => void;
  onExit: () => void;
}) {
  const pct = attemptPct(attempt);
  return (
    <div className="mx-auto flex min-h-0 w-full max-w-md flex-1 flex-col px-1 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-center">
      <div className="flex flex-1 flex-col items-center justify-center gap-6 py-6">
        <ScoreRing pct={pct} score={attempt.score ?? 0} max={attempt.max_score} tone="accent" />
        <div className="space-y-1">
          <p className="font-heading text-2xl font-semibold">ฝึกเสร็จแล้ว</p>
          <p className="text-sm text-muted-foreground">ฝึกครั้งที่ {triesSoFar} · ฝึกซ้ำได้ไม่จำกัด</p>
        </div>
      </div>
      <div className="flex gap-2">
        <Button variant="outline" className="h-12 flex-1 text-base" onClick={onExit}>
          กลับไปหน้ารายการ
        </Button>
        <Button className="h-12 flex-[1.4] text-base" onClick={onRetry}>
          ฝึกอีกครั้ง
        </Button>
      </div>
    </div>
  );
}
