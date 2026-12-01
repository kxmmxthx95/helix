import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/auth/AuthProvider";
import { Modal } from "@/components/Modal";
import { Sheet } from "@/components/Sheet";
import { Avatar, Button, Card, EmptyState, Field, FormSection, Input, Select, Skeleton, Spinner } from "@/components/ui";
import { useToast } from "@/components/Toast";
import { assignmentStatus, useMyAssignments, useMyItemScores, useMySubmissions } from "@/hooks/useAssignments";
import { summarizeAttendance, useAttendanceRange, useMyChildren } from "@/hooks/useAttendance";
import { STARTING_SCORE, summarizeBehaviorScore, useBehaviorRecords } from "@/hooks/useBehaviorRecords";
import { BookIcon, BuildingIcon, CheckboxIcon, ChevronBack, ChevronForward, DocumentTextIcon, LinkIcon, PrintIcon, Search, SettingsOutlineIcon, SquareIcon, TrashIcon, UploadOutlineIcon, X } from "@/components/icons";
import { DOC_ACCEPT, findOrCreateDocLesson, useDeleteDocFile, useUploadDocFile } from "@/hooks/useDocuments";
import { useAddPrintRequest, usePrintRequests } from "@/hooks/useDocPrint";
import { openDocFile, useLinkPlanLessonFile, useUnlinkPlanLessonFile } from "@/hooks/usePlan";
import { DocPicker } from "@/routes/CurriculumMap";
import { useQueryClient } from "@tanstack/react-query";
import { useSubjectColors } from "@/hooks/useSubjectColors";
import type { OverviewLesson, OverviewTeacher } from "@/hooks/useDeptClassroomOverview";
import { useAcademicEvents, useActiveTerm, useCurrentTerm } from "@/hooks/useAcademicTerms";
import {
  useDeptClassroomOverview,
  hiddenSubjectKey,
  useHiddenOverviewSubjects,
  useSetHiddenOverviewSubjects,
} from "@/hooks/useDeptClassroomOverview";
import { useLeaveTypes } from "@/hooks/useLeave";
import { useClockIn, useClockOut, useMyTimeClock } from "@/hooks/useTimeClock";
import {
  useCancelStudentLeaveRequest,
  useRequestStudentLeave,
  useStudentLeaveRequests,
} from "@/hooks/useStudentLeave";
import { useSchoolSettings } from "@/hooks/useSettings";
import {
  profileFullName,
  type AttendanceStatus,
  type StudentLeaveStatus,
  type Student,
} from "@/lib/database.types";
import { useDepartments, useRoleSubtitle } from "@/hooks/useProfiles";
import { gradeShortLabel, levelTone } from "@/lib/gradeLevels";
import { avatarUrl } from "@/hooks/useAvatar";
import { cn, leaveClosedForToday, todayIso } from "@/lib/utils";
import { STATUS_LABEL } from "@/routes/Attendance";
import { bangkokTime } from "@/routes/TimeTracking";
import { dayCount } from "@/routes/NewLeaveSheet";
import { TeacherHome } from "@/routes/TeacherHome";
import { closingEvent } from "@/lib/planSlots";

const LEAVE_STATUS_LABEL: Record<StudentLeaveStatus, string> = {
  pending: "รออนุมัติ",
  approved: "อนุมัติแล้ว",
  rejected: "ไม่อนุมัติ",
  cancelled: "ยกเลิกแล้ว",
};

const LEAVE_STATUS_STYLE: Record<StudentLeaveStatus, string> = {
  pending: "bg-warning/15 text-warning",
  approved: "bg-success/15 text-success",
  rejected: "bg-destructive/15 text-destructive",
  cancelled: "bg-muted text-muted-foreground",
};

const STATUS_ORDER: AttendanceStatus[] = ["present", "late", "absent", "leave"];
/** ISO yyyy-mm-dd → "14 ต.ค." (parsed and formatted in UTC so the day never shifts). */
const leaveDate = (iso: string) =>
  new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));

const pad = (n: number) => String(n).padStart(2, "0");

/** Calendar parts of the Thailand day, so month and year ranges roll over at Bangkok midnight. */
function bangkokYearMonth() {
  const [year = 0, month = 1] = todayIso().split("-").map(Number);
  return { year, month };
}

export function currentMonthRange() {
  const { year, month } = bangkokYearMonth();
  // Day 0 of next month = last day of this one; getUTCDate avoids the local-midnight-to-UTC day shift.
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return { start: `${year}-${pad(month)}-01`, end: `${year}-${pad(month)}-${pad(lastDay)}` };
}

/** Thai school year runs 1 May – 30 April. */
export function currentAcademicYearRange() {
  const { year, month } = bangkokYearMonth();
  const startYear = month >= 5 ? year : year - 1;
  return { start: `${startYear}-05-01`, end: `${startYear + 1}-04-30` };
}

function greeting() {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: "Asia/Bangkok" }).format(new Date())) % 24;
  if (hour < 12) return "สวัสดีตอนเช้า";
  if (hour < 17) return "สวัสดีตอนบ่าย";
  return "สวัสดีตอนเย็น";
}

export function Dashboard() {
  const { profile, myStudent } = useAuth();
  const roleSubtitle = useRoleSubtitle(profile?.id, profile?.roles ?? []);
  const isParent = profile?.roles.includes("parent") ?? false;
  const { data: children = [] } = useMyChildren(isParent ? (profile?.id ?? null) : null);
  const { data: schoolSettings } = useSchoolSettings();
  const students = [...(myStudent ? [myStudent] : []), ...children];
  const isTeacher = profile?.roles.includes("teacher") ?? false;
  const isDeptOverview = profile?.roles.some((r) => r === "dept_director" || r === "super_admin") ?? false;
  const showClockWidget =
    !!profile && profile.roles.some((r) => schoolSettings?.time_tracking_roles.includes(r));

  if (profile && isTeacher && !isDeptOverview) return <TeacherHome me={profile} />;

  return (
    <div className={cn("space-y-6", !isDeptOverview && "mx-auto max-w-xl")}>
      {!isDeptOverview && !isTeacher && (
        <div>
          <h1 className="font-heading text-lg font-semibold leading-snug">
            {greeting()}{profile && `, ${profileFullName(profile)}`}
          </h1>
          {profile && <p className="text-xs leading-snug text-muted-foreground">{roleSubtitle}</p>}
        </div>
      )}

      {showClockWidget && profile && (
        <Card>
          <QuickClockSection profileId={profile.id} departmentId={profile.department_id} />
        </Card>
      )}

      {profile && isDeptOverview && (
        <DeptClassroomSection
          profileId={profile.id}
          departmentId={profile.department_id}
          pickDepartment={profile.roles.includes("super_admin")}
        />
      )}

      {profile &&
        students.map((st) => (
          <Card key={`leave-${st.id}`}>
            <StudentLeaveSection student={st} submittedBy={profile.id} />
          </Card>
        ))}
      {students.map((st) => (
        <Card key={`assignments-${st.id}`}>
          <AssignmentSummarySection student={st} />
        </Card>
      ))}
      {students.map((st) => (
        <Card key={`attendance-${st.id}`}>
          <AttendanceSummarySection student={st} />
        </Card>
      ))}
      {students.map((st) => (
        <Card key={`behavior-${st.id}`}>
          <BehaviorScoreSection student={st} showName={st.id !== myStudent?.id} />
        </Card>
      ))}
    </div>
  );
}

