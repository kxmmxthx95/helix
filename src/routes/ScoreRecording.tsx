import { useRef, useState } from "react";
import { useAuth } from "@/auth/AuthProvider";
import { ChevronBack, PeopleIcon, PersonIcon, Plus, Search, SettingsIcon } from "@/components/icons";
import { PracticeScoreTab } from "@/components/PracticeScoreTab";
import { Sheet } from "@/components/Sheet";
import { useToast } from "@/components/Toast";
import { Avatar, Button, Card, EmptyState, Field, FormSection, Input, Select, Skeleton, Spinner, Switch } from "@/components/ui";
import { useActiveTerm } from "@/hooks/useAcademicTerms";
import { avatarUrl } from "@/hooks/useAvatar";
import {
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  signedSubmissionAttachmentUrl,
  useAssignmentSubmissions,
  useReopenSubmission,
} from "@/hooks/useAssignments";
import { useClassroomRoster } from "@/hooks/useAttendance";
import { attemptScoreTime, useAssignmentExams } from "@/hooks/useExams";
import { useLearningAreas, useSubjects } from "@/hooks/useCurriculum";
import { useGradeLevels } from "@/hooks/useCurriculumStructure";
import { useDepartments } from "@/hooks/useProfiles";
import {
  resolveScorePct,
  scoreToGrade,
  signedAssignmentAttachmentUrl,
  sumItemScores,
  useAddAssignmentAttachment,
  useAssignmentAttachments,
  useClearGradeStatus,
  useCreateScoreItem,
  useDeleteAssignmentAttachment,
  useDeleteScoreItem,
  usePassFailScores,
  useResolvedGradeStatuses,
  useSaveAssignmentScorePct,
  useSaveStudentItemScore,
  useScoreItems,
  useScoreLink,
  useSetGradeStatus,
  useSetPassFailScore,
  useStudentItemScores,
} from "@/hooks/useScoreRecording";
import { useDepartmentSettings } from "@/hooks/useSettings";
import { useClassroomsByDepartment } from "@/hooks/useStatusManagement";
import type { StudentListItem } from "@/hooks/useStudents";
import { useProfilesByIds } from "@/hooks/usePractice";
import { useDepartmentTeachingAssignments } from "@/hooks/useTeachingLoad";
import type {
  ExamAttempt,
  ExamSession,
  AssignmentSubmission,
  GradeStatusCode,
  ScoreItem,
  ScoreItemKind,
  Student,
  SubmissionAttachment,
  Subject,
  TeachingAssignment,
} from "@/lib/database.types";
import { kindTone, roundTone } from "@/lib/examKinds";
import { gradeShortLabel, levelTone } from "@/lib/gradeLevels";
import { useSubjectColors } from "@/hooks/useSubjectColors";
import { canManage, isOrgWide } from "@/lib/roles";
import { cn } from "@/lib/utils";

