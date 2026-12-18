import { useEffect, useRef, useState } from "react";
import { serverNow } from "@/lib/serverClock";
import { useAuth } from "@/auth/AuthProvider";
import { ICON } from "@/lib/iconButton";
import { ChipFilter, FilterButton, FilterSheet } from "@/components/FilterSheet";
import { ChevronBack, LinkIcon, PeopleIcon, PersonIcon, Plus, PrintIcon, Search, SettingsIcon } from "@/components/icons";
import { PracticeScoreTab } from "@/components/PracticeScoreTab";
import { ScoreSheetPrint } from "@/components/ScoreSheetPrint";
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
  weightedCollectScores,
  weightedItemScores,
  useAddAssignmentAttachment,
  useAssignmentAttachments,
  useCreateScoreItem,
  useDeleteAssignmentAttachment,
  useDeleteScoreItem,
  useCreateInterviewItem,
  useDeleteInterviewItem,
  useInterviewItems,
  useInterviewResults,
  useUpdateInterviewItem,
  usePassFailScores,
  useResolvedGradeStatuses,
  useSaveAssignmentScorePct,
  useSaveStudentItemScore,
  useScoreItems,
  useScoreLink,
  useSetGradeStatus,
  useSetInterviewResult,
  useSetPassFailScore,
  useStudentItemScores,
} from "@/hooks/useScoreRecording";
import { useDepartmentSettings, useSchoolSettings } from "@/hooks/useSettings";
import { gradeColorClass, totalColorClass } from "@/lib/totalColor";
import { useClassroomsByDepartment } from "@/hooks/useStatusManagement";
import type { StudentListItem } from "@/hooks/useStudents";
import { useProfilesByIds } from "@/hooks/usePractice";
import { useDepartmentTeachingAssignments } from "@/hooks/useTeachingLoad";
import type {
  InterviewItem,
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
import { useAssignmentPracticeConfigs, useHiddenTopics } from "@/hooks/usePracticeScore";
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
  const [filterOpen, setFilterOpen] = useState(false);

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
  // linked classes (same plan_group_id) share one row; the first one stands for the row
  const linkedRows = [...Map.groupBy(assignments, (a) => a.plan_group_id ?? a.id).values()];
  const filtering = !!(fGrade || fRoom || fArea || q);
  const filterCount = [fGrade, fRoom, fArea].filter(Boolean).length;
  const clearFilters = () => { setFGrade(""); setFRoom(""); setFArea(""); };

  return (
    <div className="page-fill gap-3">
      {orgWide && departments.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Select
            className="ui-control-compact h-8 px-2.5 pr-7 text-[13px] sm:pr-8 w-auto min-w-[10rem]"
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
        <>
          <div className="flex shrink-0 items-center gap-2 pt-1">
            <div className="relative min-w-0 flex-1 lg:flex-[2]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
              <Input value={fSearch} onChange={(e) => setFSearch(e.target.value)} placeholder="ค้นหารหัสวิชา หรือชื่อวิชา" className="ui-control-compact h-8 pl-8 text-[13px]" type="search" aria-label="ค้นหาวิชา" />
            </div>
            <div className="hidden lg:contents">
              <Select className="ui-control-compact h-8 px-2.5 pr-7 text-[13px] sm:pr-8 min-w-0 flex-1" value={fGrade} onChange={(e) => { setFGrade(e.target.value); setFRoom(""); }} aria-label="ชั้น" placeholder="ทุกชั้น">
                {gradeOpts.map((g) => (
                  <option key={g.id} value={g.id}>{gradeShortLabel(g.code)}</option>
                ))}
              </Select>
              <Select className="ui-control-compact h-8 px-2.5 pr-7 text-[13px] sm:pr-8 min-w-0 flex-1" value={fRoom} onChange={(e) => setFRoom(e.target.value)} aria-label="ห้อง" placeholder="ทุกห้อง">
                {roomOpts.map((id) => (
                  <option key={id} value={id}>{roomLabel(id)}</option>
                ))}
              </Select>
              <Select className="ui-control-compact h-8 px-2.5 pr-7 text-[13px] sm:pr-8 min-w-0 flex-1" value={fArea} onChange={(e) => setFArea(e.target.value)} aria-label="สาระวิชา" placeholder="ทุกสาระ">
                {areaOpts.map((l) => (
                  <option key={l.id} value={l.id}>{l.name}</option>
                ))}
              </Select>
              {filtering && (
                <Button variant="ghost" size="sm" className="ui-control-compact h-8 shrink-0 px-2.5" onClick={clearFilters}>ล้างตัวกรอง</Button>
              )}
            </div>
            <FilterButton count={filterCount} label="กรองรายวิชา" onClick={() => setFilterOpen(true)} />
          </div>
          <FilterSheet
            open={filterOpen}
            onOpenChange={setFilterOpen}
            title="กรองรายวิชา"
            activeCount={filterCount}
            resultText={`ดู ${assignments.length} รายการ`}
            onClear={clearFilters}
          >
            <ChipFilter label="ชั้น" value={fGrade} onChange={(v) => { setFGrade(v); setFRoom(""); }} options={gradeOpts.map((g) => [g.id, gradeShortLabel(g.code)])} />
            <ChipFilter label="ห้อง" value={fRoom} onChange={setFRoom} options={roomOpts.map((id) => [id, roomLabel(id)])} />
            <ChipFilter label="สาระวิชา" value={fArea} onChange={setFArea} options={areaOpts.map((l) => [l.id, l.name])} />
          </FilterSheet>
        </>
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
          teacherName={(() => { const t = selected.teacher_id ? teacherById.get(selected.teacher_id) : null; return t ? `${t.first_name} ${t.last_name}` : null; })()}
          gradeLevelId={classroomById.get(selected.classroom_id)?.grade_level_id ?? null}
          describe={(m) => {
            const sb = subjectById.get(m.subject_id);
            return { code: sb?.code ?? "—", name: sb?.name_th ?? "—", shade: colors.shade(sb?.learning_area_id), room: roomLabel(m.classroom_id) };
          }}
          onSelect={setSelectedId}
          siblings={scoped.filter((a) => a.subject_id === selected.subject_id && a.academic_year === selected.academic_year && a.id !== selected.id).map((a) => ({ id: a.id, label: roomLabel(a.classroom_id) }))}
          departmentId={departmentId}
          onBack={() => setSelectedId(null)}
        />
      ) : isLoading ? (
        <>
        <div className="-mx-1 -mt-1 grid flex-1 content-start gap-2 px-1 pt-1 md:hidden" role="status" aria-label="กำลังโหลด">
          {[0, 1, 2].map((i) => (
            <div key={i} className="space-y-2 rounded-xl border border-border bg-card p-3">
              <Skeleton className="h-4 w-16" />
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-4 w-10" />
            </div>
          ))}
        </div>
        <div className="table-panel hidden flex-1 rounded-none border-t border-border shadow-none md:flex" role="status" aria-label="กำลังโหลด">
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
        </>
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
        <>
        <ul className="-mx-1 -mt-1 grid min-h-0 flex-1 content-start gap-2 overflow-y-auto px-1 pt-1 md:hidden">
          {linkedRows.map((group) => {
            const a = group[0]!;
            const subjects = [...new Map(group.map((m) => [m.subject_id, subjectById.get(m.subject_id)])).values()];
            const rooms = [...new Map(group.map((m) => [m.classroom_id, m])).values()];
            const t = a.teacher_id === null ? null : teacherById.get(a.teacher_id);
            return (
              <li key={a.id}>
                <button
                  type="button"
                  onClick={() => setSelectedId(a.id)}
                  className="block w-full rounded-xl border border-border bg-card p-3 text-left transition-colors active:bg-muted/60"
                >
                  <span className="flex items-start justify-between gap-2">
                    <span className="flex flex-wrap gap-1">
                      {subjects.map((subject, n) => (
                        <span key={n} className={cn("inline-flex rounded-md px-2 py-0.5 text-xs font-medium tabular-nums", colors.shade(subject?.learning_area_id))}>{subject?.code ?? "—"}</span>
                      ))}
                    </span>
                    {a.plan_group_id && <LinkIcon className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-label="ผูกแผนกับห้องอื่น ใช้รายการคะแนนร่วมกัน" />}
                  </span>
                  <span className="mt-1.5 block text-sm font-semibold leading-snug">
                    {subjects.map((subject) => subject?.name_th ?? "—").join(" / ")}
                  </span>
                  <span className="mt-2 flex flex-wrap items-center gap-1">
                    {rooms.map((m) => {
                      const room = roomLabel(m.classroom_id);
                      return <span key={m.id} className={cn("inline-flex rounded-md px-2 py-0.5 text-xs font-medium", levelTone(room))}>{room}</span>;
                    })}
                    {overview && (
                      <span className="ml-auto truncate text-xs text-muted-foreground">
                        {a.teacher_id === null ? "ไม่มีครู" : t ? `${t.first_name} ${t.last_name}${a.teacher_id === me.id ? " (ฉัน)" : ""}` : "—"}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="table-panel hidden flex-1 rounded-none border-t border-border shadow-none md:flex">
          <div className="table-panel-scroll scrollbar-hidden">
            <table className="w-full min-w-[32rem] text-[13px]">
              <thead className="sticky top-0 z-10 text-left text-xs">
                <tr>
                  <th className="px-4 py-3">รหัสวิชา</th>
                  <th className="px-4 py-3">ชื่อวิชา</th>
                  <th className="px-4 py-3">ห้อง</th>
                  <th className="w-20 px-4 py-3 text-center">ผูกแผน</th>
                  {overview && <th className="px-4 py-3">ครูผู้สอน</th>}
                </tr>
              </thead>
              <tbody>
                {linkedRows.map((group) => {
                  const a = group[0]!;
                  const subjects = [...new Map(group.map((m) => [m.subject_id, subjectById.get(m.subject_id)])).values()];
                  return (
                    <tr
                      key={a.id}
                      onClick={() => setSelectedId(a.id)}
                      className="h-14 cursor-pointer border-t border-border first:border-t-0"
                    >
                      <td className="px-4 py-0">
                        <span className="flex flex-col items-start gap-1 py-1.5">
                          {subjects.map((subject, n) => (
                            <span key={n} className={cn("inline-flex rounded-md px-2 py-0.5 text-xs font-medium tabular-nums", colors.shade(subject?.learning_area_id))}>{subject?.code ?? "—"}</span>
                          ))}
                        </span>
                      </td>
                      <td className="px-4 py-0 text-sm font-medium">
                        <span className="flex flex-col gap-1 py-1.5">
                          {subjects.map((subject, n) => (
                            <span key={n} className="py-0.5">{subject?.name_th ?? "—"}</span>
                          ))}
                        </span>
                      </td>
                      <td className="px-4 py-0">
                        <span className="flex flex-wrap gap-1">
                          {[...new Map(group.map((m) => [m.classroom_id, m])).values()].map((m) => {
                            const room = roomLabel(m.classroom_id);
                            return (
                              <span
                                key={m.id}
                                onClick={(e) => { e.stopPropagation(); setSelectedId(m.id); }}
                                className={cn("inline-flex rounded-md px-2 py-0.5 text-xs font-medium", levelTone(room))}
                              >
                                {room}
                              </span>
                            );
                          })}
                        </span>
                      </td>
                      <td className="px-4 py-0 text-center">
                        {a.plan_group_id && (
                          <span title="ผูกแผนกับห้องอื่น ใช้รายการคะแนนร่วมกัน">
                            <LinkIcon className="inline h-4 w-4 text-success" aria-label="ผูกแผนกับห้องอื่น ใช้รายการคะแนนร่วมกัน" />
                          </span>
                        )}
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
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- assignment

function useGradebook(assignment: TeachingAssignment, departmentId: string, enabled: boolean) {
  const id = enabled ? assignment.id : null;
  const items = useScoreItems(id);
  const scores = useStudentItemScores(id);
  const statuses = useResolvedGradeStatuses(id);
  const department = useDepartmentSettings(enabled && assignment.score_collect_pct === null ? departmentId : null);
  const configs = useAssignmentPracticeConfigs(assignment.practice_budget ? id : null);
  const topics = useHiddenTopics(assignment.practice_budget ? id : null);
  // Keep scheduled work visible to teachers, but exclude it from both earned and possible points.
  const now = serverNow();
  let nextPublication = Infinity;
  const countedItems = (items.data ?? []).filter((item) => {
    if (item.kind !== "collect") return true;
    const publishAt = Date.parse(item.publish_at);
    if (!Number.isFinite(publishAt)) return false;
    if (publishAt <= now) return true;
    nextPublication = Math.min(nextPublication, publishAt);
    return false;
  });

  const { refetch } = statuses;
  useEffect(() => {
    if (!Number.isFinite(nextPublication)) return;
    // One wake-up per publication, including when the teacher leaves the sheet open.
    let timer: number;
    function refreshAtPublication() {
      const remaining = nextPublication - serverNow();
      if (remaining <= 0) void refetch();
      else timer = window.setTimeout(refreshAtPublication, Math.min(Math.ceil(remaining), 2_147_483_647));
    }
    refreshAtPublication();
    return () => window.clearTimeout(timer);
  }, [nextPublication, refetch]);

  const required = [items, scores, statuses, department, configs, topics].filter((q) => q.isEnabled);
  return {
    items: items.data ?? [],
    countedItems,
    itemScores: scores.data ?? [],
    resolvedStatuses: statuses.data ?? [],
    pct: resolveScorePct(assignment, department.data),
    practiceConfigs: configs.data ?? [],
    hiddenTopics: topics.data,
    pending: required.some((q) => q.isPending),
    refreshing: required.some((q) => q.isFetching),
    failed: required.filter((q) => q.isError),
  };
}

function AssignmentPanel({
  assignment,
  subject,
  classroomLabel,
  teacherName,
  siblings,
  describe,
  onSelect,
  gradeLevelId,
  departmentId,
  onBack,
}: {
  assignment: TeachingAssignment;
  subject: Subject | null;
  classroomLabel: string;
  teacherName: string | null;
  siblings: { id: string; label: string }[];
  describe: (m: { subject_id: string; classroom_id: string }) => { code: string; name: string; shade: string; room: string };
  onSelect: (id: string) => void;
  gradeLevelId: string | null;
  departmentId: string;
  onBack: () => void;
}) {
  const { data: roster = [], isLoading } = useClassroomRoster(assignment.classroom_id, assignment.academic_year);
  const graded = !isLoading && roster.length > 0 && subject?.grading_method !== "pass_fail";

  const gradebook = useGradebook(assignment, departmentId, graded);
  const ready = !gradebook.pending && gradebook.failed.length === 0;
  const canPrint = ready && !gradebook.refreshing;

  const [itemsOpen, setItemsOpen] = useState(false);
  const [tab, setTab] = useState<"score" | "collect" | "exam" | "practice" | "interview">("score");
  const [creating, setCreating] = useState(false);
  const [printing, setPrinting] = useState(false);
  const { data: link } = useScoreLink(assignment.id, assignment.plan_group_id);
  const linked = link?.mates ?? [];

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" className="ui-control-compact h-8 w-8 shrink-0 p-0 transition-transform duration-150 ease-out active:scale-[0.97]" onClick={onBack} aria-label="กลับ">
          <ChevronBack className={ICON} />
        </Button>
        <div className="min-w-0 flex-1">
          {linked.length === 0 ? (
            <>
              <p className="truncate text-sm font-semibold">
                {subject?.code ?? "—"} · {subject?.name_th ?? "—"}
              </p>
              <p className="text-xs text-muted-foreground">{classroomLabel}</p>
            </>
          ) : (
            <div className="flex flex-col gap-1.5">
              <Select
                className="ui-control-compact h-8 px-2.5 pr-7 text-[13px] sm:pr-8 w-auto max-w-full"
                aria-label="วิชาที่ผูกแผนกัน"
                value={assignment.id}
                onChange={(e) => onSelect(e.target.value)}
              >
                {[{ id: assignment.id, subject_id: assignment.subject_id, classroom_id: assignment.classroom_id }, ...linked].map((m) => {
                  const d = describe(m);
                  return (
                    <option key={m.id} value={m.id}>
                      {d.code} {d.name}
                    </option>
                  );
                })}
              </Select>
              {(link?.diverged ?? 0) > 0 && (
                <p className="text-xs text-amber-600">{link!.diverged} รายการแยกจากกัน (ห้องอื่นมีคะแนนแล้ว จึงไม่ได้ตามการแก้)</p>
              )}
            </div>
          )}
        </div>
        {graded && (
          <div className="flex basis-full items-center gap-2 sm:basis-auto">
            <Select
              className="ui-control-compact h-8 min-w-0 flex-1 px-2.5 pr-7 text-[13px] sm:w-auto sm:flex-none sm:min-w-[8rem]"
              value={tab}
              onChange={(e) => {
                setTab(e.target.value as "score" | "collect" | "exam" | "practice" | "interview");
                setCreating(false);
              }}
              aria-label="มุมมอง"
            >
              <option value="score">คะแนน</option>
              <option value="collect">ใบงาน</option>
              <option value="exam">การสอบ</option>
              <option value="practice">แบบฝึกหัด</option>
              <option value="interview">สอบสัมภาษณ์</option>
            </Select>
          <div className="ml-auto flex shrink-0 gap-2">
            {tab === "score" && (
              <Button variant="outline" size="sm" className="ui-control-compact h-8 w-8 shrink-0 p-0 transition-transform duration-150 ease-out active:scale-[0.97]" disabled={!canPrint} onClick={() => setPrinting(true)} aria-label="พิมพ์ใบคะแนน" title="พิมพ์ใบคะแนน">
                <PrintIcon className={ICON} />
              </Button>
            )}
            {tab === "score" ? (
              <Button
                variant={itemsOpen ? "default" : "outline"}
                size="sm"
                className="ui-control-compact h-8 w-8 shrink-0 p-0 transition-transform duration-150 ease-out active:scale-[0.97]"
                disabled={!ready}
                onClick={() => setItemsOpen(true)}
                aria-label="ตั้งค่าสัดส่วนคะแนน"
                title="ตั้งค่าสัดส่วนคะแนน"
              >
                <SettingsIcon className={ICON} />
              </Button>
            ) : tab === "practice" ? null : (
              <Button
                size="sm"
                className="ui-control-compact h-8 w-8 shrink-0 p-0 transition-transform duration-150 ease-out active:scale-[0.97]"
                disabled={!ready}
                onClick={() => setCreating(true)}
                aria-label={`สร้าง${tab === "exam" ? "การสอบ" : tab === "interview" ? "สอบสัมภาษณ์" : "ใบงาน"}ใหม่`}
                title={`สร้าง${tab === "exam" ? "การสอบ" : tab === "interview" ? "สอบสัมภาษณ์" : "ใบงาน"}ใหม่`}
              >
                <Plus className={ICON} />
              </Button>
            )}
          </div>
        </div>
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
      ) : gradebook.failed.length ? (
        <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 text-sm">
          โหลดข้อมูลคะแนนไม่ครบ กรุณาลองอีกครั้ง
          <Button size="sm" disabled={gradebook.refreshing} onClick={() => gradebook.failed.forEach((q) => void q.refetch())}>
            ลองใหม่
          </Button>
        </div>
      ) : gradebook.pending ? (
        <div role="status" className="flex flex-1 items-center justify-center gap-2 text-sm">
          <Spinner className="h-4 w-4" /> กำลังโหลดคะแนน
        </div>
      ) : (
        <GradedPanel
          assignment={assignment}
          roster={roster}
          gradebook={gradebook}
          tab={tab}
          itemsOpen={itemsOpen}
          onItemsOpenChange={setItemsOpen}
          creating={creating}
          onCreatingChange={setCreating}
          siblings={siblings}
          gradeLevelId={gradeLevelId}
          printing={printing && canPrint && tab === "score"}
          onPrintDone={() => setPrinting(false)}
          printInfo={{ subject: `${subject?.code ?? ""} ${subject?.name_th ?? ""}`.trim(), room: classroomLabel, teacher: teacherName }}
        />
      )}
    </div>
  );
}

// ---------------------------------------------------------------- pass/fail

function PassFailPanel({ assignment, roster }: { assignment: TeachingAssignment; roster: StudentListItem[] }) {
  const { data: scores = [] } = usePassFailScores(assignment.id);
  const setScore = useSetPassFailScore();
  return (
    <PassFailTable
      roster={roster}
      results={new Map(scores.map((s) => [s.student_id, s.passed]))}
      onSet={(student_id, passed) => setScore.mutate({ teaching_assignment_id: assignment.id, student_id, passed })}
    />
  );
}

/** สอบสัมภาษณ์ tab of a graded subject: named items, each with a pass/fail per student. A student without a pass on an item that has started gets ร (migration 0029). */
function InterviewPanel({
  assignmentId,
  roster,
  creating,
  onCreatingChange,
}: {
  assignmentId: string;
  roster: StudentListItem[];
  creating: boolean;
  onCreatingChange: (v: boolean) => void;
}) {
  const { data: items = [] } = useInterviewItems(assignmentId);
  const { data: results = [] } = useInterviewResults(items.map((i) => i.id));
  const del = useDeleteInterviewItem();
  const setResult = useSetInterviewResult();
  const [openId, setOpenId] = useState<string | null>(null);
  const [editing, setEditing] = useState<InterviewItem | null>(null);
  const open = items.find((i) => i.id === openId) ?? null;
  const marked = new Set(results.filter((r) => r.interview_item_id === openId).map((r) => r.student_id));
  const unmarked = roster.filter((s) => !marked.has(s.id));
  const remove = (i: InterviewItem) =>
    window.confirm(`ลบ "${i.label}"? ผลของนักเรียนในรายการนี้จะถูกลบด้วย`) && del.mutate(i.id, { onSuccess: () => setOpenId(null) });

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {items.length === 0 ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState title="ยังไม่มีรายการสอบสัมภาษณ์" description='กด "+" เพื่อสร้างรายการ เช่น ท่องตารางธาตุ' />
        </div>
      ) : (
        <div className="table-panel flex-1 rounded-none border-t border-border shadow-none">
          <div className="table-panel-scroll scrollbar-hidden">
            <table className="w-full min-w-[24rem] text-[13px]">
              <thead className="sticky top-0 z-10 text-left text-xs">
                <tr>
                  <th className="px-4 py-3">รายการ</th>
                  <th className="px-4 py-3">เริ่มนับ ร</th>
                  <th className="px-4 py-3">ผ่านแล้ว</th>
                  <th className="w-28 px-4 py-3" />
                </tr>
              </thead>
              <tbody>
                {items.map((i) => {
                  const passed = results.filter((r) => r.interview_item_id === i.id && r.passed).length;
                  return (
                    <tr key={i.id} onClick={() => setOpenId(i.id)} className="h-14 cursor-pointer border-t border-border first:border-t-0">
                      <td className="px-4 py-0 font-medium">{i.label}</td>
                      <td className="whitespace-nowrap px-4 py-0 text-muted-foreground">
                        {Date.parse(i.publish_at) > serverNow() ? fmtDate(i.publish_at) : "นับแล้ว"}
                      </td>
                      <td className="px-4 py-0">
                        <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums", passed === roster.length && roster.length > 0 ? "bg-success/15 text-success" : "bg-destructive/15 text-destructive")}>
                          {passed}/{roster.length}
                        </span>
                      </td>
                      <td className="px-4 py-0 text-right">
                        <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={(e) => { e.stopPropagation(); setEditing(i); }}>แก้ไข</Button>
                        <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={(e) => { e.stopPropagation(); remove(i); }}>ลบ</Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      <Sheet
        open={!!open}
        onOpenChange={(o) => !o && setOpenId(null)}
        title={open?.label ?? ""}
        wide
        bodyClassName="px-0 pt-0"
        headerClassName="[&>div]:min-h-10"
        footerClassName="pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        footer={
          open && (
            <div className="flex items-center justify-end gap-3">
              <Button
                variant="outline"
                size="sm"
                className="h-10 shrink-0"
                disabled={!unmarked.length || setResult.isPending}
                onClick={() => setResult.mutate(unmarked.map((s) => ({ interview_item_id: open.id, student_id: s.id, passed: true })))}
                title="ติ๊กผ่านให้นักเรียนที่ยังไม่มีผล (ไม่แก้ผลที่บันทึกไว้แล้ว)"
              >
                ผ่านทั้งหมด
              </Button>
              <Button variant="outline" size="sm" className="h-10 shrink-0" onClick={() => setEditing(open)}>แก้ไข</Button>
              <Button variant="ghost" size="sm" className="h-10 shrink-0 text-muted-foreground" onClick={() => remove(open)}>ลบ</Button>
            </div>
          )
        }
      >
        {open && (
          <PassFailTable
            roster={roster}
            results={new Map(results.filter((r) => r.interview_item_id === open.id).map((r) => [r.student_id, r.passed]))}
            onSet={(student_id, passed) => setResult.mutate({ interview_item_id: open.id, student_id, passed })}
          />
        )}
      </Sheet>
      <InterviewItemSheet
        key={editing?.id ?? (creating ? "new" : "closed")}
        open={creating || !!editing}
        item={editing}
        assignmentId={assignmentId}
        onClose={() => {
          setEditing(null);
          onCreatingChange(false);
        }}
        onSaved={(id) => setOpenId(id)}
      />
    </div>
  );
}

const toLocalInput = (iso: string) => {
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

function InterviewItemSheet({
  open,
  item,
  assignmentId,
  onClose,
  onSaved,
}: {
  open: boolean;
  item: InterviewItem | null;
  assignmentId: string;
  onClose: () => void;
  onSaved: (id: string | null) => void;
}) {
  const toast = useToast();
  const create = useCreateInterviewItem();
  const update = useUpdateInterviewItem();
  const [label, setLabel] = useState(item?.label ?? "");
  const [startAt, setStartAt] = useState(item ? toLocalInput(item.publish_at) : "");
  const saving = create.isPending || update.isPending;

  async function submit() {
    const publish_at = startAt ? new Date(startAt).toISOString() : undefined;
    try {
      if (item) await update.mutateAsync({ id: item.id, label: label.trim(), publish_at });
      else onSaved((await create.mutateAsync({ teaching_assignment_id: assignmentId, label: label.trim(), publish_at })).id);
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ", "error");
    }
  }

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()} title={item ? "แก้ไขสอบสัมภาษณ์" : "สร้างสอบสัมภาษณ์"}>
      <div className="space-y-2">
        <Field label="ชื่อรายการ">
          <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="เช่น ท่องตารางธาตุ" />
        </Field>
        <Field label="เริ่มนับ ร ตั้งแต่ (เว้นว่าง = ทันที)">
          <Input type="datetime-local" value={startAt} onChange={(e) => setStartAt(e.target.value)} />
        </Field>
        <p className="text-xs text-muted-foreground">นักเรียนที่ยังไม่ผ่านรายการนี้ (ไม่ผ่านหรือยังไม่สอบ) จะได้ ร จนกว่าจะผ่าน</p>
        <Button className="w-full" onClick={submit} disabled={!label.trim() || saving}>
          {saving ? <Spinner className="h-3 w-3" /> : item ? "บันทึก" : "สร้างรายการ"}
        </Button>
      </div>
    </Sheet>
  );
}

function PassFailTable({
  roster,
  results,
  onSet,
}: {
  roster: StudentListItem[];
  results: Map<string, boolean>;
  onSet: (studentId: string, passed: boolean) => void;
}) {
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
              const passed = results.get(s.id);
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
                          onClick={() => onSet(s.id, v)}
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
  gradebook,
  tab,
  itemsOpen,
  onItemsOpenChange,
  creating,
  onCreatingChange,
  siblings,
  gradeLevelId,
  printing,
  onPrintDone,
  printInfo,
}: {
  assignment: TeachingAssignment;
  roster: StudentListItem[];
  gradebook: ReturnType<typeof useGradebook>;
  printing: boolean;
  onPrintDone: () => void;
  printInfo: { subject: string; room: string; teacher: string | null };
  siblings: { id: string; label: string }[];
  gradeLevelId: string | null;
  tab: "score" | "collect" | "exam" | "practice" | "interview";
  itemsOpen: boolean;
  onItemsOpenChange: (v: boolean) => void;
  creating: boolean;
  onCreatingChange: (v: boolean) => void;
}) {
  const { items, countedItems, itemScores, resolvedStatuses, pct, practiceConfigs, hiddenTopics } = gradebook;
  const { data: schoolSettings } = useSchoolSettings();
  const [avatarStudent, setAvatarStudent] = useState<StudentListItem | null>(null);
  const [statusStudent, setStatusStudent] = useState<StudentListItem | null>(null);

  // With a practice budget, the shown topics average into one collect share (see weightedCollectScores).
  const practice = assignment.practice_budget
    ? {
        budget: assignment.practice_budget,
        all: new Set(practiceConfigs.map((c) => c.score_item_id)),
        shown: new Set(practiceConfigs.filter((c) => !(c.topic_id && hiddenTopics?.has(c.topic_id))).map((c) => c.score_item_id)),
      }
    : null;
  const statusByStudent = new Map(resolvedStatuses.map((g) => [g.student_id, g.status]));
  const manualByStudent = new Set(resolvedStatuses.filter((g) => g.is_manual).map((g) => g.student_id));

  // Calculate once per student for the mobile, desktop and print views.
  const byStudent = Map.groupBy(itemScores, (score) => score.student_id);
  const rows = roster.map((student) => {
    const scores = byStudent.get(student.id) ?? [];
    const collect = weightedCollectScores(countedItems, scores, student.id, pct?.collectPct ?? null, practice);
    const exam = weightedItemScores(items, scores, student.id, "exam", pct?.examPct ?? null);
    const total = Math.round((collect.score + exam.score) * 100) / 100;
    const grade = String(statusByStudent.get(student.id) ?? scoreToGrade(total));
    return { student, collect, exam, total, grade };
  });
  const maxes = rows[0] && { collect: rows[0].collect.max, exam: rows[0].exam.max };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      {printing && maxes && (
        <ScoreSheetPrint
          info={{ ...printInfo, year: assignment.academic_year, term: assignment.term, collectMax: maxes.collect, examMax: maxes.exam }}
          rows={rows.map(({ student, collect, exam, total, grade }) => ({
            code: student.student_code, name: `${student.prefix ?? ""}${student.first_name} ${student.last_name}`,
            collect: collect.score, exam: exam.score, total, grade,
          }))}
          onDone={onPrintDone}
        />
      )}
      {tab === "score" ? (
        <div className="flex min-h-0 flex-1 flex-col gap-2">
          <ul className="-mt-2 min-h-0 flex-1 space-y-2 overflow-y-auto px-0.5 pt-1 lg:hidden">
            {rows.map(({ student: s, collect, exam, total, grade }) => {
              return (
                <li key={s.id} className="rounded-xl border border-border bg-card p-3.5">
                  <div className="flex items-center gap-3">
                    <button type="button" onClick={() => setAvatarStudent(s)} className="tappable shrink-0" aria-label={`${s.first_name} ${s.last_name}`}>
                      <Avatar name={`${s.first_name} ${s.last_name}`} src={s.profile ? avatarUrl(s.profile) : null} className="h-11 w-11 text-sm" />
                    </button>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-semibold">{s.first_name} {s.last_name}</p>
                      <p className="font-mono text-xs tabular-nums text-muted-foreground">{s.student_code}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setStatusStudent(s)}
                      className={cn("tappable rounded-lg bg-muted px-3 py-1 text-base font-semibold", gradeColorClass(grade), manualByStudent.has(s.id) && "underline decoration-dotted underline-offset-2")}
                    >
                      {grade}
                    </button>
                  </div>
                  <dl className="mt-3 grid grid-cols-3 gap-2 text-center">
                    <div className="rounded-lg bg-muted/60 py-1.5">
                      <dt className="text-xs text-muted-foreground">เก็บ</dt>
                      <dd className="text-sm font-medium tabular-nums">{collect.score}</dd>
                    </div>
                    <div className="rounded-lg bg-muted/60 py-1.5">
                      <dt className="text-xs text-muted-foreground">สอบ</dt>
                      <dd className="text-sm font-medium tabular-nums">{exam.score}</dd>
                    </div>
                    <div className="rounded-lg bg-muted/60 py-1.5">
                      <dt className="text-xs text-muted-foreground">รวม</dt>
                      <dd className={cn("text-sm font-semibold tabular-nums", totalColorClass(schoolSettings, total, maxes ? maxes.collect + maxes.exam : 0))}>{total}</dd>
                    </div>
                  </dl>
                </li>
              );
            })}
          </ul>
          <div className="table-panel hidden flex-1 rounded-none shadow-none lg:flex">
            <div className="table-panel-scroll scrollbar-hidden">
              <table className="w-full min-w-[36rem] text-[13px]">
                <thead className="sticky top-0 z-10 text-left text-xs !shadow-none">
                  <tr>
                    <th className="!bg-muted !text-foreground font-semibold px-4 py-3">รหัสนักเรียน</th>
                    <th className="!bg-muted !text-foreground font-semibold px-4 py-3">รายชื่อ</th>
                    <th className="!bg-muted !text-foreground font-semibold px-4 py-3 text-right">เก็บ</th>
                    <th className="!bg-muted !text-foreground font-semibold px-4 py-3 text-right">สอบ</th>
                    <th className="!bg-muted !text-foreground font-semibold px-4 py-3 text-right">รวม</th>
                    <th className="!bg-muted !text-foreground font-semibold px-4 py-3 text-center">เกรด</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ student: s, collect, exam, total, grade }) => {
                    return (
                      <tr key={s.id} className="h-14 even:bg-muted/50">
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
                        </td>
                        <td className="px-4 py-0 text-right">
                          {exam.score}
                        </td>
                        <td className={cn("px-4 py-0 text-right font-semibold", totalColorClass(schoolSettings, total, maxes ? maxes.collect + maxes.exam : 0))}>{total}</td>
                        <td className="px-4 py-0 text-center">
                          <button
                            type="button"
                            onClick={() => setStatusStudent(s)}
                            className={cn(
                              "tappable rounded px-2 py-0.5 font-semibold hover:bg-muted",
                              gradeColorClass(grade),
                              manualByStudent.has(s.id) && "underline decoration-dotted underline-offset-2",
                            )}
                          >
                            {grade}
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
      ) : tab === "interview" ? (
        <InterviewPanel assignmentId={assignment.id} roster={roster} creating={creating} onCreatingChange={onCreatingChange} />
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
      <FormSection>
        {/* each row is wrapped to one fixed height, so the Field rows and the switch row line up */}
        <div className="flex h-10 items-center">
          <Field label="เก็บ (%)">
            <Input type="number" inputMode="decimal" placeholder="ค่าแผนก" value={collectCustom} onChange={(e) => setCollectCustom(e.target.value)} />
          </Field>
        </div>
        <div className="flex h-10 items-center">
          <Field label="สอบ (%)">
            <Input type="number" inputMode="decimal" placeholder="ค่าแผนก" value={examCustom} onChange={(e) => setExamCustom(e.target.value)} />
          </Field>
        </div>
        <div className="flex h-10 items-center justify-between gap-4 text-sm">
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
  roster: StudentListItem[];
}) {
  const create = useCreateScoreItem();
  const del = useDeleteScoreItem();
  const [gradingItem, setGradingItem] = useState<ScoreItem | null>(null);
  const [section, setSection] = useState<"ratio" | "collect" | "exam">("ratio");
  const { data: practiceConfigs = [] } = useAssignmentPracticeConfigs(assignment.id);
  const practiceOf = new Map(practiceConfigs.map((c) => [c.score_item_id, { lesson: c.lesson, topic: c.title }]));
  const practiceItemIds = new Set(practiceConfigs.map((c) => c.score_item_id));
  const sumOf = (kind: ScoreItemKind) =>
    items.filter((i) => i.kind === kind && !(assignment.practice_budget && practiceItemIds.has(i.id))).reduce((n, i) => n + i.max_score, 0) + (kind === "collect" ? (assignment.practice_budget ?? 0) : 0);
  // the tab itself says whether that kind's items add up to its share (amber when they do not)
  const tabs = [
    { key: "ratio", label: "สัดส่วน", hint: pct ? `${pct.collectPct}/${pct.examPct}` : "ค่าแผนก", off: false },
    { key: "collect", label: "คะแนนเก็บ", hint: `${sumOf("collect")}${pct ? `/${pct.collectPct}` : ""}`, off: pct !== null && sumOf("collect") !== pct.collectPct },
    { key: "exam", label: "คะแนนสอบ", hint: `${sumOf("exam")}${pct ? `/${pct.examPct}` : ""}`, off: pct !== null && sumOf("exam") !== pct.examPct },
  ] as const;

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()} title="จัดการรายการคะแนน" side="left">
      <div role="tablist" aria-label="ส่วนของการตั้งค่า" className="-mt-1 mb-4 flex w-full border-b border-border">
        {tabs.map((t) => (
          <button
            key={t.key}
            type="button"
            role="tab"
            aria-selected={section === t.key}
            onClick={() => setSection(t.key)}
            className={cn(
              "-mb-px flex flex-1 flex-col items-center gap-0.5 border-b-2 px-2 py-2 text-sm font-medium whitespace-nowrap",
              section === t.key ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            <span>{t.label}</span>
            <span className={cn("text-[11px] font-normal tabular-nums", t.off ? "text-warning" : "text-muted-foreground")}>{t.hint}</span>
          </button>
        ))}
      </div>
      <div role="tabpanel" className="space-y-4">
        {section === "ratio" ? (
          <ScoreRatioFields assignment={assignment} />
        ) : section === "collect" ? (
          <ItemKindSection
            kind="collect"
            practiceOf={practiceOf}
            items={items.filter((i) => i.kind === "collect")}
            targetMax={pct?.collectPct ?? null}
            allowMultiple
            assignmentId={assignment.id}
            onCreate={(draft) => create.mutate(draft)}
            onDelete={(id) => del.mutate(id)}
            onGrade={setGradingItem}
          />
        ) : (
          <ItemKindSection
            kind="exam"
            items={items.filter((i) => i.kind === "exam")}
            targetMax={pct?.examPct ?? null}
            allowMultiple={assignment.split_exam_items}
            assignmentId={assignment.id}
            onCreate={(draft) => create.mutate(draft)}
            onDelete={(id) => del.mutate(id)}
            onGrade={setGradingItem}
          />
        )}
      </div>

      <SubmissionsSheet item={gradingItem} roster={roster} onClose={() => setGradingItem(null)} />
    </Sheet>
  );
}

function ItemKindSection({
  practiceOf,
  kind,
  items,
  targetMax,
  allowMultiple,
  assignmentId,
  onCreate,
  onDelete,
  onGrade,
}: {
  practiceOf?: Map<string, { lesson: string | null; topic: string | null }>;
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
  const canAdd = kind !== "collect" && (allowMultiple || items.length === 0); // เก็บ items come from the ใบงาน / แบบฝึกหัด that create them

  function add() {
    const n = Number(maxScore);
    if (!label.trim() || !n) return;
    onCreate({ teaching_assignment_id: assignmentId, kind, label: label.trim(), max_score: n });
    setLabel("");
    setMaxScore("");
  }

  const over = targetMax !== null && sum !== targetMax;
  const fill = targetMax ? Math.min(100, (sum / targetMax) * 100) : 0;
  return (
    <div className="space-y-2">
      {items.map((i) => (
        <ItemRow key={i.id} item={i} practice={practiceOf?.get(i.id)} onDelete={() => onDelete(i.id)} onGrade={() => onGrade(i)} />
      ))}
      {items.length === 0 && <p className="rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">ยังไม่มีรายการ</p>}
      {canAdd && (
        <div className="flex items-center gap-2 rounded-xl border border-dashed border-border p-3">
          <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="ชื่อรายการ" className="min-w-0 flex-1" />
          <Input type="number" min="1" inputMode="numeric" value={maxScore} onChange={(e) => setMaxScore(e.target.value)} placeholder="เต็ม" className="w-20 shrink-0" />
          <Button size="icon" className="shrink-0" onClick={add} disabled={!label.trim() || !maxScore} aria-label="เพิ่มรายการ">
            <Plus className="h-3 w-3" />
          </Button>
        </div>
      )}
      <div className="rounded-xl bg-muted p-3">
        <div className="flex items-baseline justify-between text-xs tabular-nums">
          <span className="text-muted-foreground">รวมคะแนนเต็ม</span>
          <span className={cn("text-base font-semibold", over ? "text-warning" : "text-foreground")}>
            {sum}
            {targetMax !== null && <span className="text-xs font-normal text-muted-foreground"> / {targetMax}</span>}
          </span>
        </div>
        {targetMax !== null && (
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-border" role="progressbar" aria-valuemin={0} aria-valuemax={targetMax} aria-valuenow={sum} aria-label="รวมคะแนนเต็มเทียบสัดส่วน">
            <div className={cn("h-full rounded-full", over ? "bg-warning" : "bg-success")} style={{ width: `${fill}%` }} />
          </div>
        )}
      </div>
    </div>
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
  const posted = items.filter((i) => i.kind === kind && i.description !== null); // description (even "") marks a posted item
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
          <>
          <ul className="grid min-h-0 flex-1 content-start gap-2 overflow-y-auto pt-1 md:hidden">
            {entries.map(({ item, exam }) =>
              item ? (
                <li key={item.id}>
                  <div onClick={() => setGradingItem(item)} className="cursor-pointer rounded-xl border border-border bg-card p-3.5 text-xs hover:bg-muted active:bg-muted">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-sm font-medium">{item.label}</div>
                        <div className="tabular-nums text-muted-foreground">{item.due_date ? fmtDate(item.due_date) : "—"}</div>
                      </div>
                      <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={(e) => { e.stopPropagation(); del.mutate(item.id); }}>
                        ลบ
                      </Button>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">{item.requires_submission ? "ส่งออนไลน์" : "บันทึกเอง"}</span>
                      <span className="rounded-full bg-success/15 px-2 py-0.5 text-[11px] font-medium text-success">นับ</span>
                      <span className="ml-auto tabular-nums text-muted-foreground">เต็ม {item.max_score}</span>
                    </div>
                  </div>
                </li>
              ) : (
                <li key={exam!.id}>
                  <OnlineExamCard
                    session={exam!}
                    max={exams?.maxBySession.get(exam!.id) ?? 0}
                    submitted={new Set((exams?.attempts ?? []).filter((a) => a.session_id === exam!.id && (a.is_manual || a.status === "submitted")).map((a) => a.student_id)).size}
                    total={roster.length}
                    onOpen={() => setViewingExam(exam!)}
                  />
                </li>
              ),
            )}
          </ul>
          <div className="table-panel hidden flex-1 rounded-none border-t border-border shadow-none md:flex">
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
          </>
        ) : (
        <div className="table-panel flex-1 rounded-none shadow-none">
          <div className="table-panel-scroll scrollbar-hidden">
            <table className="w-full min-w-[36rem] text-[13px]">
              <thead className="sticky top-0 z-10 text-left text-xs !shadow-none">
                <tr>
                  <th className="!bg-muted !text-foreground font-semibold px-4 py-3">ชื่อ / รายละเอียด</th>
                  <th className="!bg-muted !text-foreground font-semibold px-4 py-3">กำหนดส่ง</th>
                  <th className="!bg-muted !text-foreground font-semibold px-4 py-3">ส่งออนไลน์</th>
                  <th className="!bg-muted w-24 px-4 py-3" />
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

function OnlineExamCard({ session, max, submitted, total, onOpen }: { session: ExamSession; max: number; submitted: number; total: number; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="block w-full rounded-xl border border-border bg-card p-3.5 text-left text-xs hover:bg-muted active:bg-muted">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          {session.opens_at ? (
            <>
              <div className="text-sm font-medium">{new Date(session.opens_at).toLocaleDateString("th-TH", { dateStyle: "medium" })}</div>
              <div className="tabular-nums text-muted-foreground">{fmtTime(session.opens_at)}–{fmtTime(session.closes_at!)} น.</div>
            </>
          ) : (
            <span className="text-muted-foreground">ยังไม่กำหนด</span>
          )}
        </div>
        <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums", submitted > 0 ? "bg-success/15 text-success" : "bg-destructive/15 text-destructive")}>
          {submitted}/{total}
        </span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {session.exam_type ? (
          <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium", kindTone(session.exam_type))}>{session.exam_type}</span>
        ) : (
          <span className="text-muted-foreground">{session.title}</span>
        )}
        {session.round && <span className={cn("rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums", roundTone(session.round))}>{session.round}</span>}
        <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">ออนไลน์</span>
        {session.sync_to_gradebook ? (
          <span className="rounded-full bg-success/15 px-2 py-0.5 text-[11px] font-medium text-success">นับ</span>
        ) : (
          <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-muted-foreground">ไม่นับ</span>
        )}
        <span className="ml-auto tabular-nums text-muted-foreground">เต็ม {max}</span>
      </div>
    </button>
  );
}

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
    <tr onClick={onGrade} className="h-14 cursor-pointer even:bg-muted/50 hover:bg-muted active:bg-muted">
      <td className="px-4 py-2">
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
      <td className="px-4 py-2 whitespace-nowrap">{item.due_date ?? "—"}</td>
      <td className="px-4 py-2">{item.requires_submission ? "ใช่" : "ไม่ใช่"}</td>
      <td className="px-4 py-2 text-right">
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
    if (!label.trim() || maxScore === "" || !(n >= 0)) return;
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
        description: description.trim(), // never null: a non-null description is what makes it a posted ใบงาน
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
      footer={
        <div className="flex gap-2">
          <Button type="button" variant="outline" className="flex-1" onClick={close}>
            ยกเลิก
          </Button>
          <Button className="flex-1" onClick={submit} disabled={!label.trim() || !maxScore || saving}>
            {saving ? <Spinner className="h-3 w-3" /> : kind === "exam" ? "สร้างการสอบ" : "สร้างใบงาน"}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <FormSection>
        <Field label="ชื่อรายการ">
          <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="เช่น ใบงานที่ 1" />
        </Field>
        <Field label="คะแนนเต็ม">
          <Input type="number" min="0" inputMode="decimal" value={maxScore} onChange={(e) => setMaxScore(e.target.value)} />
        </Field>
        <Field label="คำอธิบายงาน (ไม่บังคับ)">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="รายละเอียดงาน" />
        </Field>
        <Field label="กำหนดส่ง (ถ้ามี)">
          <Input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
        </Field>
        <Field label="เวลาโพสต์">
          <Select value={scheduled ? "scheduled" : "now"} onChange={(e) => setScheduled(e.target.value === "scheduled")}>
            <option value="now">ทันที</option>
            <option value="scheduled">ตั้งเวลา</option>
          </Select>
        </Field>
        {scheduled && (
          <Field label="วันเวลาที่จะโพสต์">
            <Input type="datetime-local" value={publishAt} onChange={(e) => setPublishAt(e.target.value)} />
          </Field>
        )}
        </FormSection>
        <div className="flex items-center justify-between gap-3 px-0.5 text-sm">
          <span>ต้องให้นักเรียนส่งออนไลน์</span>
          <Switch size="sm" checked={requiresSubmission} onChange={setRequiresSubmission} label="ต้องให้นักเรียนส่งออนไลน์" />
        </div>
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
      </div>
    </Sheet>
  );
}

function ItemRow({ item, practice: practiceInfo, onDelete, onGrade }: { item: ScoreItem; practice?: { lesson: string | null; topic: string | null }; onDelete: () => void; onGrade: () => void }) {
  const { data: attachments = [] } = useAssignmentAttachments(item.description !== null ? item.id : null);
  const deleteAttachment = useDeleteAssignmentAttachment();
  // an exam's column is titled "สอบกลางภาค ครั้งที่ 1 <subjects> <room>": the sheet only needs the type and the round
  const m = item.kind === "exam" ? /^(.*?)\s*ครั้งที่\s*(\d+)/.exec(item.label) : null;
  const exam = m?.[1]?.trim() ? { type: m[1].trim(), round: m[2] } : null;
  // a collect item is either a แบบฝึกหัด (its label carries the prefix) or a posted ใบงาน (has a description); the badge shows which
  const practice = item.kind === "collect" && item.label.startsWith("แบบฝึกหัด: ");
  const kindBadge = practice ? "แบบฝึกหัด" : item.kind === "collect" && item.description !== null ? "ใบงาน" : null;
  const name = practice ? item.label.slice("แบบฝึกหัด: ".length) : item.label;

  async function openAttachment(path: string) {
    try {
      window.open(await signedAssignmentAttachmentUrl(path), "_blank");
    } catch {
      /* best-effort — ignore */
    }
  }

  // one hue per kind of item, same tinted style as the room / level badges
  const badge = "rounded-md px-2 py-0.5 text-xs font-medium";
  const tone = (t: string) => ({
    emerald: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
    sky: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
    violet: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
    rose: "bg-rose-500/15 text-rose-700 dark:text-rose-300",
    amber: "bg-amber-500/15 text-amber-800 dark:text-amber-300",
  })[t];
  const examTone = tone(exam?.type.includes("ปลายภาค") ? "rose" : exam?.type.includes("กลางภาค") ? "violet" : "amber");
  return (
    <div className="rounded-xl border border-border bg-card p-3">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {exam ? (
              <>
                <span className={cn(badge, examTone)}>{exam.type}</span>
                {exam.round && <span className={cn(badge, tone("amber"))}>ครั้งที่ {exam.round}</span>}
              </>
            ) : kindBadge ? (
              <span className={cn(badge, tone(practice ? "emerald" : "sky"))}>{kindBadge}</span>
            ) : null}
          </div>
          {!exam && practiceInfo?.lesson ? (
            <div className="space-y-0.5 text-sm leading-snug">
              <p><span className="text-muted-foreground">บทเรียน </span><span className="font-medium">{practiceInfo.lesson}</span></p>
              <p><span className="text-muted-foreground">หัวข้อ </span><span className="font-medium">{practiceInfo.topic ?? name}</span></p>
            </div>
          ) : (
            !exam && <p className="text-sm font-medium leading-snug">{name}</p>
          )}
          {item.description && (
            <p className="text-xs text-muted-foreground">
              งานที่โพสต์{item.due_date ? ` · กำหนดส่ง ${item.due_date}` : ""}
              {item.requires_submission ? " · ต้องส่งออนไลน์" : ""}
            </p>
          )}
        </div>
        <div className="shrink-0 text-right leading-tight">
          <p className="text-lg font-semibold tabular-nums">{item.max_score}</p>
          <p className="text-[11px] text-muted-foreground">คะแนนเต็ม</p>
        </div>
      </div>
      {attachments.length > 0 && (
        <ul className="mt-2 space-y-0.5 text-xs">
          {attachments.map((a) => (
            <li key={a.id} className="flex items-center gap-1">
              <button type="button" className="text-primary underline" onClick={() => openAttachment(a.storage_path)}>
                {a.file_name}
              </button>
              <button type="button" className="text-muted-foreground" aria-label="ลบไฟล์แนบ" onClick={() => deleteAttachment.mutate(a)}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-1 flex items-center justify-end gap-1">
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
  roster: StudentListItem[];
  onClose: () => void;
}) {
  const { data: submissions = [] } = useAssignmentSubmissions(item?.id ?? null);
  const [openStudent, setOpenStudent] = useState<Student | null>(null);
  const byStudent = new Map(submissions.map((s) => [s.student_id, s]));

  return (
    <Sheet open={item !== null} onOpenChange={(o) => !o && onClose()} title="งานที่ส่ง" description={item?.label}>
      {item && (
        <>
          <ul className="divide-y divide-border text-xs">
            {roster.map((s) => {
              const submission = byStudent.get(s.id) ?? null;
              return (
                <li key={s.id} className="flex items-center justify-between gap-2 px-2 py-1.5">
                  <span className="flex min-w-0 items-center gap-3">
                    <Avatar name={`${s.first_name} ${s.last_name}`} src={s.profile ? avatarUrl(s.profile) : null} className="h-9 w-9 shrink-0 text-xs" />
                    <span className="truncate">
                      {s.first_name} {s.last_name}
                    </span>
                  </span>
                  <div className="flex shrink-0 items-center gap-2">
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
  if (!student) return null;
  const save = (status: GradeStatusCode | null) =>
    setStatus.mutate({ teaching_assignment_id: assignmentId, student_id: student.id, status });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm" onClick={() => { if (setStatus.isError) setStatus.reset(); onClose(); }}>
      <div
        role="dialog"
        aria-label="สถานะเกรด"
        className="glass-sidebar flex w-full max-w-xs flex-col gap-3 rounded-2xl bg-white/[0.85] p-4 dark:bg-white/[0.06]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="font-heading text-sm font-semibold">
          {student.first_name} {student.last_name}
        </div>
        <p aria-live="polite" className="text-xs text-muted-foreground">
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
                disabled={setStatus.isPending}
                onClick={() => save(code)}
              >
                {code}
              </Button>
            ))}
            <Button
              variant="ghost"
              size="sm"
              disabled={!isManual || setStatus.isPending}
              onClick={() => save(null)}
            >
              ล้าง
            </Button>
          </div>
        </Field>
        {setStatus.isError && setStatus.variables.student_id === student.id && (
          <p role="alert" className="text-xs text-destructive">บันทึกสถานะไม่สำเร็จ กรุณาลองใหม่</p>
        )}
      </div>
    </div>
  );
}