const SECTION_TITLE = "font-ui text-xs font-medium text-muted-foreground";

/** Shown when a query failed and there is no cached data — never render that as "empty" or zero. */
export function LoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="mt-1 flex items-center justify-between gap-2">
      <p className="text-sm text-destructive">โหลดข้อมูลไม่สำเร็จ</p>
      <Button size="sm" variant="outline" onClick={onRetry}>
        ลองใหม่
      </Button>
    </div>
  );
}

function SeeAll({ to }: { to: string }) {
  const navigate = useNavigate();
  return (
    <Button variant="ghost" size="sm" className="-mr-2 text-accent" onClick={() => navigate(to)}>
      ดูทั้งหมด
    </Button>
  );
}

/** Badge tint deepens with the count: low / mid / high by the two cut-offs. */
function countTone(n: number, [mid, high]: [number, number]): string {
  if (n >= high) return "bg-accent/35 text-foreground";
  if (n >= mid) return "bg-accent/20 text-foreground";
  return "bg-accent/10 text-foreground";
}
const LESSON_CUTS: [number, number] = [4, 6];
const TOPIC_CUTS: [number, number] = [11, 21];

/** Overlapping teacher photos (initials fallback) + names; wraps nothing, truncates long names. */
function TeacherStack({ teachers, className }: { teachers: OverviewTeacher[]; className?: string }) {
  const list = teachers.filter((t, i) => teachers.findIndex((x) => x.name === t.name) === i);
  if (list.length === 0) return <span className={cn("text-[13px] text-foreground/70", className)}>ไม่ระบุครู</span>;
  const shown = list.slice(0, 3);
  return (
    <div className={cn("flex min-w-0 items-center gap-2", className)}>
      <div className="flex shrink-0 -space-x-1.5">
        {shown.map((t) => (
          <Avatar key={t.name} name={t.name} src={avatarUrl(t)} className="h-6 w-6 text-[9px] ring-2 ring-card" />
        ))}
        {list.length > shown.length && (
          <span className="flex h-6 w-6 items-center justify-center rounded-full bg-secondary text-[10px] font-medium text-muted-foreground ring-2 ring-card">
            +{list.length - shown.length}
          </span>
        )}
      </div>
      <span className="min-w-0 truncate text-[13px] font-medium text-foreground" title={list.map((t) => t.name).join(", ")}>
        {list.map((t) => t.name).join(", ")}
      </span>
    </div>
  );
}