export function ScoreRecording() {
  const { profile: me } = useAuth();
  const { data: departments = [] } = useDepartments();
  const orgWide = me ? isOrgWide(me.roles) : false;
  const manager = me ? canManage(me.roles) : false;
  const isTeacher = me ? (me.roles.includes("teacher") as boolean) : false;

  const [pickedDept, setPickedDept] = useState("");
  // An id, not the object itself — so saves (e.g. score ratio) that
  // invalidate/refetch teaching_assignments show up immediately instead of
  // staying stuck on the stale object captured at click time.
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // ส่วนตัว = my own subjects; ภาพรวม = whole department (managers only).
  const [tab, setTab] = useState<"mine" | "overview">("mine");
  const [fGrade, setFGrade] = useState("");
  const [fRoom, setFRoom] = useState("");
  const [fArea, setFArea] = useState("");
  const [fSearch, setFSearch] = useState("");

  const departmentId = orgWide ? pickedDept : (me?.department_id ?? "");
  const department = departments.find((d) => d.id === departmentId);
  const splitsByTerm = department?.code === "SEC";

  // Always the department's current term — no manual toggle (grill decision).
  const { data: activeTerm } = useActiveTerm(departmentId || null);
  const academicYear = activeTerm?.academic_year ?? new Date().getFullYear() + 543;
  const term: 1 | 2 = activeTerm?.term_type === "term2" ? 2 : 1;
  const { data: allAssignments = [], isLoading } = useDepartmentTeachingAssignments(
    departmentId || null,
    academicYear,
    splitsByTerm ? term : null,
  );
  const { data: teachers = [] } = useProfilesByIds([...new Set(allAssignments.flatMap((a) => a.teacher_id ?? []))].sort());
  const teacherById = new Map(teachers.map((t) => [t.id, t]));
  const { data: subjects = [] } = useSubjects({
    search: "",
    departmentId,
    learningAreaId: "",
    gradeLevelId: "",
    term: "",
    subjectType: "",
    includeInactive: true,
  });
  const { data: classrooms = [] } = useClassroomsByDepartment(departmentId || null);
  const { data: gradeLevels = [] } = useGradeLevels(departmentId || null);
  const colors = useSubjectColors([]);
  const { data: learningAreas = [] } = useLearningAreas();

  if (!me || (!manager && !isTeacher)) {
    return <Card className="text-sm text-muted-foreground">ไม่มีสิทธิ์เข้าถึงเมนูนี้</Card>;
  }

  // Teachers only see their own assignments — grading is subject-specific,
  // not "any teacher" like /behavior (grill decision).
  const overview = manager && tab === "overview";
  const scoped = overview ? allAssignments : allAssignments.filter((a) => a.teacher_id === me.id);
  const selected = scoped.find((a) => a.id === selectedId) ?? null;

  const subjectById = new Map(subjects.map((s) => [s.id, s]));
  const classroomById = new Map(classrooms.map((c) => [c.id, c]));
  const gradeLevelById = new Map(gradeLevels.map((g) => [g.id, g]));
  const roomLabel = (classroomId: string) => {
    const c = classroomById.get(classroomId);
    const g = c ? gradeLevelById.get(c.grade_level_id) : undefined;
    return c ? `${g ? gradeShortLabel(g.code) : "—"}/${c.name}` : "—";
  };
  // Filter options come from what is actually in the list (current tab), so none lead to an empty table.
  const gradeOpts = gradeLevels.filter((g) => scoped.some((a) => classroomById.get(a.classroom_id)?.grade_level_id === g.id));
  const roomOpts = [...new Set(scoped.filter((a) => !fGrade || classroomById.get(a.classroom_id)?.grade_level_id === fGrade).map((a) => a.classroom_id))]
    .sort((x, y) => roomLabel(x).localeCompare(roomLabel(y), "th", { numeric: true }));
  const areaOpts = learningAreas.filter((l) => scoped.some((a) => subjectById.get(a.subject_id)?.learning_area_id === l.id));
  const q = fSearch.trim().toLowerCase();
  const assignments = scoped.filter(
    (a) =>
      (!fGrade || classroomById.get(a.classroom_id)?.grade_level_id === fGrade) &&
      (!fRoom || a.classroom_id === fRoom) &&
      (!fArea || subjectById.get(a.subject_id)?.learning_area_id === fArea) &&
      (!q || [subjectById.get(a.subject_id)?.code, subjectById.get(a.subject_id)?.name_th].some((v) => v?.toLowerCase().includes(q))),
  ).sort((x, y) => (subjectById.get(x.subject_id)?.code ?? "").localeCompare(subjectById.get(y.subject_id)?.code ?? "", "th", { numeric: true }));
  const filtering = !!(fGrade || fRoom || fArea || q);

  return (
    <div className="page-fill gap-3">
      {orgWide && departments.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Select
            className="w-auto min-w-[10rem]"
            value={pickedDept}
            onChange={(e) => {
              setPickedDept(e.target.value);
              setSelectedId(null);
              setFGrade("");
              setFRoom("");
              setFArea("");
            }}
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

      {manager && !selected && (
        <div className="flex w-full shrink-0 border-b border-border" role="tablist">
          {([["mine", "ส่วนตัว", PersonIcon], ["overview", "ภาพรวม", PeopleIcon]] as const).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => { setTab(key); setFGrade(""); setFRoom(""); setFArea(""); setFSearch(""); }}
              className={cn(
                "-mb-px flex flex-1 flex-col items-center justify-center gap-1 border-b-2 px-2 py-2 text-[11px] font-medium whitespace-nowrap",
                tab === key ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span>{label}</span>
            </button>
          ))}
        </div>
      )}

      {departmentId && !selected && scoped.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 pt-1">
            <div className="relative min-w-[12rem] flex-[2]">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
              <Input value={fSearch} onChange={(e) => setFSearch(e.target.value)} placeholder="ค้นหารหัสวิชา หรือชื่อวิชา" className="pl-9" type="search" aria-label="ค้นหาวิชา" />
            </div>
            <Select className="min-w-0 flex-1" value={fGrade} onChange={(e) => { setFGrade(e.target.value); setFRoom(""); }} aria-label="ชั้น" placeholder="ทุกชั้น">
              {gradeOpts.map((g) => (
                <option key={g.id} value={g.id}>{gradeShortLabel(g.code)}</option>
              ))}
            </Select>
            <Select className="min-w-0 flex-1" value={fRoom} onChange={(e) => setFRoom(e.target.value)} aria-label="ห้อง" placeholder="ทุกห้อง">
              {roomOpts.map((id) => (
                <option key={id} value={id}>{roomLabel(id)}</option>
              ))}
            </Select>
            <Select className="min-w-0 flex-1" value={fArea} onChange={(e) => setFArea(e.target.value)} aria-label="สาระวิชา" placeholder="ทุกสาระ">
              {areaOpts.map((l) => (
                <option key={l.id} value={l.id}>{l.name}</option>
              ))}
            </Select>
            {filtering && (
              <Button variant="ghost" size="sm" className="shrink-0" onClick={() => { setFGrade(""); setFRoom(""); setFArea(""); setFSearch(""); }}>ล้างตัวกรอง</Button>
            )}
        </div>
      )}

      {!departmentId ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState title="เลือกแผนก" description="เลือกแผนกด้านบนเพื่อดูรายวิชาที่สอน" />
        </div>
      ) : selected ? (
        <AssignmentPanel
          key={selected.id}
          assignment={selected}
          subject={subjectById.get(selected.subject_id) ?? null}
          classroomLabel={roomLabel(selected.classroom_id)}
          gradeLevelId={classroomById.get(selected.classroom_id)?.grade_level_id ?? null}
          siblings={scoped.filter((a) => a.subject_id === selected.subject_id && a.academic_year === selected.academic_year && a.id !== selected.id).map((a) => ({ id: a.id, label: roomLabel(a.classroom_id) }))}
          departmentId={departmentId}
          onBack={() => setSelectedId(null)}
        />
      ) : isLoading ? (
        <div className="table-panel flex-1 rounded-none border-t border-border shadow-none" role="status" aria-label="กำลังโหลด">
          <div className="table-panel-scroll scrollbar-hidden">
            <table className="w-full min-w-[32rem] text-[13px]">
              <thead className="sticky top-0 z-10 text-left text-xs">
                <tr>
                  <th className="px-4 py-3">รหัสวิชา</th>
                  <th className="px-4 py-3">ชื่อวิชา</th>
                  <th className="px-4 py-3">ห้อง</th>
                  {overview && <th className="px-4 py-3">ครูผู้สอน</th>}
                </tr>
              </thead>
              <tbody>
                {[0, 1, 2].map((i) => (
                  <tr key={i} className="h-14 border-t border-border first:border-t-0">
                    <td className="px-4 py-0">
                      <Skeleton className="h-3 w-12" />
                    </td>
                    <td className="px-4 py-0">
                      <Skeleton className="h-3 w-32" />
                    </td>
                    <td className="px-4 py-0">
                      <Skeleton className="h-3 w-10" />
                    </td>
                    {overview && (
                      <td className="px-4 py-0">
                        <Skeleton className="h-3 w-20" />
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : overview && !filtering && scoped.length > 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState title="เลือกตัวกรอง" description="เลือกชั้น ห้อง หรือสาระวิชา เพื่อแสดงรายวิชา" />
        </div>
      ) : assignments.length === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            title="ไม่พบรายวิชา"
            description={filtering ? "ไม่มีรายวิชาตรงกับตัวกรอง" : overview ? "ยังไม่มีภาระงานสอนในแผนกนี้" : "ยังไม่ได้รับมอบหมายวิชาที่สอน"}
          />
        </div>
      ) : (
        <div className="table-panel flex-1 rounded-none border-t border-border shadow-none">
          <div className="table-panel-scroll scrollbar-hidden">
            <table className="w-full min-w-[32rem] text-[13px]">
              <thead className="sticky top-0 z-10 text-left text-xs">
                <tr>
                  <th className="px-4 py-3">รหัสวิชา</th>
                  <th className="px-4 py-3">ชื่อวิชา</th>
                  <th className="px-4 py-3">ห้อง</th>
                  {overview && <th className="px-4 py-3">ครูผู้สอน</th>}
                </tr>
              </thead>
              <tbody>
                {assignments.map((a) => {
                  const subject = subjectById.get(a.subject_id);
                  const c = classroomById.get(a.classroom_id);
                  const g = c ? gradeLevelById.get(c.grade_level_id) : undefined;
                  const room = c ? `${g ? gradeShortLabel(g.code) : "—"}/${c.name}` : null;
                  return (
                    <tr
                      key={a.id}
                      onClick={() => setSelectedId(a.id)}
                      className="h-14 cursor-pointer border-t border-border first:border-t-0"
                    >
                      <td className="px-4 py-0">
                        <span className={cn("inline-flex rounded-md px-2 py-0.5 text-xs font-medium tabular-nums", colors.shade(subject?.learning_area_id))}>{subject?.code ?? "—"}</span>
                      </td>
                      <td className="px-4 py-0 text-sm font-medium">{subject?.name_th ?? "—"}</td>
                      <td className="px-4 py-0">
                        {room ? <span className={cn("inline-flex rounded-md px-2 py-0.5 text-xs font-medium", levelTone(room))}>{room}</span> : "—"}
                      </td>
                      {overview && (
                        <td className="px-4 py-0">
                          {a.teacher_id === null ? (
                            <span className="text-muted-foreground">ไม่มีครู</span>
                          ) : (
                            (() => {
                              const t = teacherById.get(a.teacher_id);
                              return t ? (
                                <span className="flex min-w-0 items-center gap-2">
                                  <Avatar name={`${t.first_name} ${t.last_name}`} src={avatarUrl(t)} className="h-7 w-7 text-[10px]" />
                                  <span className="truncate">{t.first_name} {t.last_name}</span>
                                  {a.teacher_id === me.id && <span className="shrink-0 text-xs text-muted-foreground">(ฉัน)</span>}
                                </span>
                              ) : (
                                <span className="text-muted-foreground">—</span>
                              );
                            })()
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- assignment

function AssignmentPanel({
  assignment,
  subject,
  classroomLabel,
  siblings,
  gradeLevelId,
  departmentId,
  onBack,
}: {
  assignment: TeachingAssignment;
  subject: Subject | null;
  classroomLabel: string;
  siblings: { id: string; label: string }[];
  gradeLevelId: string | null;
  departmentId: string;
  onBack: () => void;
}) {
  const { data: roster = [], isLoading } = useClassroomRoster(assignment.classroom_id, assignment.academic_year);
  const graded = !isLoading && roster.length > 0 && subject?.grading_method !== "pass_fail";

  const [itemsOpen, setItemsOpen] = useState(false);
  const [tab, setTab] = useState<"score" | "collect" | "exam" | "practice">("score");
  const [creating, setCreating] = useState(false);
  const { data: link } = useScoreLink(assignment.id, assignment.plan_group_id);
  const linkedRooms = siblings.filter((x) => link?.mateIds.includes(x.id)).map((x) => x.label);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button variant="ghost" size="icon" onClick={onBack} aria-label="กลับ">
          <ChevronBack className="h-4 w-4" />
        </Button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">
            {subject?.code ?? "—"} · {subject?.name_th ?? "—"}
          </p>
          <p className="text-xs text-muted-foreground">{classroomLabel}</p>
          {linkedRooms.length > 0 && (
            <p className="text-xs text-muted-foreground">
              ผูกกับ {linkedRooms.join(", ")} · รายการและสัดส่วนคะแนนใช้ร่วมกัน
              {(link?.diverged ?? 0) > 0 && (
                <span className="text-amber-600"> · {link!.diverged} รายการแยกจากกัน (ห้องอื่นมีคะแนนแล้ว จึงไม่ได้ตามการแก้)</span>
              )}
            </p>
          )}
        </div>
        {graded && (
          <>
            {tab === "score" ? (
              <Button
                variant={itemsOpen ? "default" : "outline"}
                size="icon"
                className="shrink-0"
                onClick={() => setItemsOpen(true)}
                aria-label="ตั้งค่าสัดส่วนคะแนน"
                title="ตั้งค่าสัดส่วนคะแนน"
              >
                <SettingsIcon className="h-3 w-3" />
              </Button>
            ) : tab === "practice" ? null : (
              <Button
                size="icon"
                onClick={() => setCreating(true)}
                aria-label={`สร้าง${tab === "exam" ? "การสอบ" : "ใบงาน"}ใหม่`}
                title={`สร้าง${tab === "exam" ? "การสอบ" : "ใบงาน"}ใหม่`}
              >
                <Plus className="h-4 w-4" />
              </Button>
            )}
            <Select
              className="w-auto min-w-[8rem]"
              value={tab}
              onChange={(e) => {
                setTab(e.target.value as "score" | "collect" | "exam" | "practice");
                setCreating(false);
              }}
              aria-label="มุมมอง"
            >
              <option value="score">คะแนน</option>
              <option value="collect">ใบงาน</option>
              <option value="exam">การสอบ</option>
              <option value="practice">แบบฝึกหัด</option>
            </Select>
          </>
        )}
      </div>

      {isLoading ? (
        <div className="table-panel flex-1" role="status" aria-label="กำลังโหลด">
          <div className="table-panel-scroll scrollbar-hidden">
            <table className="w-full min-w-[36rem] text-[13px]">
              <thead className="sticky top-0 z-10 text-left text-xs">
                <tr>
                  <th className="px-4 py-3">รหัสนักเรียน</th>
                  <th className="px-4 py-3">รายชื่อ</th>
                  <th className="px-4 py-3 text-right">เก็บ</th>
                  <th className="px-4 py-3 text-right">สอบ</th>
                  <th className="px-4 py-3 text-right">รวม</th>
                  <th className="px-4 py-3 text-center">เกรด</th>
                </tr>
              </thead>
              <tbody>
                {[0, 1, 2, 3].map((i) => (
                  <tr key={i} className="h-14 border-t border-border first:border-t-0">
                    <td className="px-4 py-0">
                      <Skeleton className="h-3 w-10" />
                    </td>
                    <td className="px-4 py-0">
                      <div className="flex items-center gap-3">
                        <Skeleton className="h-9 w-9 shrink-0 rounded-full" />
                        <Skeleton className="h-3 w-24" />
                      </div>
                    </td>
                    <td className="px-4 py-0 text-right">
                      <Skeleton className="ml-auto h-3 w-8" />
                    </td>
                    <td className="px-4 py-0 text-right">
                      <Skeleton className="ml-auto h-3 w-8" />
                    </td>
                    <td className="px-4 py-0 text-right">
                      <Skeleton className="ml-auto h-3 w-8" />
                    </td>
                    <td className="px-4 py-0 text-center">
                      <Skeleton className="mx-auto h-4 w-6 rounded-full" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : roster.length === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState title="ไม่พบข้อมูล" description="ไม่มีนักเรียนกำลังศึกษาในห้องนี้" />
        </div>
      ) : subject?.grading_method === "pass_fail" ? (
        <PassFailPanel assignment={assignment} roster={roster} />
      ) : (
        <GradedPanel
          assignment={assignment}
          roster={roster}
          departmentId={departmentId}
          tab={tab}
          itemsOpen={itemsOpen}
          onItemsOpenChange={setItemsOpen}
          creating={creating}
          onCreatingChange={setCreating}
          siblings={siblings}
          gradeLevelId={gradeLevelId}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- pass/fail

function PassFailPanel({ assignment, roster }: { assignment: TeachingAssignment; roster: StudentListItem[] }) {
  const { data: scores = [] } = usePassFailScores(assignment.id);
  const setScore = useSetPassFailScore();
  const byStudent = new Map(scores.map((s) => [s.student_id, s.passed]));
  const [avatarStudent, setAvatarStudent] = useState<StudentListItem | null>(null);

  return (
    <div className="table-panel flex-1 rounded-none border-t border-border shadow-none">
      <div className="table-panel-scroll scrollbar-hidden">
        <table className="w-full min-w-[24rem] text-[13px]">
          <thead className="sticky top-0 z-10 text-left text-xs">
            <tr>
              <th className="px-4 py-3">รหัสนักเรียน</th>
              <th className="px-4 py-3">รายชื่อ</th>
              <th className="px-4 py-3 text-center">ผลการเรียน</th>
            </tr>
          </thead>
          <tbody>
            {roster.map((s) => {
              const passed = byStudent.get(s.id);
              return (
                <tr key={s.id} className="h-14 border-t border-border first:border-t-0">
                  <td className="px-4 py-0">{s.student_code}</td>
                  <td className="px-4 py-0">
                    <button
                      type="button"
                      onClick={() => setAvatarStudent(s)}
                      className="tappable flex items-center gap-3"
                    >
                      <Avatar name={`${s.first_name} ${s.last_name}`} src={s.profile ? avatarUrl(s.profile) : null} className="h-9 w-9 text-xs" />
                      {s.first_name} {s.last_name}
                    </button>
                  </td>
                  <td className="px-4 py-0">
                    <div className="flex justify-center gap-2">
                      {[true, false].map((v) => (
                        <button
                          key={String(v)}
                          type="button"
                          onClick={() =>
                            setScore.mutate({ teaching_assignment_id: assignment.id, student_id: s.id, passed: v })
                          }
                          className={cn(
                            "tappable rounded-full px-3 py-1 text-[10px] font-medium",
                            passed === v
                              ? v
                                ? "bg-success/15 text-success"
                                : "bg-destructive/15 text-destructive"
                              : "bg-muted text-muted-foreground hover:bg-muted/70",
                          )}
                        >
                          {v ? "ผ่าน" : "ไม่ผ่าน"}
                        </button>
                      ))}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <StudentAvatarSheet student={avatarStudent} onClose={() => setAvatarStudent(null)} />
    </div>
  );
}

// ----------------------------------------------------------------- graded

function GradedPanel({
  assignment,
  roster,
  departmentId,
  tab,
  itemsOpen,
  onItemsOpenChange,
  creating,
  onCreatingChange,
  siblings,
  gradeLevelId,
}: {
  assignment: TeachingAssignment;
  roster: StudentListItem[];
  departmentId: string;
  siblings: { id: string; label: string }[];
  gradeLevelId: string | null;
  tab: "score" | "collect" | "exam" | "practice";
  itemsOpen: boolean;
  onItemsOpenChange: (v: boolean) => void;
  creating: boolean;
  onCreatingChange: (v: boolean) => void;
}) {
  const { data: deptSettings } = useDepartmentSettings(departmentId);
  const { data: items = [] } = useScoreItems(assignment.id);
  const { data: itemScores = [] } = useStudentItemScores(assignment.id);
  const { data: resolvedStatuses = [] } = useResolvedGradeStatuses(assignment.id);
  const [avatarStudent, setAvatarStudent] = useState<StudentListItem | null>(null);
  const [statusStudent, setStatusStudent] = useState<StudentListItem | null>(null);

  const pct = resolveScorePct(assignment, deptSettings);
  const statusByStudent = new Map(resolvedStatuses.map((g) => [g.student_id, g.status]));
  const manualByStudent = new Set(resolvedStatuses.filter((g) => g.is_manual).map((g) => g.student_id));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {tab === "score" ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          <div className="table-panel flex-1 rounded-none border-t border-border shadow-none">
            <div className="table-panel-scroll scrollbar-hidden">
              <table className="w-full min-w-[36rem] text-[13px]">
                <thead className="sticky top-0 z-10 text-left text-xs">
                  <tr>
                    <th className="px-4 py-3">รหัสนักเรียน</th>
                    <th className="px-4 py-3">รายชื่อ</th>
                    <th className="px-4 py-3 text-right">เก็บ</th>
                    <th className="px-4 py-3 text-right">สอบ</th>
                    <th className="px-4 py-3 text-right">รวม</th>
                    <th className="px-4 py-3 text-center">เกรด</th>
                  </tr>
                </thead>
                <tbody>
                  {roster.map((s) => {
                    const collect = sumItemScores(items, itemScores, s.id, "collect");
                    const exam = sumItemScores(items, itemScores, s.id, "exam");
                    const total = collect.score + exam.score;
                    const status = statusByStudent.get(s.id);
                    return (
                      <tr key={s.id} className="h-14 border-t border-border first:border-t-0">
                        <td className="px-4 py-0">{s.student_code}</td>
                        <td className="px-4 py-0">
                          <button
                            type="button"
                            onClick={() => setAvatarStudent(s)}
                            className="tappable flex items-center gap-3"
                          >
                            <Avatar name={`${s.first_name} ${s.last_name}`} src={s.profile ? avatarUrl(s.profile) : null} className="h-9 w-9 text-xs" />
                            {s.first_name} {s.last_name}
                          </button>
                        </td>
                        <td className="px-4 py-0 text-right">
                          {collect.score}
                          <span className="text-muted-foreground">/{collect.max}</span>
                        </td>
                        <td className="px-4 py-0 text-right">
                          {exam.score}
                          <span className="text-muted-foreground">/{exam.max}</span>
                        </td>
                        <td className="px-4 py-0 text-right font-semibold">{total}</td>
                        <td className="px-4 py-0 text-center">
                          <button
                            type="button"
                            onClick={() => setStatusStudent(s)}
                            className={cn(
                              "tappable rounded px-2 py-0.5 font-semibold hover:bg-muted",
                              manualByStudent.has(s.id) && "underline decoration-dotted underline-offset-2",
                            )}
                          >
                            {status ?? scoreToGrade(total)}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : tab === "practice" ? (
        <PracticeScoreTab assignment={assignment} gradeLevelId={gradeLevelId} siblings={siblings} />
      ) : (
        <AssignmentKindPanel
          key={tab}
          kind={tab}
          assignmentId={assignment.id}
          items={items}
          roster={roster}
          creating={creating}
          onCreatingChange={onCreatingChange}
        />
      )}

      <ItemManagerSheet
        open={itemsOpen}
        onClose={() => onItemsOpenChange(false)}
        assignment={assignment}
        items={items}
        pct={pct}
        roster={roster}
      />
      <StudentAvatarSheet student={avatarStudent} onClose={() => setAvatarStudent(null)} />
      <GradeStatusPopup
        student={statusStudent}
        assignmentId={assignment.id}
        computedStatus={statusStudent ? (statusByStudent.get(statusStudent.id) ?? null) : null}
        isManual={statusStudent ? manualByStudent.has(statusStudent.id) : false}
        onClose={() => setStatusStudent(null)}
      />
    </div>
  );
}

/** Score-ratio form — top section of ItemManagerSheet, merged in so one gear button covers both. */
function ScoreRatioFields({ assignment }: { assignment: TeachingAssignment }) {
  const toast = useToast();
  const savePct = useSaveAssignmentScorePct();
  const [collectCustom, setCollectCustom] = useState(String(assignment.score_collect_pct ?? ""));
  const [examCustom, setExamCustom] = useState(String(assignment.score_exam_pct ?? ""));
  const [splitExam, setSplitExam] = useState(assignment.split_exam_items);

  function save() {
    const c = collectCustom.trim() === "" ? null : Number(collectCustom);
    const e = examCustom.trim() === "" ? null : Number(examCustom);
    if ((c === null) !== (e === null)) {
      toast("ต้องตั้งทั้งคู่ หรือเว้นว่างทั้งคู่", "error");
      return;
    }
    savePct.mutate(
      { id: assignment.id, score_collect_pct: c, score_exam_pct: e, split_exam_items: splitExam },
      {
        onSuccess: () => toast("บันทึกสำเร็จ"),
        onError: (err) => toast(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ", "error"),
      },
    );
  }

  return (
    <div className="space-y-3">
      <FormSection title="สัดส่วนของวิชานี้">
        <Field label="เก็บ (%)">
          <Input type="number" inputMode="decimal" placeholder="ค่าแผนก" value={collectCustom} onChange={(e) => setCollectCustom(e.target.value)} />
        </Field>
        <Field label="สอบ (%)">
          <Input type="number" inputMode="decimal" placeholder="ค่าแผนก" value={examCustom} onChange={(e) => setExamCustom(e.target.value)} />
        </Field>
        <div className="flex min-h-7 items-center justify-between gap-4 text-sm">
          <span>แยกกลางภาค/ปลายภาค</span>
          <Switch size="xs" checked={splitExam} onChange={setSplitExam} label="แยกกลางภาค/ปลายภาค" />
        </div>
      </FormSection>
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">เว้นว่างทั้งคู่ = ใช้ค่าแผนก</p>
        <Button size="sm" onClick={save} disabled={savePct.isPending}>
          {savePct.isPending ? <Spinner className="h-3 w-3" /> : "บันทึกสัดส่วน"}
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ item manager

function ItemManagerSheet({
  open,
  onClose,
  assignment,
  items,
  pct,
  roster,
}: {
  open: boolean;
  onClose: () => void;
  assignment: TeachingAssignment;
  items: ScoreItem[];
  pct: { collectPct: number; examPct: number } | null;
  roster: Student[];
}) {
  const create = useCreateScoreItem();
  const del = useDeleteScoreItem();
  const [gradingItem, setGradingItem] = useState<ScoreItem | null>(null);

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()} title="จัดการรายการคะแนน" side="left">
      <div className="space-y-4">
        <ScoreRatioFields assignment={assignment} />
        <ItemKindSection
          title="คะแนนเก็บ"
          kind="collect"
          items={items.filter((i) => i.kind === "collect")}
          targetMax={pct?.collectPct ?? null}
          allowMultiple
          assignmentId={assignment.id}
          onCreate={(draft) => create.mutate(draft)}
          onDelete={(id) => del.mutate(id)}
          onGrade={setGradingItem}
        />
        <ItemKindSection
          title="คะแนนสอบ"
          kind="exam"
          items={items.filter((i) => i.kind === "exam")}
          targetMax={pct?.examPct ?? null}
          allowMultiple={assignment.split_exam_items}
          assignmentId={assignment.id}
          onCreate={(draft) => create.mutate(draft)}
          onDelete={(id) => del.mutate(id)}
          onGrade={setGradingItem}
        />
      </div>

      <SubmissionsSheet item={gradingItem} roster={roster} onClose={() => setGradingItem(null)} />
    </Sheet>
  );
}

function ItemKindSection({
  title,
  kind,
  items,
  targetMax,
  allowMultiple,
  assignmentId,
  onCreate,
  onDelete,
  onGrade,
}: {
  title: string;
  kind: ScoreItemKind;
  items: ScoreItem[];
  targetMax: number | null;
  allowMultiple: boolean;
  assignmentId: string;
  onCreate: (draft: { teaching_assignment_id: string; kind: ScoreItemKind; label: string; max_score: number }) => void;
  onDelete: (id: string) => void;
  onGrade: (item: ScoreItem) => void;
}) {
  const [label, setLabel] = useState("");
  const [maxScore, setMaxScore] = useState("");
  const sum = items.reduce((s, i) => s + i.max_score, 0);
  const canAdd = allowMultiple || items.length === 0;

  function add() {
    const n = Number(maxScore);
    if (!label.trim() || !n) return;
    onCreate({ teaching_assignment_id: assignmentId, kind, label: label.trim(), max_score: n });
    setLabel("");
    setMaxScore("");
  }

  const over = targetMax !== null && sum !== targetMax;
  return (
    <FormSection title={title}>
      {items.map((i) => (
        <ItemRow key={i.id} item={i} onDelete={() => onDelete(i.id)} onGrade={() => onGrade(i)} />
      ))}
      {items.length === 0 && <p className="py-1 text-sm text-muted-foreground">ยังไม่มีรายการ</p>}
      {canAdd && (
        <div className="flex items-center gap-2 py-2">
          <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="ชื่อรายการ" className="min-w-0 flex-1" />
          <Input type="number" min="1" inputMode="numeric" value={maxScore} onChange={(e) => setMaxScore(e.target.value)} placeholder="เต็ม" className="w-20 shrink-0" />
          <Button size="icon" className="shrink-0" onClick={add} disabled={!label.trim() || !maxScore} aria-label="เพิ่มรายการ">
            <Plus className="h-3 w-3" />
          </Button>
        </div>
      )}
      <div className="flex items-center justify-between py-2 text-xs tabular-nums">
        <span className="text-muted-foreground">รวมคะแนนเต็ม</span>
        <span className={cn("font-semibold", over ? "text-warning" : "text-foreground")}>
          {sum}
          {targetMax !== null && <span className="font-normal text-muted-foreground"> / {targetMax}</span>}
        </span>
      </div>
    </FormSection>
  );
}

// ------------------------------------------------------------ assignment list

/** The ใบงาน/การสอบ tab body in GradedPanel — table of posted assignments of that kind. "+ สร้างใหม่" (in GradedPanel's header) opens AssignmentPostSheet on top. */
function AssignmentKindPanel({
  kind,
  assignmentId,
  items,
  roster,
  creating,
  onCreatingChange,
}: {
  kind: ScoreItemKind;
  assignmentId: string;
  items: ScoreItem[];
  roster: StudentListItem[];
  creating: boolean;
  onCreatingChange: (v: boolean) => void;
}) {
  const del = useDeleteScoreItem();
  const [gradingItem, setGradingItem] = useState<ScoreItem | null>(null);
  const title = kind === "exam" ? "การสอบ" : "ใบงาน";
  const posted = items.filter((i) => i.kind === kind && i.description);
  const { data: exams } = useAssignmentExams(kind === "exam" ? assignmentId : null);
  const [viewingExam, setViewingExam] = useState<ExamSession | null>(null);
  // One list, newest first: teacher-posted items + online exam sessions of this room.
  const entries = [
    ...posted.map((i) => ({ at: i.created_at, item: i, exam: null as ExamSession | null })),
    ...(exams?.sessions ?? []).map((e) => ({ at: e.opens_at ?? e.created_at, item: null as ScoreItem | null, exam: e })),
  ].sort((a, b) => b.at.localeCompare(a.at));

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      {entries.length === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState title={`ยังไม่มี${title}`} description={`กด "+ สร้าง${title}ใหม่" เพื่อเริ่มโพสต์`} />
        </div>
      ) : (
        kind === "exam" ? (
          <div className="table-panel flex-1 rounded-none border-t border-border shadow-none">
            <div className="table-panel-scroll scrollbar-hidden">
              <table className="w-full min-w-[36rem] text-[13px]">
                <thead className="sticky top-0 z-10 text-left text-xs">
                  <tr>
                    <th className="px-4 py-3">วันที่และเวลา</th>
                    <th className="px-4 py-3">ประเภทการสอบ</th>
                    <th className="px-4 py-3">ครั้งที่</th>
                    <th className="px-4 py-3">ประเภท</th>
                    <th className="px-4 py-3">คะแนนเต็ม</th>
                    <th className="px-4 py-3">ส่งแล้ว</th>
                    <th className="px-4 py-3">นับเข้าเกรด</th>
                    <th className="w-14 px-4 py-3" />
                  </tr>
                </thead>
                <tbody>
                  {entries.map(({ item, exam }) =>
                    item ? (
                      <tr key={item.id} onClick={() => setGradingItem(item)} className="h-14 cursor-pointer border-t border-border first:border-t-0">
                        <td className="whitespace-nowrap px-4 py-2">{item.due_date ? fmtDate(item.due_date) : "—"}</td>
                        <td className="px-4 py-0 font-medium">{item.label}</td>
                        <td className="px-4 py-0 text-muted-foreground">—</td>
                        <td className="px-4 py-0">{item.requires_submission ? "ส่งออนไลน์" : "บันทึกเอง"}</td>
                        <td className="px-4 py-0 tabular-nums">{item.max_score}</td>
                        <td className="px-4 py-0 text-muted-foreground">—</td>
                        <td className="px-4 py-0">
                          <span className="rounded-full bg-success/15 px-2 py-0.5 text-[11px] font-medium text-success">นับ</span>
                        </td>
                        <td className="px-4 py-0 text-right">
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-muted-foreground"
                            onClick={(e) => {
                              e.stopPropagation();
                              del.mutate(item.id);
                            }}
                          >
                            ลบ
                          </Button>
                        </td>
                      </tr>
                    ) : (
                      <OnlineExamRow
                        key={exam!.id}
                        session={exam!}
                        max={exams?.maxBySession.get(exam!.id) ?? 0}
                        submitted={new Set((exams?.attempts ?? []).filter((a) => a.session_id === exam!.id && (a.is_manual || a.status === "submitted")).map((a) => a.student_id)).size}
                        total={roster.length}
                        onOpen={() => setViewingExam(exam!)}
                      />
                    ),
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
        <div className="table-panel flex-1">
          <div className="table-panel-scroll">
            <table className="w-full min-w-[26rem] text-xs">
              <thead className="sticky top-0 z-10 bg-muted text-left text-xs text-muted-foreground">
                <tr>
                  <th className="px-2 py-1.5 font-medium">ชื่อ / รายละเอียด</th>
                  <th className="px-2 py-1.5 font-medium">กำหนดส่ง</th>
                  <th className="px-2 py-1.5 font-medium">ส่งออนไลน์</th>
                  <th className="w-24 px-2 py-1.5" />
                </tr>
              </thead>
              <tbody>
                {entries.map(({ item }) => (
                  <AssignmentTableRow key={item!.id} item={item!} onDelete={() => del.mutate(item!.id)} onGrade={() => setGradingItem(item!)} />
                ))}
              </tbody>
            </table>
          </div>
        </div>
        )
      )}

      <AssignmentPostSheet kind={creating ? kind : null} assignmentId={assignmentId} onClose={() => onCreatingChange(false)} />
      <SubmissionsSheet item={gradingItem} roster={roster} onClose={() => setGradingItem(null)} />
      <ExamResultsSheet
        session={viewingExam}
        roster={roster}
        attempts={(exams?.attempts ?? []).filter((a) => a.session_id === viewingExam?.id)}
        max={viewingExam ? (exams?.maxBySession.get(viewingExam.id) ?? 0) : 0}
        onClose={() => setViewingExam(null)}
      />
    </div>
  );
}

const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" });
const fmtDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "2-digit" }) : "—";

function OnlineExamRow({ session, max, submitted, total, onOpen }: { session: ExamSession; max: number; submitted: number; total: number; onOpen: () => void }) {
  return (
    <tr onClick={onOpen} className="h-14 cursor-pointer border-t border-border first:border-t-0">
      <td className="whitespace-nowrap px-4 py-2">
        {session.opens_at ? (
          <>
            <div>{new Date(session.opens_at).toLocaleDateString("th-TH", { dateStyle: "medium" })}</div>
            <div className="tabular-nums text-muted-foreground">
              {fmtTime(session.opens_at)}–{fmtTime(session.closes_at!)} น.
            </div>
          </>
        ) : (
          <span className="text-muted-foreground">ยังไม่กำหนด</span>
        )}
      </td>
      <td className="px-4 py-0">
        {session.exam_type ? (
          <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", kindTone(session.exam_type))}>{session.exam_type}</span>
        ) : (
          <span className="text-muted-foreground">{session.title}</span>
        )}
      </td>
      <td className="px-4 py-0">
        {session.round ? (
          <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums", roundTone(session.round))}>{session.round}</span>
        ) : (
          <span className="text-muted-foreground">—</span>
        )}
      </td>
      <td className="px-4 py-0">
        <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">ออนไลน์</span>
      </td>
      <td className="px-4 py-0 tabular-nums">{max}</td>
      <td className="px-4 py-0">
        <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums", submitted > 0 ? "bg-success/15 text-success" : "bg-destructive/15 text-destructive")}>
          {submitted}/{total}
        </span>
      </td>
      <td className="px-4 py-0">
        {session.sync_to_gradebook ? (
          <span className="rounded-full bg-success/15 px-2 py-0.5 text-[11px] font-medium text-success">นับ</span>
        ) : (
          <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground" title="เปิด “บันทึกคะแนนเข้าสมุดคะแนน” ที่หน้าสอบออนไลน์เพื่อนับเข้าเกรด">
            ไม่นับ
          </span>
        )}
      </td>
      <td className="px-4 py-0" />
    </tr>
  );
}

/** Read-only: latest score per student of one online exam (same "latest wins" rule as the gradebook sync). Edit scores on the online-exam page. */
function ExamResultsSheet({ session, roster, attempts, max, onClose }: { session: ExamSession | null; roster: StudentListItem[]; attempts: ExamAttempt[]; max: number; onClose: () => void }) {
  const latest = new Map<string, ExamAttempt>();
  for (const a of attempts) {
    if (!a.is_manual && a.status !== "submitted") continue;
    const cur = latest.get(a.student_id);
    if (!cur || attemptScoreTime(a) > attemptScoreTime(cur)) latest.set(a.student_id, a);
  }
  const scores = roster.flatMap((s) => {
    const v = latest.get(s.id)?.score;
    return v == null ? [] : [Number(v)];
  });
  const top = scores.length ? Math.max(...scores) : null;
  const stats = [
    { label: "ส่งแล้ว", value: `${latest.size}/${roster.length}` },
    { label: "เฉลี่ย", value: scores.length ? (scores.reduce((x, y) => x + y, 0) / scores.length).toFixed(1) : "—" },
    { label: "สูงสุด", value: scores.length ? String(Math.max(...scores)) : "—" },
    { label: "ต่ำสุด", value: scores.length ? String(Math.min(...scores)) : "—" },
  ];
  return (
    <Sheet
      open={session !== null}
      onOpenChange={(o) => !o && onClose()}
      title="คะแนนสอบออนไลน์"
      description={session?.title}
      headerEnd={
        session && (
          <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", session.sync_to_gradebook ? "bg-success/15 text-success" : "bg-secondary text-muted-foreground")}>
            {session.sync_to_gradebook ? "นับเข้าเกรด" : "ไม่นับเข้าเกรด"}
          </span>
        )
      }
    >
      <dl className="grid grid-cols-4 divide-x divide-border rounded-xl bg-card">
        {stats.map((x) => (
          <div key={x.label} className="px-3 py-2.5">
            <dt className="text-[11px] text-muted-foreground">{x.label}</dt>
            <dd className="mt-0.5 text-xl font-semibold tabular-nums leading-6 tracking-tight">{x.value}</dd>
          </div>
        ))}
      </dl>

      <ul className="mt-3 divide-y divide-border overflow-hidden rounded-xl bg-card">
        {roster.map((s) => {
          const a = latest.get(s.id);
          const score = a?.score == null ? null : Number(a.score);
          const name = `${s.first_name} ${s.last_name}`;
          return (
            <li key={s.id} className="flex h-14 items-center gap-3 px-3">
              <Avatar name={name} src={s.profile ? avatarUrl(s.profile) : null} className="h-9 w-9 text-xs" />
              <div className="min-w-0 flex-1">
                <p className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
                  <span className="truncate">{name}</span>
                  {top != null && score === top && (
                    <span className="shrink-0 rounded-full bg-accent-soft px-2 py-0.5 text-[11px] font-semibold text-accent">สูงสุด</span>
                  )}
                </p>
                <p className="text-xs tabular-nums text-muted-foreground">{s.student_code}</p>
              </div>
              {score != null ? (
                <div className="w-20 shrink-0 text-right">
                  <p className="tabular-nums leading-5">
                    <span className="text-base font-semibold">{score}</span>
                    <span className="text-xs text-muted-foreground">/{max}</span>
                  </p>
                  <div className="mt-1 ml-auto h-1 w-full overflow-hidden rounded-full bg-secondary" aria-hidden>
                    <div className="h-full rounded-full bg-accent" style={{ width: `${max > 0 ? Math.min(100, (score / max) * 100) : 0}%` }} />
                  </div>
                </div>
              ) : (
                <span className="shrink-0 rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground">{a ? "รอตรวจ" : "ยังไม่สอบ"}</span>
              )}
            </li>
          );
        })}
        {roster.length === 0 && <li className="px-3 py-6 text-center text-xs text-muted-foreground">ไม่มีนักเรียน</li>}
      </ul>
    </Sheet>
  );
}

function AssignmentTableRow({ item, onDelete, onGrade }: { item: ScoreItem; onDelete: () => void; onGrade: () => void }) {
  const { data: attachments = [] } = useAssignmentAttachments(item.id);

  async function openAttachment(path: string) {
    try {
      window.open(await signedAssignmentAttachmentUrl(path), "_blank");
    } catch {
      /* best-effort — ignore */
    }
  }

  return (
    <tr onClick={onGrade} className="cursor-pointer border-t border-border align-top hover:bg-muted active:bg-muted">
      <td className="px-2 py-2">
        <p className="font-medium">
          {item.label} <span className="font-normal text-muted-foreground">(เต็ม {item.max_score})</span>
        </p>
        {item.description && <p className="text-muted-foreground">{item.description}</p>}
        {attachments.length > 0 && (
          <ul className="mt-0.5 space-y-0.5">
            {attachments.map((a) => (
              <li key={a.id}>
                <button
                  type="button"
                  className="text-primary underline"
                  onClick={(e) => {
                    e.stopPropagation();
                    openAttachment(a.storage_path);
                  }}
                >
                  {a.file_name}
                </button>
              </li>
            ))}
          </ul>
        )}
      </td>
      <td className="px-2 py-2 whitespace-nowrap">{item.due_date ?? "—"}</td>
      <td className="px-2 py-2">{item.requires_submission ? "ใช่" : "ไม่ใช่"}</td>
      <td className="px-2 py-2 text-right">
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground"
          onClick={(e) => {
            e.stopPropagation();
            onDelete();
          }}
        >
          ลบ
        </Button>
      </td>
    </tr>
  );
}

// ------------------------------------------------------------ post as assignment

/** Dedicated entry points from GradedPanel's header ("สร้างใบงาน"/"สร้างการสอบ") — the rich due-date/submission/attachment form, kept out of the quick add above. */
function AssignmentPostSheet({
  kind,
  assignmentId,
  onClose,
}: {
  kind: ScoreItemKind | null;
  assignmentId: string;
  onClose: () => void;
}) {
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const create = useCreateScoreItem();
  const addAttachment = useAddAssignmentAttachment();
  const [label, setLabel] = useState("");
  const [maxScore, setMaxScore] = useState("");
  const [description, setDescription] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [scheduled, setScheduled] = useState(false);
  const [publishAt, setPublishAt] = useState("");
  const [requiresSubmission, setRequiresSubmission] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [saving, setSaving] = useState(false);

  function reset() {
    setLabel("");
    setMaxScore("");
    setDescription("");
    setDueDate("");
    setScheduled(false);
    setPublishAt("");
    setRequiresSubmission(false);
    setFiles([]);
  }

  function close() {
    reset();
    onClose();
  }

  async function submit() {
    if (!kind) return;
    const n = Number(maxScore);
    if (!label.trim() || !n) return;
    if (scheduled && !publishAt) {
      toast("เลือกวันเวลาที่จะโพสต์", "error");
      return;
    }
    setSaving(true);
    try {
      const created = await create.mutateAsync({
        teaching_assignment_id: assignmentId,
        kind,
        label: label.trim(),
        max_score: n,
        description: description.trim() || null,
        due_date: dueDate || null,
        publish_at: scheduled && publishAt ? new Date(publishAt).toISOString() : undefined,
        requires_submission: requiresSubmission,
      });
      for (const file of files) await addAttachment.mutateAsync({ scoreItemId: created.id, file });
      toast(kind === "collect" ? "สร้างใบงานสำเร็จ" : "สร้างการสอบสำเร็จ");
      close();
    } catch (err) {
      toast(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ", "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet
      open={kind !== null}
      onOpenChange={(o) => !o && close()}
      title={kind === "exam" ? "สร้างการสอบ" : "สร้างใบงาน"}
    >
      <div className="space-y-2">
        <div className="flex gap-2">
          <div className="min-w-0 flex-1">
            <Field label="ชื่อรายการ">
              <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="เช่น ใบงานที่ 1" />
            </Field>
          </div>
          <div className="w-16 shrink-0">
            <Field label="เต็ม">
              <Input type="number" min="1" value={maxScore} onChange={(e) => setMaxScore(e.target.value)} />
            </Field>
          </div>
        </div>
        <Field label="คำอธิบายงาน">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="รายละเอียดงาน" />
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="กำหนดส่ง (ถ้ามี)">
            <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          </Field>
          <Field label="เวลาโพสต์">
            <Select value={scheduled ? "scheduled" : "now"} onChange={(e) => setScheduled(e.target.value === "scheduled")}>
              <option value="now">ทันที</option>
              <option value="scheduled">ตั้งเวลา</option>
            </Select>
          </Field>
        </div>
        {scheduled && (
          <Field label="วันเวลาที่จะโพสต์">
            <Input type="datetime-local" value={publishAt} onChange={(e) => setPublishAt(e.target.value)} />
          </Field>
        )}
        <Switch checked={requiresSubmission} onChange={setRequiresSubmission} label="ต้องให้นักเรียนส่งออนไลน์" />
        <div>
          <input
            ref={fileRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              const picked = [...(e.target.files ?? [])].slice(0, MAX_ATTACHMENTS);
              if (picked.some((f) => f.size > MAX_ATTACHMENT_BYTES)) {
                toast("ไฟล์ต้องมีขนาดไม่เกิน 10MB", "error");
                return;
              }
              setFiles(picked);
            }}
          />
          <Button type="button" variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
            {files.length ? `เลือกแล้ว ${files.length} ไฟล์` : "แนบไฟล์ (สูงสุด 5 ไฟล์)"}
          </Button>
        </div>
        <Button className="w-full" onClick={submit} disabled={!label.trim() || !maxScore || saving}>
          {saving ? <Spinner className="h-3 w-3" /> : kind === "exam" ? "สร้างการสอบ" : "สร้างใบงาน"}
        </Button>
      </div>
    </Sheet>
  );
}

function ItemRow({ item, onDelete, onGrade }: { item: ScoreItem; onDelete: () => void; onGrade: () => void }) {
  const { data: attachments = [] } = useAssignmentAttachments(item.description ? item.id : null);
  const deleteAttachment = useDeleteAssignmentAttachment();

  async function openAttachment(path: string) {
    try {
      window.open(await signedAssignmentAttachmentUrl(path), "_blank");
    } catch {
      /* best-effort — ignore */
    }
  }

  return (
    <div className="flex items-center justify-between gap-2 py-2">
      <div className="min-w-0 text-sm">
        <span>
          {item.label} <span className="text-muted-foreground">(เต็ม {item.max_score})</span>
        </span>
        {item.description && (
          <p className="text-[10px] text-muted-foreground">
            งานที่โพสต์{item.due_date ? ` · กำหนดส่ง ${item.due_date}` : ""}
            {item.requires_submission ? " · ต้องส่งออนไลน์" : ""}
          </p>
        )}
        {attachments.length > 0 && (
          <ul className="mt-0.5 space-y-0.5">
            {attachments.map((a) => (
              <li key={a.id} className="flex items-center gap-1">
                <button type="button" className="text-primary underline" onClick={() => openAttachment(a.storage_path)}>
                  {a.file_name}
                </button>
                <button
                  type="button"
                  className="text-muted-foreground"
                  aria-label="ลบไฟล์แนบ"
                  onClick={() => deleteAttachment.mutate(a)}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {item.requires_submission && (
          <Button variant="outline" size="sm" onClick={onGrade}>
            งานที่ส่ง
          </Button>
        )}
        <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={onDelete}>
          ลบ
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------ grading submissions

function SubmissionsSheet({
  item,
  roster,
  onClose,
}: {
  item: ScoreItem | null;
  roster: Student[];
  onClose: () => void;
}) {
  const { data: submissions = [] } = useAssignmentSubmissions(item?.id ?? null);
  const [openStudent, setOpenStudent] = useState<Student | null>(null);
  const byStudent = new Map(submissions.map((s) => [s.student_id, s]));

  return (
    <Sheet open={item !== null} onOpenChange={(o) => !o && onClose()} title="งานที่ส่ง" description={item?.label}>
      {item && (
        <>
          <ul className="divide-y divide-border rounded-lg border border-border text-xs">
            {roster.map((s) => {
              const submission = byStudent.get(s.id) ?? null;
              return (
                <li key={s.id} className="flex items-center justify-between gap-2 px-2 py-1.5">
                  <span>
                    {s.first_name} {s.last_name}
                  </span>
                  <div className="flex items-center gap-2">
                    <StatusBadge submission={submission} dueDate={item.due_date} />
                    <Button variant="outline" size="sm" onClick={() => setOpenStudent(s)}>
                      ตรวจ
                    </Button>
                  </div>
                </li>
              );
            })}
            {roster.length === 0 && <li className="px-2 py-3 text-center text-muted-foreground">ไม่มีนักเรียน</li>}
          </ul>
          <GradeSubmissionSheet item={item} student={openStudent} onClose={() => setOpenStudent(null)} />
        </>
      )}
    </Sheet>
  );
}

function StatusBadge({ submission, dueDate }: { submission: AssignmentSubmission | null; dueDate: string | null }) {
  const late = !!submission && !!dueDate && submission.submitted_at.slice(0, 10) > dueDate;
  if (!submission) return <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] text-muted-foreground">ยังไม่ส่ง</span>;
  return (
    <span className={cn("rounded-full px-2 py-0.5 text-[10px]", late ? "bg-warning/15 text-warning" : "bg-success/15 text-success")}>
      {late ? "ส่งช้า" : "ส่งแล้ว"}
    </span>
  );
}

function GradeSubmissionSheet({
  item,
  student,
  onClose,
}: {
  item: ScoreItem;
  student: Student | null;
  onClose: () => void;
}) {
  const toast = useToast();
  const { data: submissions = [] } = useAssignmentSubmissions(item.id);
  const submission = student ? (submissions.find((s) => s.student_id === student.id) ?? null) : null;
  const { data: itemScores = [] } = useStudentItemScores(item.teaching_assignment_id);
  const saveScore = useSaveStudentItemScore();
  const reopen = useReopenSubmission();
  const existing = student ? itemScores.find((s) => s.score_item_id === item.id && s.student_id === student.id) : undefined;
  const scoreRef = useRef<HTMLInputElement>(null);
  const feedbackRef = useRef<HTMLInputElement>(null);

  async function openAttachment(path: string) {
    try {
      window.open(await signedSubmissionAttachmentUrl(path), "_blank");
    } catch {
      /* best-effort — ignore */
    }
  }

  function save() {
    if (!student) return;
    const raw = scoreRef.current?.value ?? "";
    const n = Number(raw);
    if (raw.trim() === "" || Number.isNaN(n)) return;
    const feedback = feedbackRef.current?.value.trim() || null;
    saveScore.mutate(
      { score_item_id: item.id, student_id: student.id, score: n, feedback },
      {
        onSuccess: () => {
          toast("บันทึกคะแนนสำเร็จ");
          onClose();
        },
        onError: (err) => toast(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ", "error"),
      },
    );
  }

  return (
    <Sheet
      open={student !== null}
      onOpenChange={(o) => !o && onClose()}
      title="ตรวจงาน"
      description={student ? `${student.first_name} ${student.last_name}` : undefined}
    >
      {student && (
        <div className="space-y-4">
          <div className="space-y-2 rounded-lg border border-border p-3 text-sm">
            <p className="text-xs font-medium text-muted-foreground">งานที่ส่ง</p>
            {submission ? (
              <>
                {submission.content && <p className="whitespace-pre-wrap">{submission.content}</p>}
                {submission.attachments.length > 0 && (
                  <ul className="space-y-1">
                    {submission.attachments.map((a: SubmissionAttachment) => (
                      <li key={a.id}>
                        <button type="button" className="text-primary underline" onClick={() => openAttachment(a.storage_path)}>
                          {a.file_name}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {!submission.content && submission.attachments.length === 0 && (
                  <p className="text-muted-foreground">ส่งงานแล้ว (ไม่มีข้อความ/ไฟล์)</p>
                )}
              </>
            ) : (
              <p className="text-muted-foreground">ยังไม่ได้ส่งงาน</p>
            )}
          </div>

          <Field label={`คะแนน (เต็ม ${item.max_score})`}>
            <Input
              key={`${student.id}-score`}
              ref={scoreRef}
              type="number"
              min="0"
              max={item.max_score}
              defaultValue={existing?.score ?? ""}
            />
          </Field>
          <Field label="ความเห็น/feedback">
            <Input
              key={`${student.id}-feedback`}
              ref={feedbackRef}
              defaultValue={existing?.feedback ?? ""}
              placeholder="ให้ความเห็นกับงานชิ้นนี้"
            />
          </Field>
          <Button className="w-full" onClick={save} disabled={saveScore.isPending}>
            {saveScore.isPending ? <Spinner className="h-3 w-3" /> : "บันทึกคะแนน"}
          </Button>

          {submission && (
            <Field label="เปิดให้ส่งใหม่">
              <Switch
                checked={submission.reopened}
                onChange={(v) => reopen.mutate({ id: submission.id, reopened: v })}
                label={submission.reopened ? "เปิดอยู่ — นักเรียนแก้ไขงานที่ส่งได้" : "ปิดอยู่"}
              />
            </Field>
          )}
        </div>
      )}
    </Sheet>
  );
}

// ------------------------------------------------------------ per-student entry

function StudentAvatarSheet({ student, onClose }: { student: StudentListItem | null; onClose: () => void }) {
  if (!student) return null;
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="glass-sidebar flex flex-col items-center gap-3 rounded-2xl bg-white/[0.85] p-6 dark:bg-white/[0.06]"
        onClick={(e) => e.stopPropagation()}
      >
        <Avatar
          name={`${student.first_name} ${student.last_name}`}
          src={student.profile ? avatarUrl(student.profile) : null}
          className="h-40 w-40 text-4xl"
        />
        <div className="font-heading text-base font-semibold">
          {student.first_name} {student.last_name}
        </div>
      </div>
    </div>
  );
}

/** เกรด popup — shows the computed ร/มส (from attendance/submissions, migration 0042) with a manual override escape hatch. */
function GradeStatusPopup({
  student,
  assignmentId,
  computedStatus,
  isManual,
  onClose,
}: {
  student: StudentListItem | null;
  assignmentId: string;
  computedStatus: GradeStatusCode | null;
  isManual: boolean;
  onClose: () => void;
}) {
  const setStatus = useSetGradeStatus();
  const clearStatus = useClearGradeStatus();
  if (!student) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" onClick={onClose}>
      <div
        className="glass-sidebar flex w-full max-w-xs flex-col gap-3 rounded-2xl bg-white/[0.85] p-4 dark:bg-white/[0.06]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="font-heading text-sm font-semibold">
          {student.first_name} {student.last_name}
        </div>
        <p className="text-xs text-muted-foreground">
          {computedStatus
            ? `สถานะปัจจุบัน: ${computedStatus}${isManual ? " (ตั้งเอง)" : " (คำนวณอัตโนมัติ)"}`
            : "สถานะปัจจุบัน: ปกติ"}
        </p>
        <Field label="ตั้งสถานะเอง (ทับค่าอัตโนมัติ)">
          <div className="flex gap-2">
            {(["ร", "มส"] as const).map((code) => (
              <Button
                key={code}
                variant={isManual && computedStatus === code ? "default" : "outline"}
                size="sm"
                className="flex-1"
                onClick={() => setStatus.mutate({ teaching_assignment_id: assignmentId, student_id: student.id, status: code })}
              >
                {code}
              </Button>
            ))}
            <Button
              variant="ghost"
              size="sm"
              disabled={!isManual}
              onClick={() => clearStatus.mutate({ teachingAssignmentId: assignmentId, studentId: student.id })}
            >
              ล้าง
            </Button>
          </div>
        </Field>
      </div>
    </div>
  );
}
