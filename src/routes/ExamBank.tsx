import { NodeApi, type Value } from "platejs";
import { useMemo, useRef, useState } from "react";
import { useAuth } from "@/auth/AuthProvider";
import { AiQuestionDrawer } from "@/components/AiQuestionDrawer";
import { QuestionEditor } from "@/components/editor/QuestionEditor";
import { QuestionPromptView } from "@/components/editor/QuestionPromptView";
import { ChevronForward, DocumentTextIcon, HighlightIcon, PencilIcon, Plus, Search, X } from "@/components/icons";
import { Modal } from "@/components/Modal";
import { Sheet } from "@/components/Sheet";
import { useToast } from "@/components/Toast";
import { Button, Card, EmptyState, Field, Input, Pagination, Select, Skeleton } from "@/components/ui";
import { usePagination } from "@/hooks/usePagination";
import { useLearningAreas, useSubjects } from "@/hooks/useCurriculum";
import { useGradeLevels } from "@/hooks/useCurriculumStructure";
import {
  useCreateExamQuestion,
  useDeleteExamQuestion,
  useExamQuestions,
  useGradeLevelsByIds,
  useSubjectsByIds,
  useUpdateExamQuestion,
  type ChoiceDraft,
  type ExamQuestionWithChoices,
  type GeneratedQuestion,
} from "@/hooks/useExamBank";
import { useDepartments } from "@/hooks/useProfiles";
import { useMyTeachingAssignments } from "@/hooks/useTeachingPlan";
import type { ExamQuestionDifficulty, ExamQuestionType } from "@/lib/database.types";
import { DIFFICULTY_BADGE_CLASS, DIFFICULTY_LABEL } from "@/lib/examDifficulty";
import { gradeBadgeClass, gradeShortLabel } from "@/lib/gradeLevels";
import { canManage, isOrgWide } from "@/lib/roles";
import { cn } from "@/lib/utils";

/** Plaintext fallback for the table-preview/session-picker read sites — [สูตร]/[รูปภาพ] placeholders for nodes NodeApi.string can't stringify (equation/image have no .text). */
function promptToPlainText(value: Value): string {
  return value
    .map((node) =>
      NodeApi.string(node) ||
      (node.type === "equation" || node.type === "inline_equation" ? "[สูตร]" : node.type === "img" ? "[รูปภาพ]" : ""),
    )
    .filter(Boolean)
    .join(" ")
    .trim();
}

/** A fresh empty Plate doc per call — a shared constant would collide when several editors (prompt + choices, or two forms) mount at once. Reusing one object's node identity across multiple simultaneous Plate editors corrupts Slate's internal node-path tracking ("Unable to find the path for Slate node"). */
function emptyLabelJson(): Value {
  return [{ type: "p", children: [{ text: "" }] }];
}

/**
 * role="teacher" sees the bank for subjects they teach; a manager
 * (canManage — super_admin/director/staff/dept_head) sees every subject in
 * their department (any department, org-wide), mirroring can_write_exam_subject's
 * can_manage()+department grant in migration 0047 rather than the teacher's
 * narrower teaching_assignments view.
 */