/** role="dept_director" (own department) / "super_admin" (picks one) — ห้อง → วิชา → บทเรียน/หัวข้อย่อย of the latest term. */
function DeptClassroomSection({
  profileId,
  departmentId,
  pickDepartment,
}: {
  profileId: string;
  departmentId: string | null;
  pickDepartment: boolean;
}) {
  const { data: departments = [] } = useDepartments();
  const [picked, setPicked] = useState("");
  const deptId = (pickDepartment ? picked || departments[0]?.id : departmentId) ?? null;
  const { data: term, isLoading: termLoading } = useCurrentTerm(deptId);
  // teaching_assignments.term is only set for SEC (migration 0017).
  const isSec = departments.find((d) => d.id === deptId)?.code === "SEC";
  const { data: allRooms = [], isLoading, isError, refetch } = useDeptClassroomOverview(
    deptId,
    term?.academicYear ?? null,
    isSec ? (term?.term ?? null) : null,
  );
  const { data: hiddenIds = [] } = useHiddenOverviewSubjects(profileId);
  const [settingsRoomId, setSettingsRoomId] = useState("");
  const rooms = allRooms.map((r) => ({ ...r, subjects: r.subjects.filter((s) => !hiddenIds.includes(hiddenSubjectKey(r.id, s.id))) }));
  const [roomId, setRoomId] = useState("");
  const settingsRoom = allRooms.find((r) => r.id === settingsRoomId);
  const open = rooms.find((r) => r.id === roomId);
  const [subjectId, setSubjectId] = useState("");
  const openSubject = open?.subjects.find((x) => x.id === subjectId);
  const colors = useSubjectColors([]); // hue from กลุ่มสาระ only
  const subjectTile = (areaId: string | null) => (
    <div className={cn("flex h-12 w-12 shrink-0 items-center justify-center rounded-xl", colors.shade(areaId))}>
      <BookIcon className="h-6 w-6" />
    </div>
  );
  const loading = termLoading || isLoading;

  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        {!open && !loading && rooms.length > 0 && (
          <div className="min-w-0">
            <h2 className="text-lg font-semibold">ห้องเรียน</h2>
          </div>
        )}
        {open && (
          <Button size="sm" variant="ghost" onClick={() => (openSubject ? setSubjectId("") : setRoomId(""))}>
            <ChevronForward className="h-3 w-3 rotate-180" /> {openSubject ? open.name : "ห้องเรียนทั้งหมด"}
          </Button>
        )}
        <div className="ml-auto flex items-center gap-2">
          {pickDepartment && (
            <Select
              aria-label="แผนก"
              className="w-auto"
              value={deptId ?? ""}
              onChange={(e) => {
                setPicked(e.target.value);
                setRoomId("");
              }}
            >
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </Select>
          )}
        </div>
      </div>
      {loading && <Skeleton className="h-10 w-full" />}
      {isError && <LoadError onRetry={() => void refetch()} />}
      {!loading && !isError && rooms.length === 0 && (
        <EmptyState
          className="min-h-[60vh]"
          icon={BuildingIcon}
          title="ยังไม่มีห้องเรียน"
          description={pickDepartment ? "แผนกนี้ยังไม่มีห้องเรียนที่มีรายวิชาในเทอมล่าสุด ลองเลือกแผนกอื่น" : "ยังไม่มีห้องเรียนที่มีรายวิชาในเทอมล่าสุด"}
        />
      )}
      {open ? (
        <div className="space-y-3">
          {openSubject ? (
            <>
              <div className="flex items-center gap-4 rounded-xl bg-card p-4 shadow-card">
                {subjectTile(openSubject.areaId)}
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-xs tabular-nums text-muted-foreground">{openSubject.code}</div>
                  <h3 className="text-lg font-semibold leading-snug">{openSubject.name}</h3>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-muted-foreground">
                    <TeacherStack teachers={openSubject.teacherList} />
                    <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium tabular-nums", countTone(openSubject.lessons.length, LESSON_CUTS))}>
                      {openSubject.lessons.length} บท
                    </span>
                    <span
                      className={cn(
                        "rounded-full px-2.5 py-0.5 text-xs font-medium tabular-nums",
                        countTone(openSubject.lessons.reduce((n, l) => n + l.topics.length, 0), TOPIC_CUTS),
                      )}
                    >
                      {openSubject.lessons.reduce((n, l) => n + l.topics.length, 0)} หัวข้อ
                    </span>
                  </div>
                </div>
              </div>
              {openSubject.lessons.length === 0 ? (
                <p className="text-sm text-muted-foreground">ยังไม่มีบทเรียนในผังการเรียน</p>
              ) : (
                <ol className="space-y-2">
                  {openSubject.lessons.map((l, i) => (
                    <li
                      key={l.id}
                      className={cn(
                        "flex gap-3 rounded-xl bg-card p-4 shadow-card",
                        l.file && "ring-1 ring-inset ring-success/50",
                      )}
                    >
                      <span
                        className={cn(
                          "flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[13px] font-semibold tabular-nums",
                          l.file ? "bg-success/15 text-success" : "bg-secondary text-muted-foreground",
                        )}
                      >
                        {i + 1}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0 pt-0.5">
                            <div className="text-[15px] font-semibold leading-snug">{l.name}</div>
                            <div className="text-xs text-muted-foreground">
                              {l.topics.length} หัวข้อ{l.file ? " · แนบเอกสารแล้ว" : ""}
                            </div>
                          </div>
                          <LessonDocActions
                            lesson={l}
                            profileId={profileId}
                            subjectId={openSubject.id}
                            gradeLevelId={open.gradeLevelId}
                          />
                        </div>
                        {l.topics.length > 0 && (
                          <ul className="mt-3 grid gap-x-6 gap-y-1.5 border-t border-border pt-3 text-[13px] text-muted-foreground sm:grid-cols-2 xl:grid-cols-3">
                            {l.topics.map((t) => (
                              <li key={t.id} className="flex min-w-0 items-baseline gap-2">
                                <span className="size-1 shrink-0 translate-y-[-2px] rounded-full bg-muted-foreground/60" />
                                <span className="min-w-0">{t.name}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </li>
                  ))}
                </ol>
              )}
            </>
          ) : (
            <>
              <div className="min-w-0">
                <h3 className="text-lg font-semibold">{open.name}</h3>
                <p className="text-[13px] text-muted-foreground">{open.subjects.length} รายวิชาในเทอมล่าสุด</p>
              </div>
              {open.subjects.length === 0 && <p className="text-sm text-muted-foreground">ไม่มีวิชาที่แสดง</p>}
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {open.subjects.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => setSubjectId(s.id)}
                    className="tappable flex min-w-0 flex-col gap-4 rounded-xl bg-card p-4 text-left shadow-card transition-shadow hover:shadow-float focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground"
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <div className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-lg", colors.shade(s.areaId))}>
                        <BookIcon className="h-5 w-5" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="font-mono text-xs tabular-nums text-muted-foreground">{s.code}</div>
                        <div className="line-clamp-2 text-[15px] font-semibold leading-snug text-foreground">{s.name}</div>
                      </div>
                    </div>
                    <TeacherStack teachers={s.teacherList} />
                    <div className="mt-auto flex items-center justify-between gap-2 border-t border-border pt-3 text-xs">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className={cn("rounded-full px-2.5 py-0.5 font-medium tabular-nums", countTone(s.lessons.length, LESSON_CUTS))}>
                          {s.lessons.length} บท
                        </span>
                        <span
                          className={cn(
                            "rounded-full px-2.5 py-0.5 font-medium tabular-nums",
                            countTone(s.lessons.reduce((n, l) => n + l.topics.length, 0), TOPIC_CUTS),
                          )}
                        >
                          {s.lessons.reduce((n, l) => n + l.topics.length, 0)} หัวข้อ
                        </span>
                      </span>
                      <ChevronForward className="h-3.5 w-3.5 shrink-0 text-accent" />
                    </div>
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {rooms.map((room) => {
            const lessons = room.subjects.flatMap((s) => s.lessons);
            return (
              <div
                key={room.id}
                className="relative flex flex-col rounded-xl bg-card shadow-card transition-shadow hover:shadow-float"
              >
                <button
                  type="button"
                  onClick={() => {
                    setRoomId(room.id);
                    setSubjectId("");
                  }}
                  className="tappable flex h-full w-full min-w-0 flex-col gap-4 rounded-xl p-4 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground"
                >
                  <div className="flex min-w-0 items-center gap-3 pr-9">
                    <div className={cn("flex h-10 w-10 shrink-0 items-center justify-center rounded-lg", levelTone(room.name))}>
                      <BuildingIcon className="h-5 w-5" />
                    </div>
                    <div className="min-w-0 flex-1 truncate text-base font-semibold text-foreground" title={room.name}>
                      {room.name}
                    </div>
                  </div>
                  <dl className="grid grid-cols-3 gap-2 rounded-lg bg-muted px-3 py-2.5">
                    {[
                      ["วิชา", room.subjects.length],
                      ["บท", lessons.length],
                      ["หัวข้อ", lessons.reduce((n, l) => n + l.topics.length, 0)],
                    ].map(([label, n]) => (
                      <div key={label} className="min-w-0">
                        <dd className="text-xl font-semibold leading-tight tabular-nums text-foreground">{n}</dd>
                        <dt className="text-xs text-muted-foreground">{label}</dt>
                      </div>
                    ))}
                  </dl>
                  <span className="flex items-center justify-between text-[13px] font-medium text-accent">
                    ดูรายวิชา
                    <ChevronForward className="h-3.5 w-3.5" />
                  </span>
                </button>
                <Button
                  size="icon"
                  variant="ghost"
                  className="absolute right-2 top-2 text-muted-foreground"
                  aria-label={`ตั้งค่าวิชาที่จะแสดง ${room.name}`}
                  onClick={() => setSettingsRoomId(room.id)}
                >
                  <SettingsOutlineIcon className="h-3.5 w-3.5" />
                </Button>
              </div>
            );
          })}
        </div>
      )}
      <VisibleSubjectsSheet
        open={!!settingsRoom}
        onClose={() => setSettingsRoomId("")}
        profileId={profileId}
        roomName={settingsRoom?.name ?? ""}
        classroomId={settingsRoom?.id ?? ""}
        // This room's subjects only. One entry per name: a room can hold two subject rows with the same name.
        groups={[
          ...(settingsRoom?.subjects ?? []).reduce((m, s) => {
            const g = m.get(s.name) ?? { name: s.name, code: s.code, areaId: s.areaId, ids: new Set<string>(), grades: new Set([settingsRoom!.gradeCode]) };
            g.ids.add(s.id);
            return m.set(s.name, g);
          }, new Map<string, SubjectGroup>()).values(),
        ]}
        hiddenIds={hiddenIds}
      />
    </section>
  );
}

/** Teaching-document actions on a lesson card: open, queue for printing, link existing documents, upload a new one. */
function LessonDocActions({
  lesson,
  profileId,
  subjectId,
  gradeLevelId,
}: {
  lesson: OverviewLesson;
  profileId: string;
  subjectId: string;
  gradeLevelId: string;
}) {
  const [picking, setPicking] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const link = useLinkPlanLessonFile();
  const unlink = useUnlinkPlanLessonFile();
  const deleteFile = useDeleteDocFile();
  const qc = useQueryClient();
  const toast = useToast();
  const refresh = () => qc.invalidateQueries({ queryKey: ["dept_classroom_overview"] });

  // Close the document menu on an outside click or Esc.
  useEffect(() => {
    if (!menuOpen) return;
    const away = (e: MouseEvent) => !menuRef.current?.contains(e.target as Node) && setMenuOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setMenuOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [menuOpen]);
  const iconButton = (label: string, onClick: () => void, icon: React.ReactNode, aria?: React.AriaAttributes & { "aria-haspopup"?: "menu" }) => (
    <Button size="icon" variant="ghost" className="-my-1.5 shrink-0" aria-label={label} onClick={onClick} {...aria}>
      {icon}
    </Button>
  );

  return (
    <div className="-mr-2 flex shrink-0 items-center">
      {lesson.file && (
        <div ref={menuRef} className="relative">
          {iconButton(
            `เอกสารการสอน ${lesson.file.name}`,
            () => setMenuOpen((v) => !v),
            <DocumentTextIcon className="h-4 w-4" />,
            { "aria-haspopup": "menu", "aria-expanded": menuOpen },
          )}
          {menuOpen && (
            <div
              role="menu"
              className="absolute right-0 top-full z-20 mt-1 w-44 overflow-hidden rounded-xl border border-card-border bg-card py-1 text-sm shadow-lg"
            >
              <button
                type="button"
                role="menuitem"
                className="flex w-full items-center gap-2 px-3 py-2 text-left hover:bg-muted"
                onClick={async () => {
                  setMenuOpen(false);
                  if (!(await openDocFile(lesson.file!.path))) toast("เปิดเอกสารไม่สำเร็จ", "error");
                }}
              >
                <DocumentTextIcon className="h-4 w-4" /> ดูเอกสาร
              </button>
              <button
                type="button"
                role="menuitem"
                className="flex w-full items-center gap-2 px-3 py-2 text-left text-destructive hover:bg-muted"
                onClick={() => {
                  setMenuOpen(false);
                  if (!confirm(`เอาเอกสาร "${lesson.file!.name}" ออกจากบทเรียนนี้? (ไฟล์ยังอยู่ในระบบเอกสาร)`)) return;
                  unlink.mutate(lesson.file!.linkId, {
                    onSuccess: () => {
                      void refresh();
                      toast("เอาเอกสารออกแล้ว");
                    },
                    onError: () => toast("เอาเอกสารออกไม่สำเร็จ", "error"),
                  });
                }}
              >
                <TrashIcon className="h-4 w-4" /> ลบเอกสาร
              </button>
            </div>
          )}
        </div>
      )}
      {lesson.file && iconButton(`ส่ง ${lesson.file.name} เข้ารายการพิมพ์`, () => setPrinting(true), <PrintIcon className="h-4 w-4" />)}
      {iconButton(`เชื่อมต่อเอกสารกับบทเรียน ${lesson.name}`, () => setPicking(true), <LinkIcon className="h-4 w-4" />)}
      {iconButton(`อัปโหลดเอกสารของบทเรียน ${lesson.name}`, () => setUploading(true), <UploadOutlineIcon className="h-4 w-4" />)}

      {printing && lesson.file && <PrintDialog file={lesson.file} onClose={() => setPrinting(false)} />}
      <DocPicker
        open={picking}
        onClose={() => setPicking(false)}
        title={lesson.name}
        files={lesson.files}
        // Only your own uploads can be deleted for good (the DB also lets subject writers; this is a UI guard).
        canDelete={(c) => c.uploadedBy === profileId}
        onDelete={async (c) => {
          try {
            await deleteFile.mutateAsync({ id: c.id, file_path: c.filePath });
            await Promise.all(
              [["plan"], ["dept_classroom_overview"], ["doc_print_requests"]].map((queryKey) => qc.invalidateQueries({ queryKey })),
            );
            toast("ลบไฟล์แล้ว");
            return true;
          } catch {
            toast("ลบไฟล์ไม่สำเร็จ", "error");
            return false;
          }
        }}
        onApply={async (add, remove) => {
          try {
            await Promise.all([
              ...add.map((doc_file_id) => link.mutateAsync({ lesson_id: lesson.id, doc_file_id })),
              ...remove.map((linkId) => unlink.mutateAsync(linkId)),
            ]);
            await refresh();
            return true;
          } catch {
            toast("บันทึกเอกสารไม่สำเร็จ", "error");
            return false;
          }
        }}
      />
      {uploading && (
        <UploadDialog
          lesson={lesson}
          profileId={profileId}
          subjectId={subjectId}
          gradeLevelId={gradeLevelId}
          onClose={() => setUploading(false)}
          onDone={refresh}
        />
      )}
    </div>
  );
}

function PrintDialog({ file, onClose }: { file: { id: string; name: string }; onClose: () => void }) {
  const [copies, setCopies] = useState("1");
  const [note, setNote] = useState("");
  const { data: requests = [] } = usePrintRequests();
  const add = useAddPrintRequest();
  const toast = useToast();
  const queued = requests.some((r) => r.doc_file_id === file.id && r.status === "pending");
  const n = Number(copies);
  const valid = Number.isInteger(n) && n >= 1 && n <= 999;

  return (
    <Modal
      open
      onOpenChange={(o) => !o && onClose()}
      title="ส่งเข้ารายการพิมพ์"
      description={file.name}
      footer={
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" onClick={onClose}>
            ยกเลิก
          </Button>
          <Button
            className="flex-1"
            disabled={queued || !valid || add.isPending}
            onClick={() =>
              add.mutate(
                { doc_file_id: file.id, copies: n, note: note.trim() || null },
                {
                  onSuccess: () => {
                    toast("ส่งเข้ารายการพิมพ์แล้ว");
                    onClose();
                  },
                  onError: () => toast("ส่งเข้ารายการพิมพ์ไม่สำเร็จ", "error"),
                },
              )
            }
          >
            {add.isPending ? <Spinner className="h-3 w-3" /> : queued ? "อยู่ในคิวพิมพ์แล้ว" : "ส่งเข้าคิว"}
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Field label="จำนวนชุด">
          <Input type="number" min={1} max={999} value={copies} onChange={(e) => setCopies(e.target.value)} />
        </Field>
        <Field label="หมายเหตุ">
          <Input value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="เช่น พิมพ์สองหน้า" />
        </Field>
      </div>
    </Modal>
  );
}

function UploadDialog({
  lesson,
  profileId,
  subjectId,
  gradeLevelId,
  onClose,
  onDone,
}: {
  lesson: OverviewLesson;
  profileId: string;
  subjectId: string;
  gradeLevelId: string;
  onClose: () => void;
  onDone: () => unknown;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const upload = useUploadDocFile();
  const link = useLinkPlanLessonFile();
  const toast = useToast();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!file || !title.trim()) return;
    setProgress(0);
    try {
      // The file hangs under the เอกสาร lesson with the same name, created on first use; then it is linked to the plan lesson.
      const lessonId = await findOrCreateDocLesson(subjectId, gradeLevelId, lesson.name);
      const docFileId = await upload.mutateAsync({
        file,
        lessonId,
        title: title.trim(),
        description: null,
        uploadedBy: profileId,
        onProgress: setProgress,
      });
      await link.mutateAsync({ lesson_id: lesson.id, doc_file_id: docFileId });
      await onDone();
      toast("อัปโหลดและเชื่อมเอกสารแล้ว");
      onClose();
    } catch (err) {
      toast(err instanceof Error ? err.message : "อัปโหลดไม่สำเร็จ", "error");
      setProgress(null);
    }
  }

  return (
    <Modal
      open
      onOpenChange={(o) => !o && progress === null && onClose()}
      title="อัปโหลดเอกสาร"
      description={`เชื่อมกับบทเรียน "${lesson.name}"`}
      footer={
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" disabled={progress !== null} onClick={onClose}>
            ยกเลิก
          </Button>
          <Button type="submit" form="dept-doc-upload" className="flex-1" disabled={!file || !title.trim() || progress !== null}>
            {progress !== null ? <Spinner className="h-3 w-3" /> : "อัปโหลด"}
          </Button>
        </div>
      }
    >
      <form id="dept-doc-upload" className="space-y-4" onSubmit={submit}>
        <Field label="ไฟล์">
          <label className="flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-input px-3 py-6 text-center transition-colors hover:bg-muted/50 focus-within:border-ring">
            <UploadOutlineIcon className="h-6 w-6 text-muted-foreground" />
            <span className="max-w-full truncate text-sm font-medium">{file ? file.name : "เลือกไฟล์"}</span>
            <span className="text-xs text-muted-foreground">PDF, Word, PowerPoint, Excel หรือรูปภาพ ไม่เกิน 30 MB</span>
            <input
              type="file"
              accept={DOC_ACCEPT}
              className="sr-only"
              onChange={(e) => {
                const f = e.target.files?.[0] ?? null;
                setFile(f);
                if (f && !title) setTitle(f.name.replace(/\.[^.]+$/, ""));
              }}
            />
          </label>
        </Field>
        <Field label="ชื่อเอกสาร">
          <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
        </Field>
        {progress !== null && <p className="text-xs text-muted-foreground">กำลังอัปโหลด {progress}%</p>}
      </form>
    </Modal>
  );
}

type SubjectGroup = { name: string; code: string; areaId: string | null; ids: Set<string>; grades: Set<string> };
type ShownFilter = "all" | "on" | "off";

/** Choose which subjects the overview shows (ticked = shown); same drawer shape as ติดแท็กรายวิชา in CurriculumMap. */
function VisibleSubjectsSheet({
  open,
  onClose,
  profileId,
  roomName,
  classroomId,
  groups,
  hiddenIds,
}: {
  open: boolean;
  onClose: () => void;
  profileId: string;
  roomName: string;
  classroomId: string;
  groups: SubjectGroup[];
  hiddenIds: string[];
}) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ShownFilter>("all");
  const [shownNames, setShownNames] = useState<Set<string>>(new Set());
  const save = useSetHiddenOverviewSubjects(profileId);
  const toast = useToast();
  const colors = useSubjectColors([]); // hue from กลุ่มสาระ only
  // A name counts as hidden when any of its subject rows is hidden.
  const isShown = (g: SubjectGroup) => ![...g.ids].some((id) => hiddenIds.includes(hiddenSubjectKey(classroomId, id)));

  // Start from the saved state each time the drawer opens.
  useEffect(() => {
    if (open) setShownNames(new Set(groups.filter(isShown).map((g) => g.name)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-seed on open only, not on every refetch
  }, [open]);

  const q = search.trim().toLowerCase();
  const shown = groups
    .filter((g) => !q || g.name.toLowerCase().includes(q))
    .filter((g) => filter === "all" || (filter === "on") === shownNames.has(g.name));
  const chips: [ShownFilter, string, number][] = [
    ["all", "ทั้งหมด", groups.length],
    ["on", "แสดงอยู่", groups.filter((g) => shownNames.has(g.name)).length],
    ["off", "ซ่อนอยู่", groups.filter((g) => !shownNames.has(g.name)).length],
  ];
  const changed = groups.some((g) => shownNames.has(g.name) !== isShown(g));

  function toggle(name: string) {
    setShownNames((prev) => {
      const next = new Set(prev);
      if (!next.delete(name)) next.add(name);
      return next;
    });
  }

  function apply() {
    const hide = new Set<string>();
    const show = new Set<string>();
    for (const g of groups) {
      if (shownNames.has(g.name) === isShown(g)) continue;
      g.ids.forEach((id) => (shownNames.has(g.name) ? show : hide).add(id));
    }
    save.mutate(
      { classroomId, hide: [...hide], show: [...show] },
      { onSuccess: onClose, onError: () => toast("บันทึกไม่สำเร็จ", "error") },
    );
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          setSearch("");
          setFilter("all");
          onClose();
        }
      }}
      title="วิชาที่จะแสดง"
      description={`วิชาของ ${roomName} ในเทอมล่าสุด · การซ่อนมีผลเฉพาะห้องนี้ (เฉพาะคุณ)`}
      footer={
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs text-muted-foreground">
            แสดง {shownNames.size} จาก {groups.length} วิชา
          </p>
          {shownNames.size < groups.length && (
            <button
              type="button"
              onClick={() => setShownNames(new Set(groups.map((g) => g.name)))}
              className="text-xs text-accent hover:underline"
            >
              แสดงทั้งหมด
            </button>
          )}
          <div className="ml-auto flex gap-2">
            <Button variant="outline" onClick={onClose}>
              ยกเลิก
            </Button>
            <Button onClick={apply} disabled={!changed || save.isPending}>
              {save.isPending ? <Spinner className="h-3 w-3" /> : "บันทึก"}
            </Button>
          </div>
        </div>
      }
    >
      <div className="space-y-3">
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            className="pl-9"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ค้นหาชื่อวิชา..."
            aria-label="ค้นหารายวิชา"
          />
        </div>
        <div className="scrollbar-hidden -mx-1 flex gap-2 overflow-x-auto px-1 py-1">
          {chips.map(([key, label, n]) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={cn(
                "shrink-0 rounded-full border px-3.5 py-1.5 text-xs transition-colors",
                filter === key
                  ? "border-accent bg-accent/10 font-medium text-accent"
                  : "border-transparent bg-muted text-muted-foreground hover:text-foreground",
              )}
            >
              {label} ({n})
            </button>
          ))}
        </div>
        <ul className="space-y-2">
          {shown.map((g) => {
            const checked = shownNames.has(g.name);
            const grades = [...g.grades].sort();
            return (
              <li key={g.name}>
                <button
                  type="button"
                  onClick={() => toggle(g.name)}
                  aria-pressed={checked}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-xl border p-3 text-left transition-colors",
                    checked ? "border-accent/50 bg-accent/5" : "border-border hover:bg-muted/50",
                  )}
                >
                  {checked ? (
                    <CheckboxIcon className="h-5 w-5 shrink-0 text-accent" />
                  ) : (
                    <SquareIcon className="h-5 w-5 shrink-0 text-muted-foreground" />
                  )}
                  <span className={cn("flex h-11 w-11 shrink-0 items-center justify-center rounded-xl", colors.shade(g.areaId))}>
                    <BookIcon className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1 font-sarabun leading-tight">
                    <p className="truncate text-xs text-muted-foreground">{g.code}</p>
                    <p className="truncate text-sm font-medium text-foreground">{g.name}</p>
                    <p className="truncate text-xs text-muted-foreground">{grades.map(gradeShortLabel).join(" · ")}</p>
                  </div>
                </button>
              </li>
            );
          })}
          {shown.length === 0 && (
            <li className="py-8 text-center text-sm text-muted-foreground">ไม่พบรายวิชาที่ตรงเงื่อนไข</li>
          )}
        </ul>
      </div>
    </Sheet>
  );
}

/** Quick access to the full workspace at /time-tracking (history, ขอออกนอกโรงเรียน, approvals). */
export function QuickClockSection({ profileId, departmentId }: { profileId: string; departmentId: string | null }) {
  const toast = useToast();
  const date = todayIso();
  const { data: record, isLoading, isError, refetch } = useMyTimeClock(profileId, date);
  const clockIn = useClockIn();
  const clockOut = useClockOut();

  function onClockIn() {
    clockIn.mutate(
      { profileId, departmentId, date },
      {
        onSuccess: () => toast("บันทึกเวลาเข้างานสำเร็จ"),
        onError: (err) => toast(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ", "error"),
      },
    );
  }

  function onClockOut() {
    clockOut.mutate(
      { profileId, departmentId, date },
      {
        onSuccess: () => toast("บันทึกเวลาออกงานสำเร็จ"),
        onError: (err) => toast(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ", "error"),
      },
    );
  }

  return (
    <section>
      <h2 className={SECTION_TITLE}>เวลาทำงานวันนี้</h2>
      {isLoading ? (
        <div role="status" aria-label="กำลังโหลดเวลาทำงาน">
          <Skeleton className="mt-1 h-4 w-56" />
        </div>
      ) : isError && record === undefined ? (
        <LoadError onRetry={() => void refetch()} />
      ) : (
        <p className="mt-1 text-sm">
          {record?.clock_in_time ? (
            <>
              เข้างานเวลา <strong className="font-semibold">{bangkokTime(record.clock_in_time)}</strong>
              {record.clock_out_time && (
                <>
                  {" "}
                  ออกงานเวลา <strong className="font-semibold">{bangkokTime(record.clock_out_time)}</strong>
                </>
              )}
            </>
          ) : (
            "ยังไม่ได้บันทึกเวลาเข้างาน"
          )}
        </p>
      )}
      <div className="mt-2 flex items-center gap-2">
        <Button
          size="sm"
          disabled={isLoading || (isError && record === undefined) || !!record?.clock_in_time || clockIn.isPending}
          onClick={onClockIn}
        >
          {clockIn.isPending ? <Spinner className="h-3.5 w-3.5" /> : "เข้างาน"}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={isLoading || !record?.clock_in_time || !!record?.clock_out_time || clockOut.isPending}
          onClick={onClockOut}
        >
          {clockOut.isPending ? <Spinner className="h-3.5 w-3.5" /> : "ออกงาน"}
        </Button>
        <div className="ml-auto">
          <SeeAll to="/time-tracking" />
        </div>
      </div>
    </section>
  );
}

/** role="student"/"parent" only — full to-do list + submit flow lives at /assignments. */
export function AssignmentSummarySection({ student }: { student: Student }) {
  const itemsQuery = useMyAssignments(student.id);
  const scoresQuery = useMyItemScores(student.id);
  const submissionsQuery = useMySubmissions(student.id);
  const items = itemsQuery.data ?? [];
  const scores = scoresQuery.data;
  const submissions = submissionsQuery.data;
  const isLoading = itemsQuery.isLoading;
  // Missing scores/submissions would make every item read as "ยังไม่ส่ง", so any of the three failing is a failure.
  const failed =
    (itemsQuery.isError && !itemsQuery.data) ||
    (scoresQuery.isError && !scoresQuery.data) ||
    (submissionsQuery.isError && !submissionsQuery.data);
  const retry = () => {
    void itemsQuery.refetch();
    void scoresQuery.refetch();
    void submissionsQuery.refetch();
  };

  const counts = { missing: 0, submitted: 0, late: 0, graded: 0 };
  for (const item of items) {
    counts[assignmentStatus(item, submissions?.get(item.id) ?? null, scores?.has(item.id) ?? false)]++;
  }

  return (
    <section>
      <div className="flex items-center justify-between">
        <h2 className={SECTION_TITLE}>
          งานของ {student.first_name} {student.last_name}
        </h2>
        <SeeAll to="/assignments" />
      </div>
      {isLoading ? (
        <div role="status" aria-label="กำลังโหลดงาน">
          <Skeleton className="mt-1 h-4 w-48" />
        </div>
      ) : failed ? (
        <LoadError onRetry={retry} />
      ) : items.length === 0 ? (
        <p className="mt-1 text-sm text-muted-foreground">ยังไม่มีงาน</p>
      ) : (
        <p className="mt-1 text-sm">
          <strong className="font-semibold">{counts.missing + counts.late}</strong> ยังไม่ส่ง ·{" "}
          <strong className="font-semibold">{counts.submitted}</strong> ส่งแล้ว ·{" "}
          <strong className="font-semibold">{counts.graded}</strong> ตรวจแล้ว
        </p>
      )}
    </section>
  );
}

/** role="student"/"parent" only — teacher/admin get the full check-in workspace at /attendance instead. */
export const STATUS_CELL: Record<AttendanceStatus, string> = {
  present: "bg-green-500 text-white",
  late: "bg-yellow-400 text-black",
  absent: "bg-red-500 text-white",
  leave: "bg-gray-400 text-white",
};
const WEEKDAYS = ["อา", "จ", "อ", "พ", "พฤ", "ศ", "ส"];

type AcademicEventRow = NonNullable<ReturnType<typeof useAcademicEvents>["data"]>[number];
type MonthSource = {
  data?: { date: string; status: AttendanceStatus | null }[];
  isLoading: boolean;
  isError: boolean;
  refetch: () => unknown;
};

export function AttendanceSummarySection({ student }: { student: Student }) {
  return (
    <AttendanceMonthView
      departmentId={student.department_id}
      useRecords={(startDate, endDate) => useAttendanceRange({ studentId: student.id, startDate, endDate })}
      holiday={(iso, events) =>
        closingEvent(iso, events.filter((e) => e.departmentIds.length === 0 || e.departmentIds.includes(student.department_id)))?.name ?? null
      }
    />
  );
}

/** Month calendar + status counts. Shared by the student attendance panel and the staff clock stats sheet. */
export function AttendanceMonthView({
  departmentId,
  useRecords,
  holiday,
}: {
  departmentId: string | null;
  useRecords: (startDate: string, endDate: string) => MonthSource;
  /** Name of the closure covering `iso` for this audience, else null. */
  holiday: (iso: string, events: AcademicEventRow[]) => string | null;
}) {
  // Months are browsable within the department's active term; without term dates only the current month shows.
  const { data: term } = useActiveTerm(departmentId);
  const thisMonth = currentMonthRange().start.slice(0, 7);
  const bounds = term?.start_date && term.end_date ? [term.start_date.slice(0, 7), term.end_date.slice(0, 7)] : null;
  const [picked, setPicked] = useState<string | null>(null);
  const want = picked ?? thisMonth;
  const ym = bounds ? (want < bounds[0]! ? bounds[0]! : want > bounds[1]! ? bounds[1]! : want) : thisMonth;
  const [year = 0, month = 1] = ym.split("-").map(Number);
  const shift = (d: number) => setPicked(new Date(Date.UTC(year, month - 1 + d, 1)).toISOString().slice(0, 7));
  const start = `${ym}-01`;
  const end = `${ym}-${pad(new Date(Date.UTC(year, month, 0)).getUTCDate())}`;
  const { data, isLoading, isError, refetch } = useRecords(start, end);
  const { data: events = [] } = useAcademicEvents();
  // Outside the active term (ปิดเทอม) counts as closed too.
  const closedOn = (iso: string): { name: string } | undefined => {
    if (term?.start_date && term.end_date && (iso < term.start_date || iso > term.end_date)) return { name: "ปิดเทอม" };
    const name = holiday(iso, events);
    return name ? { name } : undefined;
  };
  // Holiday wins over a stray record: not shown, not counted. Pending (null) rows aren't a status yet.
  const records = (data ?? []).filter((r): r is typeof r & { status: AttendanceStatus } => !!r.status && !closedOn(r.date));
  const counts = summarizeAttendance(records);
  const byDate = new Map(records.map((r) => [r.date, r.status]));
  const offset = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const days = Number(end.slice(8));

  return (
    <section>
      <div className="flex items-center justify-between">
        <button
          type="button"
          aria-label="เดือนก่อนหน้า"
          disabled={!bounds || ym <= bounds[0]!}
          onClick={() => shift(-1)}
          className="flex h-9 w-9 items-center justify-center rounded-full bg-muted/60 disabled:opacity-30"
        >
          <ChevronBack className="h-4 w-4" />
        </button>
        <span className="text-sm font-semibold">
          {new Intl.DateTimeFormat("th-TH", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(year, month - 1, 1)))}
        </span>
        <button
          type="button"
          aria-label="เดือนถัดไป"
          disabled={!bounds || ym >= bounds[1]!}
          onClick={() => shift(1)}
          className="flex h-9 w-9 items-center justify-center rounded-full bg-muted/60 disabled:opacity-30"
        >
          <ChevronForward className="h-4 w-4" />
        </button>
      </div>
      {isLoading ? (
        <div role="status" aria-label="กำลังโหลดการมาเรียน">
          <Skeleton className="mt-1 h-4 w-40" />
        </div>
      ) : isError && !data ? (
        <LoadError onRetry={() => void refetch()} />
      ) : (
        <>
          <div className="mt-3 grid grid-cols-7 gap-1.5 text-center">
            {WEEKDAYS.map((w) => (
              <span key={w} className="text-[11px] font-medium text-muted-foreground">
                {w}
              </span>
            ))}
            {Array.from({ length: offset }, (_, i) => (
              <span key={`pad-${i}`} />
            ))}
            {Array.from({ length: days }, (_, i) => {
              const day = i + 1;
              const iso = `${start.slice(0, 8)}${pad(day)}`;
              const off = closedOn(iso);
              const st = off ? undefined : byDate.get(iso);
              return (
                <span
                  key={day}
                  title={off ? off.name : st ? STATUS_LABEL[st] : undefined}
                  aria-disabled={off ? true : undefined}
                  className={cn(
                    "flex aspect-square items-center justify-center rounded-xl text-sm tabular-nums",
                    off ? "cursor-not-allowed bg-muted/30 text-muted-foreground/50" : st ? cn("font-semibold", STATUS_CELL[st]) : "bg-muted/60 text-muted-foreground",
                  )}
                >
                  {off ? <X aria-label={`${day} ${off.name}`} className="h-5 w-5" /> : day}
                </span>
              );
            })}
          </div>
          <ul className="mt-4 grid grid-cols-4 gap-2">
            {STATUS_ORDER.map((st) => (
              <li key={st} className="flex flex-col items-center gap-0.5 rounded-2xl bg-muted/60 px-1 py-3">
                <span aria-hidden className={cn("h-2.5 w-2.5 rounded-full", STATUS_CELL[st].split(" ")[0])} />
                <strong className="font-heading text-2xl font-bold leading-8 tabular-nums">{counts[st]}</strong>
                <span className="text-xs text-muted-foreground">{STATUS_LABEL[st]}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** role="student"/"parent" only — teacher/admin get the roster workspace at /behavior instead. */
/** `showName` off for a student viewing their own score; parents keep it to tell children apart. */
export function BehaviorScoreSection({ student, showName = true }: { student: Student; showName?: boolean }) {
  const { start, end } = currentAcademicYearRange();
  const { data, isLoading, isError, refetch } = useBehaviorRecords({
    studentId: student.id,
    startDate: start,
    endDate: end,
  });
  const records = data ?? [];
  const score = summarizeBehaviorScore(records);
  const gained = records.reduce((n, r) => n + Math.max(r.points, 0), 0);
  const lost = records.reduce((n, r) => n + Math.min(r.points, 0), 0);
  const tone = score < STARTING_SCORE ? "text-destructive" : "text-success";
  const R = 52;
  const C = 2 * Math.PI * R;
  const ratio = Math.min(Math.max(score / STARTING_SCORE, 0), 1);

  return (
    <section>
      {showName && (
        <h2 className={SECTION_TITLE}>
          {student.first_name} {student.last_name}
        </h2>
      )}
      {isLoading ? (
        <div role="status" aria-label="กำลังโหลดคะแนนพฤติกรรม" className="mt-3 space-y-3">
          <Skeleton className="mx-auto h-36 w-36 rounded-full" />
          <Skeleton className="h-12 w-full rounded-2xl" />
        </div>
      ) : isError && !data ? (
        <LoadError onRetry={() => void refetch()} />
      ) : (
        <div className="mt-3 space-y-4">
          <div className="relative mx-auto h-36 w-36">
            <svg viewBox="0 0 120 120" className={cn("h-full w-full -rotate-90", tone)} aria-hidden>
              <circle cx="60" cy="60" r={R} fill="none" strokeWidth="10" className="stroke-muted" />
              <circle
                cx="60"
                cy="60"
                r={R}
                fill="none"
                strokeWidth="10"
                strokeLinecap="round"
                stroke="currentColor"
                strokeDasharray={C}
                strokeDashoffset={C * (1 - ratio)}
              />
            </svg>
            <div className="absolute inset-0 flex flex-col items-center justify-center">
              <strong className={cn("text-4xl font-bold tabular-nums leading-none", tone)}>{score}</strong>
              <span className="mt-1 text-xs text-muted-foreground">จาก {STARTING_SCORE} คะแนน</span>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="rounded-2xl bg-success/10 px-3 py-2.5 text-center">
              <p className="text-lg font-semibold tabular-nums text-success">+{gained}</p>
              <p className="text-xs text-muted-foreground">ได้เพิ่ม</p>
            </div>
            <div className="rounded-2xl bg-destructive/10 px-3 py-2.5 text-center">
              <p className="text-lg font-semibold tabular-nums text-destructive">−{Math.abs(lost)}</p>
              <p className="text-xs text-muted-foreground">ถูกหัก</p>
            </div>
          </div>

          {records.length === 0 ? (
            <p className="py-4 text-center text-xs text-muted-foreground">ยังไม่มีการบันทึก</p>
          ) : (
            <ul className="space-y-2">
              {records.map((r) => (
                <li key={r.id} className="flex items-center gap-3 rounded-2xl bg-muted/50 px-3 py-2.5">
                  <span
                    className={cn(
                      "flex h-9 min-w-11 shrink-0 items-center justify-center rounded-xl px-2 text-sm font-semibold tabular-nums",
                      r.points >= 0 ? "bg-success/15 text-success" : "bg-destructive/15 text-destructive",
                    )}
                  >
                    {r.points > 0 ? `+${r.points}` : r.points < 0 ? `−${Math.abs(r.points)}` : "0"}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{r.reason || "ไม่ระบุเหตุผล"}</span>
                    <span className="block text-xs text-muted-foreground">{leaveDate(r.date)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

/** role="student"/"parent" only — teacher/admin approve these at Attendance.tsx's "คำขอลา" view instead. */
export function StudentLeaveSection({ student, submittedBy, showName = true, onBehalf = false }: { student: Student; submittedBy: string; showName?: boolean; onBehalf?: boolean }) {
  const toast = useToast();
  const { data, isLoading, isError, refetch } = useStudentLeaveRequests(student.id);
  const requests = data ?? [];
  const request = useRequestStudentLeave();
  const cancel = useCancelStudentLeaveRequest();
  const [tab, setTab] = useState<"form" | "history">("form");
  const { data: types = [] } = useLeaveTypes();
  const [leaveTypeId, setLeaveTypeId] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [reason, setReason] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [attempted, setAttempted] = useState(false);
  const days = startDate && endDate ? dayCount(startDate, endDate) : 0;
  const selectedType = types.find((t) => t.id === leaveTypeId);
  const needsAttachment =
    !!selectedType?.requires_attachment_after_days && days > selectedType.requires_attachment_after_days && !file;
  const err = (bad: boolean, msg: string) => (attempted && bad ? msg : undefined);
  // Mirrors check_student_leave_cutoff() (0177/0178); teachers filing on behalf are exempt.
  const today = todayIso();
  const cutoffBlocked = !onBehalf && leaveClosedForToday() && !!startDate && !!endDate && startDate <= today && endDate >= today;

  function reset() {
    setLeaveTypeId("");
    setStartDate("");
    setEndDate("");
    setReason("");
    setFile(null);
    setAttempted(false);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const invalid = [!leaveTypeId, !startDate, !endDate || (!!startDate && endDate < startDate), !reason.trim(), needsAttachment, cutoffBlocked].filter(Boolean).length;
    if (invalid) {
      setAttempted(true);
      toast(`กรอกข้อมูลให้ถูกต้อง (${invalid} ช่อง)`, "error");
      return;
    }
    request.mutate(
      { studentId: student.id, submittedBy, leaveTypeId, startDate, endDate, reason: reason.trim(), file, onBehalf },
      {
        onSuccess: () => {
          toast(onBehalf ? "บันทึกการลาสำเร็จ" : "ส่งคำขอลาสำเร็จ");
          reset();
          setTab("history");
        },
        onError: (err) => toast(err instanceof Error ? err.message : "ส่งคำขอไม่สำเร็จ", "error"),
      },
    );
  }

  return (
    <section className="space-y-3">
      {showName && (
        <h2 className={SECTION_TITLE}>
          การลาของ {student.first_name} {student.last_name}
        </h2>
      )}

      <div className="flex w-full gap-0 border-b border-border" role="tablist">
        {(
          [
            ["form", "คำร้อง"],
            ["history", "ประวัติการลา"],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={cn(
              "-mb-px inline-flex h-9 min-w-0 flex-1 items-center justify-center border-b-2 px-3 text-sm font-medium transition-colors",
              tab === k ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {tab === "form" && (
        <form className="space-y-4" onSubmit={submit} noValidate>
          {!onBehalf && leaveClosedForToday() && (
            <p className={cn("px-1 text-xs", attempted && cutoffBlocked ? "text-destructive" : "text-muted-foreground")}>
              เลย 08:00 น. แล้ว ยื่นลาที่รวมวันนี้ไม่ได้ ติดต่อครูประจำชั้น หรือยื่นแยกเป็นช่วงก่อนวันนี้/ตั้งแต่พรุ่งนี้
            </p>
          )}
          <FormSection>
            <Field label="ประเภทการลา" required error={err(!leaveTypeId, "เลือกประเภทการลา")}>
              <Select value={leaveTypeId} onChange={(e) => setLeaveTypeId(e.target.value)} placeholder="เลือกประเภท">
                {types.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="วันเริ่ม" required error={err(!startDate, "เลือกวันเริ่ม")}>
              <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </Field>
            <Field label="วันสิ้นสุด" required error={err(!endDate, "เลือกวันสิ้นสุด") ?? err(!!startDate && !!endDate && endDate < startDate, "ต้องไม่ก่อนวันเริ่ม")}>
              <Input type="date" value={endDate} min={startDate || undefined} onChange={(e) => setEndDate(e.target.value)} />
            </Field>
            <div className="flex min-h-[3.25rem] items-center justify-between gap-4 text-sm leading-5">
              <span>รวม</span>
              <span className="text-muted-foreground">{days > 0 ? `${days} วัน` : "—"}</span>
            </div>
          </FormSection>
          <FormSection>
            <Field label="เหตุผล" required error={err(!reason.trim(), "กรอกเหตุผล")}>
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="เช่น ลาป่วย มีไข้" />
            </Field>
            <div className="flex min-h-[3.25rem] items-center justify-between gap-4 text-sm leading-5">
              <span>
                ไฟล์แนบ
                {selectedType?.requires_attachment_after_days ? <span className="text-destructive" aria-hidden> *</span> : null}
              </span>
              <input ref={fileRef} type="file" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              <button type="button" onClick={() => fileRef.current?.click()} className="min-w-0 truncate text-muted-foreground hover:text-foreground">
                {file ? file.name : "เลือกไฟล์"}
              </button>
            </div>
          </FormSection>
          {selectedType?.requires_attachment_after_days ? (
            <p className={cn("px-1 text-xs", attempted && needsAttachment ? "text-destructive" : "text-muted-foreground")}>
              ลาต่อเนื่องเกิน {selectedType.requires_attachment_after_days} วัน ต้องแนบเอกสารประกอบ
            </p>
          ) : null}
          <div className="flex gap-2">
            <Button type="button" variant="outline" className="flex-1" onClick={reset}>
              ยกเลิก
            </Button>
            <Button type="submit" className="flex-1" disabled={request.isPending}>
              {request.isPending ? <Spinner className="h-3 w-3" /> : onBehalf ? "บันทึกการลา" : "ส่งคำขอ"}
            </Button>
          </div>
        </form>
      )}

      {tab === "history" && (
        <>
          {isLoading && (
            <ul className="divide-y divide-border" role="status" aria-label="กำลังโหลดการลา">
              {[0, 1].map((i) => (
                <li key={i} className="flex items-center justify-between gap-2 py-2">
                  <Skeleton className="h-3 w-28" />
                  <Skeleton className="h-4 w-14 rounded-full" />
                </li>
              ))}
            </ul>
          )}
          {isError && !data && <LoadError onRetry={() => void refetch()} />}
          {!isLoading && !isError && requests.length === 0 && (
            <p className="text-sm text-muted-foreground">ยังไม่มีคำขอลา</p>
          )}
          {requests.length > 0 && (
            <ul className="divide-y divide-border text-sm">
              {requests.map((r) => (
                <li key={r.id} className="space-y-1 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">
                      {types.find((t) => t.id === r.leave_type_id)?.name ?? "ลา"} · {leaveDate(r.start_date)} – {leaveDate(r.end_date)} ({r.days} วัน)
                    </span>
                    <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-xs", LEAVE_STATUS_STYLE[r.status])}>
                      {LEAVE_STATUS_LABEL[r.status]}
                    </span>
                  </div>
                  {r.status === "pending" && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        if (!confirm("ยกเลิกคำขอลานี้?")) return;
                        cancel.mutate(r.id, {
                          onSuccess: () => toast("ยกเลิกคำขอลาแล้ว"),
                          onError: (err) => toast(err instanceof Error ? err.message : "ยกเลิกไม่สำเร็จ", "error"),
                        });
                      }}
                      disabled={cancel.isPending}
                    >
                      ยกเลิกคำขอ
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