export function ExamBank() {
  const { profile: me } = useAuth();
  const isManager = me ? canManage(me.roles) : false;
  const orgWide = me ? isOrgWide(me.roles) : false;

  const { data: assignments = [] } = useMyTeachingAssignments(!isManager ? me?.id ?? null : null);
  const teacherSubjectIds = [...new Set(assignments.map((a) => a.subject_id))];
  const { data: teacherSubjects = [] } = useSubjectsByIds(teacherSubjectIds);

  const { data: departments = [] } = useDepartments();
  const [pickedDept, setPickedDept] = useState("");
  const managerDepartmentId = orgWide ? pickedDept : me?.department_id ?? "";
  const { data: managerSubjects = [] } = useSubjects(
    {
      search: "",
      departmentId: isManager ? managerDepartmentId : "",
      learningAreaId: "",
      gradeLevelId: "",
      term: "",
      subjectType: "",
      includeInactive: false,
    },
    { enabled: isManager && !!managerDepartmentId },
  );

  const subjects = isManager ? managerSubjects : teacherSubjects;
  const gradeLevelIds = [...new Set(subjects.map((s) => s.suggested_grade_level_id).filter((id): id is string => !!id))];
  const { data: teacherGradeLevels = [] } = useGradeLevelsByIds(!isManager ? gradeLevelIds : []);
  const { data: managerGradeLevels = [] } = useGradeLevels(isManager ? managerDepartmentId || null : null);
  const gradeLevelById = useMemo(
    () =>
      new Map((isManager ? managerGradeLevels : teacherGradeLevels).map((g) => [g.id, g])),
    [isManager, managerGradeLevels, teacherGradeLevels],
  );

  const [subjectId, setSubjectId] = useState("");
  const [editing, setEditing] = useState<ExamQuestionWithChoices | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [gradeFilter, setGradeFilter] = useState("");
  const [areaFilter, setAreaFilter] = useState("");
  const { data: learningAreas = [] } = useLearningAreas();
  const areaOptions = useMemo(
    () => learningAreas.filter((a) => subjects.some((s) => s.learning_area_id === a.id)),
    [learningAreas, subjects],
  );
  const gradeOptions = useMemo(
    () =>
      [...gradeLevelById.values()]
        .filter((g) => subjects.some((s) => s.suggested_grade_level_id === g.id))
        .sort((a, b) => a.sort_order - b.sort_order),
    [gradeLevelById, subjects],
  );
  const hasUngraded = subjects.some((s) => !s.suggested_grade_level_id);
  const q = query.trim().toLowerCase();
  const filteredSubjects = subjects.filter(
    (s) =>
      (!q || s.code.toLowerCase().includes(q) || s.name_th.toLowerCase().includes(q)) &&
      (!gradeFilter || (gradeFilter === "none" ? !s.suggested_grade_level_id : s.suggested_grade_level_id === gradeFilter)) &&
      (!areaFilter || s.learning_area_id === areaFilter),
  );
  const { page, setPage, pageCount, pageRows } = usePagination(filteredSubjects, [isManager, managerDepartmentId, q, gradeFilter, areaFilter]);

  const { data: questions = [], isLoading } = useExamQuestions(subjectId || null);
  const deleteQuestion = useDeleteExamQuestion();
  const toast = useToast();
  // Lifted out of QuestionForm so the header's AI drawer can fill the same
  // always-visible "new question" form it's sitting next to.
  const newQuestionForm = useQuestionForm({ subjectId, teacherId: me?.id ?? "", question: null, onSaved: () => {} });

  if (!me || (!me.roles.includes("teacher") && !isManager)) {
    return <Card className="text-sm text-muted-foreground">ไม่มีสิทธิ์เข้าถึงเมนูนี้</Card>;
  }

  return (
    <div className="page-fill">
      {isManager && orgWide && !subjectId && (
        <div className="shrink-0">
          <Select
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
        </div>
      )}

      {subjectId && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" onClick={() => setSubjectId("")}>
            <ChevronForward className="h-3 w-3 rotate-180" /> {subjects.find((s) => s.id === subjectId)?.name_th ?? "เปลี่ยนวิชา"}
          </Button>
          <div className="ml-auto flex items-center gap-1">
            {!previewing && (
              <Button size="icon" variant="ghost" aria-label="สร้างข้อสอบด้วย AI" onClick={() => setAiOpen(true)}>
                <HighlightIcon className="h-3.5 w-3.5" />
              </Button>
            )}
            <Button
              size="icon"
              variant={previewing ? "accent" : "ghost"}
              aria-label={previewing ? "กลับไปพิมพ์ข้อสอบ" : "ดูข้อสอบทั้งหมด"}
              aria-pressed={previewing}
              disabled={questions.length === 0}
              onClick={() => setPreviewing((v) => !v)}
            >
              <DocumentTextIcon className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>
      )}

      {subjectId && !previewing && (
        <div className="shrink-0 rounded-lg border border-border bg-card p-3">
          <QuestionForm form={newQuestionForm} />
        </div>
      )}

      <AiQuestionDrawer open={aiOpen} onOpenChange={setAiOpen} onGenerated={newQuestionForm.applyGenerated} />


      {isManager && orgWide && !managerDepartmentId ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState title="เลือกแผนก" description="เลือกแผนกเพื่อดูวิชาทั้งหมด" />
        </div>
      ) : subjects.length === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            title="ไม่มีวิชา"
            description={isManager ? "ยังไม่มีวิชาในแผนกนี้" : "ยังไม่มีวิชาที่คุณสอน"}
          />
        </div>
      ) : subjectId && !previewing ? null : !subjectId ? (
        <>
        <div className="flex shrink-0 items-center gap-2 pb-2">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
            <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="ค้นหารหัสวิชา หรือชื่อวิชา" aria-label="ค้นหาวิชา" className="ui-control-compact h-8 pl-8 text-[13px]" />
          </div>
          <Select className="ui-control-compact h-8 w-40 shrink-0 px-2.5 pr-7 text-[13px] sm:pr-8" aria-label="กรองตามระดับชั้น" value={gradeFilter} onChange={(e) => setGradeFilter(e.target.value)}>
            <option value="">ทุกระดับชั้น</option>
            {gradeOptions.map((g) => (
              <option key={g.id} value={g.id}>{gradeShortLabel(g.code)}</option>
            ))}
            {hasUngraded && <option value="none">ไม่ระบุระดับชั้น</option>}
          </Select>
          <Select className="ui-control-compact h-8 w-40 shrink-0 px-2.5 pr-7 text-[13px] sm:pr-8" aria-label="กรองตามกลุ่มสาระ" value={areaFilter} onChange={(e) => setAreaFilter(e.target.value)}>
            <option value="">ทุกกลุ่มสาระ</option>
            {areaOptions.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </Select>
        </div>
        <div className="table-panel flex-1 rounded-none border-t border-border shadow-none">
          <div className="table-panel-scroll scrollbar-hidden">
            <table className="w-full min-w-[24rem] text-[13px]">
              <thead className="sticky top-0 z-10 text-left text-xs">
                <tr>
                  <th className="px-4 py-3">รหัสวิชา</th>
                  <th className="px-4 py-3">วิชา</th>
                  <th className="px-4 py-3">ระดับชั้น</th>
                </tr>
              </thead>
              <tbody>
                {pageRows.length === 0 && (
                  <tr>
                    <td colSpan={3} className="px-4 py-6 text-center text-muted-foreground">ไม่พบวิชาที่ตรงกับตัวกรอง</td>
                  </tr>
                )}
                {pageRows.map((s) => {
                  const grade = s.suggested_grade_level_id ? gradeLevelById.get(s.suggested_grade_level_id) : null;
                  return (
                    <tr
                      key={s.id}
                      onClick={() => setSubjectId(s.id)}
                      className="h-14 cursor-pointer border-t border-border first:border-t-0 even:bg-muted/50"
                    >
                      <td className="px-4 py-0 [overflow-wrap:anywhere]">{s.code}</td>
                      <td className="max-w-xs truncate px-4 py-0" title={s.name_th}>{s.name_th || "—"}</td>
                      <td className="px-4 py-0">
                        {grade && (
                          <span className={cn("whitespace-nowrap rounded-full px-1.5 py-0.5 text-[10px] font-medium", gradeBadgeClass(grade.code))}>
                            {gradeShortLabel(grade.code)}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
        <Pagination page={page} pageCount={pageCount} onChange={setPage} />
        </>
      ) : isLoading ? (
        <div role="status" aria-label="กำลังโหลด" className="table-panel flex-1">
          <div className="table-panel-scroll space-y-4 p-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="space-y-2 border-b border-border pb-4 last:border-0">
                <div className="flex items-start justify-between gap-1.5">
                  <div className="flex flex-1 items-center gap-1.5">
                    <Skeleton className="h-3 w-full max-w-md" />
                    <Skeleton className="h-4 w-12 shrink-0 rounded-full" />
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Skeleton className="h-6 w-6 rounded-md" />
                    <Skeleton className="h-6 w-6 rounded-md" />
                  </div>
                </div>
                <div className="space-y-1 pl-4">
                  <Skeleton className="h-3 w-40" />
                  <Skeleton className="h-3 w-32" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : questions.length === 0 ? null : !previewing ? null : (
        <div className="table-panel flex-1">
          <div className="table-panel-scroll space-y-4 p-3">
            {questions.map((q, i) => (
              <div key={q.id} className="space-y-2 border-b border-border pb-4 last:border-0">
                <div className="flex items-start justify-between gap-1.5">
                  <div className="flex flex-1 items-start gap-1.5 text-sm font-medium">
                    <span>{i + 1}.</span>
                    <QuestionPromptView value={q.prompt_json} />
                    <span
                      className={cn(
                        "shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-normal",
                        DIFFICULTY_BADGE_CLASS[q.difficulty],
                      )}
                    >
                      {DIFFICULTY_LABEL[q.difficulty]}
                    </span>
                    {q.topic && (
                      <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
                        {q.topic}
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button size="icon" variant="ghost" aria-label="แก้ไข" onClick={() => setEditing(q)}>
                      <PencilIcon className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label="ลบ"
                      onClick={() => {
                        if (!confirm("ลบข้อสอบนี้?")) return;
                        deleteQuestion.mutate(q.id, {
                          onError: (err) =>
                            toast(
                              (err as { code?: string }).code === "23503"
                                ? "ลบไม่ได้ ข้อสอบนี้ถูกใช้ในห้องสอบแล้ว"
                                : "ลบไม่สำเร็จ",
                              "error",
                            ),
                        });
                      }}
                    >
                      <X className="h-3 w-3" />
                    </Button>
                  </div>
                </div>
                {q.question_type === "short_answer" ? (
                  <p className="pl-4 text-xs text-muted-foreground">เฉลย: {q.correct_answer}</p>
                ) : (
                  <ul className="space-y-1 pl-4 text-xs">
                    {q.choices.map((c) => (
                      <li key={c.id} className={cn("flex items-center gap-1.5", c.is_correct && "font-medium text-success")}>
                        {c.is_correct ? "✓" : "○"} <QuestionPromptView value={c.label_json} />
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      <QuestionSheet
        open={!!editing}
        onOpenChange={(v) => !v && setEditing(null)}
        subjectId={subjectId}
        teacherId={me.id}
        question={editing}
      />
    </div>
  );
}

export function useQuestionForm({
  subjectId,
  planTopicId = null,
  teacherId,
  question,
  onSaved,
  defaultTopic = "",
}: {
  subjectId: string | null;
  /** Question belongs to a ผังการเรียน topic instead of a catalog subject (0174). */
  planTopicId?: string | null;
  teacherId: string;
  question: ExamQuestionWithChoices | null;
  onSaved: (id: string) => void;
  /** Pre-fills "ชื่อเนื้อหา" for a brand-new question (e.g. the practice topic it's being added into) — ignored once a real question is loaded for edit. */
  defaultTopic?: string;
}) {
  const isEdit = !!question;
  const create = useCreateExamQuestion();
  const update = useUpdateExamQuestion();
  const toast = useToast();

  // Starts null for a brand-new question, then gets filled in either by an
  // explicit save() or by ensureQuestionId() the moment the user tries to
  // insert an image before saving — an image upload needs a real row to
  // attach its storage path to (see plateConfig's uploadImage/RLS policy).
  const [questionId, setQuestionId] = useState<string | null>(question?.id ?? null);

  const [type, setType] = useState<ExamQuestionType>(question?.question_type ?? "multiple_choice");
  const [prompt, setPrompt] = useState<Value>(question?.prompt_json ?? emptyLabelJson());
  const [correctAnswer, setCorrectAnswer] = useState(question?.correct_answer ?? "");
  const [difficulty, setDifficulty] = useState<ExamQuestionDifficulty>(question?.difficulty ?? "medium");
  const [topic, setTopic] = useState(question?.topic ?? defaultTopic);
  const [tags, setTags] = useState<string[]>(question?.tags ?? []);
  const [choices, setChoices] = useState<ChoiceDraft[]>(
    question?.choices.map((c) => ({ label: c.label, label_json: c.label_json, is_correct: c.is_correct })) ?? [
      { label: "", label_json: emptyLabelJson(), is_correct: true },
      { label: "", label_json: emptyLabelJson(), is_correct: false },
      { label: "", label_json: emptyLabelJson(), is_correct: false },
      { label: "", label_json: emptyLabelJson(), is_correct: false },
    ],
  );

  function reset() {
    setType("multiple_choice");
    setPrompt(emptyLabelJson());
    setCorrectAnswer("");
    setDifficulty("medium");
    setTopic(defaultTopic);
    setTags([]);
    setChoices([
      { label: "", label_json: emptyLabelJson(), is_correct: true },
      { label: "", label_json: emptyLabelJson(), is_correct: false },
      { label: "", label_json: emptyLabelJson(), is_correct: false },
      { label: "", label_json: emptyLabelJson(), is_correct: false },
    ]);
  }

  const promptText = promptToPlainText(prompt);
  const canSave =
    promptText &&
    (type === "short_answer"
      ? correctAnswer.trim()
      : choices.filter((c) => c.label.trim()).length >= 2 && choices.some((c) => c.is_correct));

  function save() {
    if (!canSave) return;
    const finalChoices = type === "short_answer" ? [] : choices.filter((c) => c.label.trim());
    // questionId is set for a real edit AND for a new question that already
    // got a draft row from ensureQuestionId() (image inserted before save) —
    // both cases update that existing row instead of inserting a second one.
    if (questionId) {
      update.mutate(
        {
          id: questionId,
          prompt: promptText,
          prompt_json: prompt,
          correct_answer: type === "short_answer" ? correctAnswer.trim() : null,
          difficulty,
          topic: topic.trim() || null,
          tags,
          choices: type === "short_answer" ? undefined : finalChoices,
        },
        {
          onSuccess: () => {
            if (!isEdit) {
              reset();
              toast("เพิ่มข้อสอบแล้ว", "success");
            }
            onSaved(questionId);
          },
          onError: (e) => {
            console.error("update exam question", e);
            toast(e instanceof Error && e.message ? `บันทึกไม่สำเร็จ: ${e.message}` : "บันทึกไม่สำเร็จ", "error");
          },
        },
      );
    } else {
      create.mutate(
        {
          subject_id: subjectId,
          plan_topic_id: planTopicId,
          question_type: type,
          prompt: promptText,
          prompt_json: prompt,
          points: 1,
          correct_answer: type === "short_answer" ? correctAnswer.trim() : null,
          difficulty,
          topic: topic.trim() || null,
          tags,
          created_by: teacherId,
          choices: finalChoices,
        },
        {
          onSuccess: (inserted) => {
            reset();
            onSaved(inserted.id);
            toast("เพิ่มข้อสอบแล้ว", "success");
          },
          onError: (e) => {
            console.error("create exam question", e);
            toast(e instanceof Error && e.message ? `สร้างไม่สำเร็จ: ${e.message}` : "สร้างไม่สำเร็จ", "error");
          },
        },
      );
    }
  }

  /** Fills every field from a finished AI chat draft — overwrites whatever's in the form, no confirm (nothing's saved to the DB until "บันทึก"). */
  function applyGenerated(q: GeneratedQuestion) {
    setType(q.type);
    setDifficulty(q.difficulty);
    setTopic(q.topic);
    setPrompt([{ type: "p", children: [{ text: q.prompt }] }]);
    setCorrectAnswer(q.correct_answer ?? "");
    setChoices(
      q.choices.map((c) => ({
        label: c.label,
        label_json: [{ type: "p", children: [{ text: c.label }] }],
        is_correct: c.is_correct,
      })),
    );
  }

  // Caches the in-flight draft-row insert so pasting/selecting multiple
  // images at once (each calls ensureQuestionId independently, see
  // plateConfig) shares one row instead of racing to create several.
  const draftInsert = useRef<Promise<string> | null>(null);

  /** Lazily creates a minimal draft row the first time an image needs to be inserted before the user has saved — a storage upload's RLS policy requires an existing exam_questions row to attach its path to. Reused as the update target if the user later fills in the rest and saves. */
  function ensureQuestionId(): Promise<string> {
    if (questionId) return Promise.resolve(questionId);
    if (!draftInsert.current) {
      draftInsert.current = create
        .mutateAsync({
          subject_id: subjectId,
          plan_topic_id: planTopicId,
          question_type: type,
          prompt: "",
          prompt_json: emptyLabelJson(),
          points: 1,
          correct_answer: type === "short_answer" ? "" : null,
          difficulty,
          topic: null,
          created_by: teacherId,
          choices: [],
        })
        .then((inserted) => {
          setQuestionId(inserted.id);
          return inserted.id;
        })
        .catch((err) => {
          draftInsert.current = null;
          throw err;
        });
    }
    return draftInsert.current;
  }

  return {
    isEdit,
    questionId,
    ensureQuestionId,
    type,
    setType,
    prompt,
    setPrompt,
    correctAnswer,
    setCorrectAnswer,
    difficulty,
    setDifficulty,
    topic,
    setTopic,
    tags,
    setTags,
    /** Question belongs to a ผังการเรียน topic — the free-text topic field is hidden. */
    topicLocked: !!planTopicId,
    choices,
    setChoices,
    canSave,
    save,
    applyGenerated,
    pending: create.isPending || update.isPending,
  };
}

const TYPE_SHORT_LABEL: Record<ExamQuestionType, string> = {
  multiple_choice: "ปรนัย",
  true_false: "ถูก/ผิด",
  short_answer: "เติมคำ",
};

/** Small pill-group picker — fixed handful of options, no dropdown needed. */
function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  activeClass,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
  /** Selected-state classes per option; defaults to the neutral muted pill. */
  activeClass?: Partial<Record<T, string>>;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="flex h-9 rounded-lg border border-border bg-card p-0.5">
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          onClick={() => onChange(v)}
          className={cn(
            "min-w-0 flex-1 truncate rounded-md px-3 text-xs font-medium transition-colors",
            value === v ? (activeClass?.[v] ?? "bg-muted text-foreground") : "text-muted-foreground hover:text-foreground",
          )}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

const MAX_TAGS = 10;

/** Chip input: Enter or comma adds, Backspace on an empty box removes the last, duplicates ignored. */
function TagInput({ value, onChange }: { value: string[]; onChange: (tags: string[]) => void }) {
  const [draft, setDraft] = useState("");

  function commit() {
    const t = draft.trim().slice(0, 40);
    setDraft("");
    if (t && !value.includes(t) && value.length < MAX_TAGS) onChange([...value, t]);
  }

  return (
    <div className="flex min-h-9 flex-wrap items-center gap-1.5 rounded-lg border border-input bg-background px-2 py-1.5 transition-colors focus-within:border-ring">
      {value.map((t) => (
        <span key={t} className="flex items-center gap-1 rounded-full bg-accent/15 py-0.5 pl-2.5 pr-1.5 text-[11px] font-medium text-accent">
          {t}
          <button type="button" aria-label={`ลบแท็ก ${t}`} onClick={() => onChange(value.filter((x) => x !== t))} className="hover:text-destructive">
            <X className="h-3 w-3" />
          </button>
        </span>
      ))}
      <input
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            commit();
          } else if (e.key === "Backspace" && !draft && value.length) onChange(value.slice(0, -1));
        }}
        onBlur={commit}
        disabled={value.length >= MAX_TAGS}
        placeholder={value.length ? "" : "พิมพ์แท็กแล้วกด Enter"}
        aria-label="เพิ่มแท็ก"
        className="min-w-[8rem] flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
      />
    </div>
  );
}

function QuestionFormFields(form: ReturnType<typeof useQuestionForm>, hideTopic = false) {
  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end gap-x-4 gap-y-3">
        {!form.isEdit && (
          <div className="min-w-[14rem] flex-1 space-y-1">
            <span className="font-ui text-xs font-medium">ประเภท</span>
            <Segmented
              label="ประเภทคำถาม"
              value={form.type}
              options={Object.entries(TYPE_SHORT_LABEL) as [ExamQuestionType, string][]}
              onChange={form.setType}
            />
          </div>
        )}
        <div className="min-w-[14rem] flex-1 space-y-1">
          <span className="font-ui text-xs font-medium">ความยาก</span>
          <Segmented
            label="ความยาก"
            value={form.difficulty}
            options={Object.entries(DIFFICULTY_LABEL) as [ExamQuestionDifficulty, string][]}
            onChange={form.setDifficulty}
            activeClass={{
              easy: "bg-success/15 text-success",
              medium: "bg-accent/15 text-accent",
              hard: "bg-destructive/15 text-destructive",
            }}
          />
        </div>
      </div>

      <div className="space-y-1">
        <span className="font-ui text-xs font-medium">โจทย์</span>
        <QuestionEditor value={form.prompt} onChange={form.setPrompt} ensureQuestionId={form.ensureQuestionId} />
      </div>

      {form.type === "short_answer" ? (
        <Field label="เฉลย (ไม่สนตัวพิมพ์เล็ก/ใหญ่)">
          <Input value={form.correctAnswer} onChange={(e) => form.setCorrectAnswer(e.target.value)} />
        </Field>
      ) : (
        <ChoiceEditor
          type={form.type}
          choices={form.choices}
          onChange={form.setChoices}
          ensureQuestionId={form.ensureQuestionId}
        />
      )}

      {form.topicLocked ? (
        hideTopic ? null : (
          <div className="space-y-1">
            <span className="font-ui text-xs font-medium">แท็ก</span>
            <TagInput value={form.tags} onChange={form.setTags} />
          </div>
        )
      ) : hideTopic ? null : (
        <Field label="ชื่อเนื้อหา (ไม่บังคับ)">
          <Input value={form.topic} onChange={(e) => form.setTopic(e.target.value)} placeholder="เช่น สมการเชิงเส้น" />
        </Field>
      )}
    </div>
  );
}

/** Always-visible "new question" form above the table — no add button, matches ChoiceEditor's inline style. Takes `form` from the parent (rather than building its own) so the header's AI drawer can fill the same instance. */
export function QuestionForm({ form, hideTopic }: { form: ReturnType<typeof useQuestionForm>; hideTopic?: boolean }) {
  return (
    <div className="space-y-3">
      {QuestionFormFields(form, hideTopic)}
      <Button className="w-full" onClick={form.save} disabled={!form.canSave || form.pending}>
        บันทึก
      </Button>
    </div>
  );
}

export function QuestionSheet({
  open,
  onOpenChange,
  subjectId,
  planTopicId,
  modal,
  teacherId,
  question,
  onSaved,
  full,
  defaultTopic,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  subjectId: string | null;
  planTopicId?: string | null;
  /** Centered pop-up (Modal) instead of the side drawer. */
  modal?: boolean;
  teacherId: string;
  question: ExamQuestionWithChoices | null;
  onSaved?: (id: string) => void;
  /** Near full-screen instead of the usual wide cap — for a page that wants the popup to dominate the viewport. */
  full?: boolean;
  /** Pre-fills "ชื่อเนื้อหา" for a brand-new question. */
  defaultTopic?: string;
}) {
  const form = useQuestionForm({
    subjectId,
    planTopicId,
    teacherId,
    question,
    defaultTopic,
    onSaved: (id) => {
      onOpenChange(false);
      onSaved?.(id);
    },
  });

  if (modal)
    return (
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        title={form.isEdit ? "แก้ไขแบบฝึกหัด" : "เพิ่มแบบฝึกหัด"}
        footer={
          <div className="flex gap-2">
            <Button variant="outline" className="shrink-0" onClick={() => onOpenChange(false)}>
              ยกเลิก
            </Button>
            <Button className="flex-1" onClick={form.save} disabled={!form.canSave || form.pending}>
              บันทึก
            </Button>
          </div>
        }
        className="max-w-3xl"
        centered
      >
        {/* Mounted only while open: a closed <dialog> keeps its children, and two always-mounted Plate editors seeded from the same empty-doc nodes corrupt Slate's node->path maps ("Unable to find the path for Slate node"). */}
        {open && QuestionFormFields(form)}
      </Modal>
    );

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={form.isEdit ? "แก้ไขข้อสอบ" : "เพิ่มข้อสอบ"}
      wide={full ? "full" : true}
      resizable={full}
      footer={
        <Button className="w-full" onClick={form.save} disabled={!form.canSave || form.pending}>
          บันทึก
        </Button>
      }
    >
      {QuestionFormFields(form)}
    </Sheet>
  );
}

const TRUE_LABEL_JSON: Value = [{ type: "p", children: [{ text: "ถูก" }] }];
const FALSE_LABEL_JSON: Value = [{ type: "p", children: [{ text: "ผิด" }] }];

function ChoiceEditor({
  type,
  choices,
  onChange,
  ensureQuestionId,
}: {
  type: ExamQuestionType;
  choices: ChoiceDraft[];
  onChange: (choices: ChoiceDraft[]) => void;
  ensureQuestionId: () => Promise<string>;
}) {
  if (type === "true_false") {
    const correctIdx = choices.findIndex((c) => c.is_correct);
    return (
      <Field label="คำตอบที่ถูก">
        <Select
          value={String(correctIdx === 0 ? "true" : "false")}
          onChange={(e) =>
            onChange([
              { label: "ถูก", label_json: TRUE_LABEL_JSON, is_correct: e.target.value === "true" },
              { label: "ผิด", label_json: FALSE_LABEL_JSON, is_correct: e.target.value === "false" },
            ])
          }
        >
          <option value="true">ถูก</option>
          <option value="false">ผิด</option>
        </Select>
      </Field>
    );
  }

  return (
    // Not <Field> (renders a <label>): a <label> wrapping several radios/editors
    // makes Chrome forward any click on a non-form-control descendant (Plate's
    // contenteditable is a <div>, not an <input>) to the label's first nested
    // form control — every click into a choice's rich editor was jumping focus
    // to choice 0's radio. Same classes as Field, plain <div> instead.
    <div className="block space-y-2">
      <div className="flex items-baseline justify-between">
        <span className="font-ui text-xs font-medium">ตัวเลือก</span>
        <span className="text-[11px] text-muted-foreground">กดตัวอักษรเพื่อเลือกข้อที่ถูก</span>
      </div>
      <div className="space-y-2">
        {choices.map((c, i) => (
          <div key={i} className="flex items-start gap-2">
            <button
              type="button"
              aria-pressed={c.is_correct}
              aria-label={`ตั้งตัวเลือก ${String.fromCharCode(65 + i)} เป็นคำตอบที่ถูก`}
              onClick={() => onChange(choices.map((ch, j) => ({ ...ch, is_correct: j === i })))}
              className={cn(
                "flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold transition-colors",
                c.is_correct ? "bg-success text-white" : "bg-muted text-muted-foreground hover:text-foreground",
              )}
            >
              {String.fromCharCode(65 + i)}
            </button>
            <div className="min-w-0 flex-1">
              <QuestionEditor
                compact
                value={c.label_json}
                onChange={(next) =>
                  onChange(
                    choices.map((ch, j) =>
                      j === i ? { ...ch, label_json: next, label: promptToPlainText(next) } : ch,
                    ),
                  )
                }
                ensureQuestionId={ensureQuestionId}
                placeholder={`ตัวเลือก ${String.fromCharCode(65 + i)}`}
              />
            </div>
            {choices.length > 2 && (
              <Button
                size="icon"
                variant="ghost"
                aria-label="ลบตัวเลือก"
                onClick={() => onChange(choices.filter((_, j) => j !== i))}
              >
                <X className="h-3 w-3" />
              </Button>
            )}
          </div>
        ))}
        <Button
          size="sm"
          variant="ghost"
          onClick={() => onChange([...choices, { label: "", label_json: emptyLabelJson(), is_correct: false }])}
        >
          <Plus className="h-3 w-3" /> เพิ่มตัวเลือก
        </Button>
      </div>
    </div>
  );
}
