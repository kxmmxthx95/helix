import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useAuth } from "@/auth/AuthProvider";
import { useExternalTeachers } from "@/hooks/useExternalTeachers";
import { EXT, whoKey } from "@/lib/externalTeacher";
import { useProfilesByIds } from "@/hooks/usePractice";
import { BookIcon, CalendarIcon, CheckboxIcon, ChevronBack, ChevronDown, ChevronForward, BuildingIcon, DownloadIcon, DownloadOutlineIcon, GraduationCap, PersonIcon, Plus, RestaurantIcon, Search, SettingsOutlineIcon, SquareIcon, TimeIcon, TimetableIcon, Users, X } from "@/components/icons";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Sheet } from "@/components/Sheet";
import { ViewToggle, defaultView } from "@/components/ViewToggle";
import { TimetableVersionsSheet, thaiDate } from "@/components/TimetableVersionsSheet";
import { TimetableCard } from "@/components/TimetableCard";
import { useToast } from "@/components/Toast";
import { Button, EmptyState, Field, Input, Select, Skeleton, Spinner, Switch, Avatar } from "@/components/ui";
import { useActiveAcademicYear, useCurrentTerm } from "@/hooks/useAcademicTerms";
import { avatarUrl } from "@/hooks/useAvatar";
import { useMyClassroom } from "@/hooks/useAttendance";
import { useDepartmentPeriods, usePeriodsForGrade } from "@/hooks/usePeriodDefinitions";
import { useLearningAreas, useSubjects } from "@/hooks/useCurriculum";
import { PinnedVersionContext, useTimetableVersions } from "@/hooks/useTimetableVersions";
import { versionAt } from "@/lib/timetableVersion";
import { useSubjectColors } from "@/hooks/useSubjectColors";
import { useGradeLevels } from "@/hooks/useCurriculumStructure";
import { useDepartments, useProfiles, type ProfileRow } from "@/hooks/useProfiles";
import { useClassroomsByDepartment, useCurrentClassroomEnrollmentsByDepartment, useHomeroomTeachersByDepartment } from "@/hooks/useStatusManagement";
import { useDepartmentTeachingAssignments } from "@/hooks/useTeachingLoad";
import {
  useClassroomSchedule,
  useCreateScheduleEntry,
  useDeleteScheduleEntry,
  fetchDepartmentSchedule,
  useDepartmentSchedule,
  useMoveScheduleEntry,
  useRooms,
  useSaveRoom,
  useSetEntryRoom,
  useExternalTeacherSchedule,
  useTeacherSchedule,
  type ScheduleEntryRow,
} from "@/hooks/useSchedule";
import { TimetableExportSheet } from "@/routes/TimetableExport";
import { ALL_DAYS, PeriodSettingsSheet } from "@/routes/PeriodSettingsSheet";
import { DAY_LABEL, hhmm, mergePeriods, teachingOrdinal } from "@/lib/periods";
import { profileFullName, type Classroom, type Room, type GradeLevel, type PeriodDefinition, type TeachingAssignment } from "@/lib/database.types";
import { gradeShortLabel, levelTone } from "@/lib/gradeLevels";
import { SUBJECT_TYPE_BADGE, SUBJECT_TYPE_LABEL } from "@/lib/subjectColor";
import { canManage, isOrgWide, isSelfScoped } from "@/lib/roles";
import { cn, todayIso } from "@/lib/utils";

const TERM_LABEL: Record<number, string> = { 1: "ภาคเรียน 1", 2: "ภาคเรียน 2" };
const NO_TEACHER_LABEL = "ไม่มีครู";


type View = "classroom" | "teacher";

export function Timetable() {
  const { profile: me, myStudent } = useAuth();
  const { data: departments = [] } = useDepartments();
  const orgWide = me ? isOrgWide(me.roles) : false;
  const mayEdit = me ? canManage(me.roles) : false;
  const isStudent = me ? isSelfScoped(me.roles) : false;

  const [pickedDept, setPickedDept] = useState("");
  // staff who manage the timetable start on the rooms; everyone else (teachers) starts on their own timetable
  const [view, setView] = useState<View>(() => (me && !canManage(me.roles) ? "teacher" : "classroom"));
  const [periodSettingsOpen, setPeriodSettingsOpen] = useState(false);
  const [roomsOpen, setRoomsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [freeOpen, setFreeOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [pinnedVersion, setPinnedVersion] = useState(""); // "" = the timetable in force today

  const departmentId = orgWide ? pickedDept || (departments[0]?.id ?? "") : (me?.department_id ?? "");
  const { data: versions = [] } = useTimetableVersions(departmentId || null);
  const pinned = versions.find((v) => v.id === pinnedVersion);
  const { data: currentTerm } = useCurrentTerm(departmentId || null);
  const [pickedTerm, setTerm] = useState<1 | 2 | null>(null);
  const term = pickedTerm ?? currentTerm?.term ?? 1;
  const department = departments.find((d) => d.id === departmentId);
  const splitsByTerm = department?.code === "SEC";

  const { data: activeYear } = useActiveAcademicYear(departmentId || null);
  const academicYear = activeYear ?? new Date().getFullYear() + 543;
  const scheduleTerm = splitsByTerm ? term : null;

  const { data: classrooms = [] } = useClassroomsByDepartment(departmentId || null);
  const { data: gradeLevels = [] } = useGradeLevels(departmentId || null);
  const { data: teachers = [] } = useProfiles({ search: "", departmentId, role: "teacher", active: "true" });

  // student path: locked to their own classroom, no picker (mirrors Attendance.tsx).
  const { data: myClassroom } = useMyClassroom(isStudent ? (myStudent?.id ?? null) : null, academicYear);

  // another department, or the draft was deleted / started: back to the timetable in force
  useEffect(() => {
    if (pinnedVersion && (!departmentId || (versions.length > 0 && !pinned))) setPinnedVersion("");
  }, [departmentId, pinnedVersion, pinned, versions.length]);
  // a draft is free to edit; the running timetable is guarded by the database; one set to start or already replaced is read-only
  const pinnedReadOnly = !!pinned && pinned.status === "active" && pinned.id !== versionAt(versions, departmentId, todayIso())?.id;
  const mayEditHere = mayEdit && !pinnedReadOnly;

  if (!me) return null;

  if (isStudent) {
    return myClassroom ? (
      <div className="page-fill">
        <TimetableExportSheet
          open={exportOpen}
          onOpenChange={setExportOpen}
          departmentId={departmentId}
          academicYear={academicYear}
          term={scheduleTerm}
          defaultKind="classroom"
          classrooms={classrooms}
          teachers={teachers}
          fixedClassroomId={myClassroom.id}
        />
        <ClassroomTimetable
          departmentId={departmentId}
          classroomId={myClassroom.id}
          academicYear={academicYear}
          term={scheduleTerm}
          legendAction={
            <Button size="sm" className="h-10 w-full shrink-0" onClick={() => setExportOpen(true)}>
              <DownloadIcon className="h-3.5 w-3.5" />
              ส่งออก PDF
            </Button>
          }
          mayEdit={false}
          classrooms={classrooms}
          gradeLevels={gradeLevels}
          teachers={teachers}
        />
      </div>
    ) : (
      <EmptyState title="ไม่พบข้อมูล" description="ยังไม่มีห้องเรียนในปีการศึกษานี้" />
    );
  }

  return (
    <PinnedVersionContext.Provider value={pinnedVersion || undefined}>
    <div className="page-fill shrink-0">
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-4">
        <div role="tablist" aria-label="มุมมองตาราง" className="flex shrink-0 rounded-lg bg-muted p-0.5">
          {(["classroom", "teacher"] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              onClick={() => setView(v)}
              aria-label={v === "classroom" ? "รายห้อง" : "รายครู"}
              title={v === "classroom" ? "รายห้อง" : "รายครู"}
              className={cn(
                "flex h-9 w-11 items-center justify-center gap-1.5 rounded-md px-0 text-[13px] font-medium transition-colors md:h-7 md:w-auto md:px-3.5",
                view === v ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {v === "classroom" ? <Users className="h-4 w-4 md:hidden" /> : <PersonIcon className="h-4 w-4 md:hidden" />}
              <span className="hidden md:inline">{v === "classroom" ? "รายห้อง" : "รายครู"}</span>
            </button>
          ))}
        </div>

        {orgWide && departments.length > 0 && (
          <Select className="ui-control-compact h-8 px-2.5 pr-7 text-[13px] sm:pr-8 min-w-0 w-auto min-w-[10rem]" value={departmentId} onChange={(e) => setPickedDept(e.target.value)} aria-label="แผนก">
            {departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </Select>
        )}

        {departmentId && splitsByTerm && (
          <Select className="ui-control-compact h-10 px-2.5 pr-7 text-[13px] sm:pr-8 min-w-0 order-last w-full md:order-none md:w-auto md:min-w-[9rem] md:h-8 shrink-0" value={String(term)} onChange={(e) => setTerm(Number(e.target.value) as 1 | 2)} aria-label="ภาคเรียน">
            {([1, 2] as const).map((t) => (
              <option key={t} value={t}>
                {TERM_LABEL[t]}
              </option>
            ))}
          </Select>
        )}

        {departmentId && (
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <ToolButton icon={Users} label="ครูว่างคาบนี้" onClick={() => setFreeOpen(true)} />
            <ToolButton icon={DownloadOutlineIcon} label="ส่งออก PDF" onClick={() => setExportOpen(true)} />
            {mayEditHere && <ToolButton icon={SettingsOutlineIcon} label="ตั้งค่าคาบเวลา" onClick={() => setPeriodSettingsOpen(true)} />}
            {mayEdit && (
              <>
                <ToolButton icon={BuildingIcon} label="จัดการห้อง" onClick={() => setRoomsOpen(true)} />
                <ToolButton icon={CalendarIcon} label="สลับตารางสอน" onClick={() => setVersionsOpen(true)} />
              </>
            )}
          </div>
        )}
      </div>

      {pinned && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 rounded-xl bg-warning/10 px-3 py-2 text-sm text-warning">
          <span className="min-w-0 flex-1">
            {pinned.status === "draft"
              ? `กำลังแก้ร่าง “${pinned.name || "ตารางสอน"}” ยังไม่มีผลกับใครจนกว่าจะตั้งวันเริ่มใช้`
              : (pinned.effective_from as string) > todayIso()
                ? `ตารางนี้จะเริ่มใช้วันที่ ${thaiDate(pinned.effective_from as string)} ดูได้อย่างเดียว ยกเลิกการสลับก่อนจึงจะแก้ได้`
                : `ดูตารางที่ใช้ตั้งแต่ ${thaiDate(pinned.effective_from as string)} ดูได้อย่างเดียว`}
          </span>
          {pinned.status === "draft" && mayEdit && (
            <Button size="sm" variant="outline" className="h-7" onClick={() => setVersionsOpen(true)}>
              ตั้งวันเริ่มใช้
            </Button>
          )}
          <Button size="sm" variant="outline" className="h-7" onClick={() => setPinnedVersion("")}>
            กลับไปตารางที่ใช้อยู่
          </Button>
        </div>
      )}

      {departmentId && mayEdit && (
        <TimetableVersionsSheet open={versionsOpen} onOpenChange={setVersionsOpen} departmentId={departmentId} onOpen={setPinnedVersion} />
      )}

      {departmentId && (
        <FreeTeachersSheet
          open={freeOpen}
          onOpenChange={setFreeOpen}
          departmentId={departmentId}
          academicYear={academicYear}
          term={scheduleTerm}
          teachers={teachers}
        />
      )}

      {departmentId && (
        <TimetableExportSheet
          open={exportOpen}
          onOpenChange={setExportOpen}
          departmentId={departmentId}
          academicYear={academicYear}
          term={scheduleTerm}
          defaultKind={view}
          classrooms={classrooms}
          teachers={teachers}
        />
      )}

      {departmentId && mayEdit && <RoomsSheet open={roomsOpen} onOpenChange={setRoomsOpen} departmentId={departmentId} />}

      {departmentId && (
        <PeriodSettingsSheet
          open={periodSettingsOpen}
          onOpenChange={setPeriodSettingsOpen}
          departmentId={departmentId}
          academicYear={academicYear}
        />
      )}

      {!departmentId ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState title="เลือกแผนก" description="เลือกแผนกเพื่อดูตารางเรียน" icon={TimetableIcon} />
        </div>
      ) : (
        <>
          {view === "classroom" && (
            <ClassroomWorkspace
              departmentId={departmentId}
              academicYear={academicYear}
              term={scheduleTerm}
              mayEdit={mayEditHere}
              classrooms={classrooms}
              gradeLevels={gradeLevels}
              teachers={teachers}
            />
          )}

          {view === "teacher" && (
            <TeacherWorkspace
              departmentId={departmentId}
              academicYear={academicYear}
              term={scheduleTerm}
              mayEdit={mayEditHere}
              classrooms={classrooms}
              gradeLevels={gradeLevels}
              teachers={teachers}
              defaultTeacherId={me.id}
            />
          )}
        </>
      )}
    </div>
    </PinnedVersionContext.Provider>
  );
}

/** Toolbar action: icon + label from lg (desktop) up, icon only below (the label stays as tooltip and accessible name). */
function ToolButton({ icon: Icon, label, onClick }: { icon: (props: { className?: string }) => React.JSX.Element; label: string; onClick: () => void }) {
  return (
    <Button size="sm" variant="outline" className="h-8 w-10 shrink-0 px-0 md:w-8 lg:w-auto lg:px-2.5" aria-label={label} title={label} onClick={onClick}>
      <Icon className="h-3.5 w-3.5" />
      <span className="hidden lg:inline">{label}</span>
    </Button>
  );
}

/** Square 40px-on-phone toggle box shared by every collapse control (picker list, summary card). */
const COLLAPSE_BOX = "ui-control-icon flex h-8 w-8 shrink-0 items-center justify-center rounded-md border border-input bg-field text-muted-foreground transition-colors hover:border-muted-foreground";

/** Master-detail: classroom list on the left, the picked room's schedule on the right. */
function ClassroomWorkspace({
  departmentId,
  academicYear,
  term,
  mayEdit,
  classrooms,
  gradeLevels,
  teachers,
}: {
  departmentId: string;
  academicYear: number;
  term: number | null;
  mayEdit: boolean;
  classrooms: Classroom[];
  gradeLevels: GradeLevel[];
  teachers: ProfileRow[];
}) {
  const [pickedId, setPickedId] = useState("");
  const [showOthers, setShowOthers] = useShowOthers();
  const [summaryOpen, setSummaryOpen] = useState(false); // phones start collapsed; md+ always shows the summary
  const { data: deptEntries = [] } = useDepartmentSchedule(departmentId, academicYear, term, showOthers);
  const { data: assignments = [] } = useDepartmentTeachingAssignments(departmentId, academicYear, term);
  const { data: enrollments = [] } = useCurrentClassroomEnrollmentsByDepartment(departmentId);

  const label = (c: Classroom) => classroomLabelOf(c, gradeLevels);
  const sorted = useMemo(
    () =>
      [...classrooms].sort((a, b) => {
        const byGrade =
          gradeLevels.findIndex((g) => g.id === a.grade_level_id) -
          gradeLevels.findIndex((g) => g.id === b.grade_level_id);
        return byGrade !== 0 ? byGrade : a.name.localeCompare(b.name, undefined, { numeric: true });
      }),
    [classrooms, gradeLevels],
  );
  const studentCount = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of enrollments) map.set(e.classroom_id, (map.get(e.classroom_id) ?? 0) + 1);
    return map;
  }, [enrollments]);

  // ครูประจำชั้น per room, shown in the list with their profile photo.
  const { data: homerooms = [] } = useHomeroomTeachersByDepartment(departmentId, academicYear);
  const { data: homeroomProfiles = [] } = useProfilesByIds([...new Set(homerooms.map((h) => h.teacher_id))]);
  const homeroomOf = (classroomId: string) =>
    homerooms.filter((h) => h.classroom_id === classroomId).flatMap((h) => homeroomProfiles.find((p) => p.id === h.teacher_id) ?? []);

  const room = sorted.find((c) => c.id === pickedId) ?? sorted[0];
  const { data: roomEntries = [] } = useClassroomSchedule(room?.id ?? null, academicYear, term);
  const { data: defaultPeriods = [] } = useDepartmentPeriods(departmentId);
  const { data: gradePeriods = [] } = usePeriodsForGrade(departmentId, room?.grade_level_id ?? null);
  const [tab, setTab] = useState<"week" | "subjects">("week");
  const { data: subjects = [] } = useSubjects({ search: "", departmentId, learningAreaId: "", gradeLevelId: "", term: "", subjectType: "", includeInactive: true });
  const styling = useTimetableStyling(subjects, classrooms, gradeLevels);
  const roomTeacherIds = useMemo(
    () => [...new Set(assignments.filter((a) => a.classroom_id === room?.id && a.teacher_id).map((a) => a.teacher_id as string))].sort(),
    [assignments, room?.id],
  );
  const { data: roomTeacherProfiles = [] } = useProfilesByIds(roomTeacherIds);
  const { data: externals = [] } = useExternalTeachers();
  if (!room) return <EmptyState title="ไม่พบข้อมูล" description="ยังไม่มีห้องเรียนในแผนกนี้" />;

  const mine = assignments.filter((a) => a.classroom_id === room.id);
  const students = studentCount.get(room.id) ?? 0;
  // one row per subject; periods taught together (several teachers, same slot) count once
  const bySubject = new Map<string, TeachingAssignment[]>();
  for (const a of mine) bySubject.set(a.subject_id, [...(bySubject.get(a.subject_id) ?? []), a]);
  const subjectRows: LoadRow[] = [...bySubject].map(([sid, list]) => {
    const ids = new Set(list.map((a) => a.id));
    const s = subjects.find((x) => x.id === sid);
    const people = new Map<string, { name: string; src: string | null }>();
    for (const a of list) {
      const p = a.teacher_id ? (teachers.find((x) => x.id === a.teacher_id) ?? roomTeacherProfiles.find((x) => x.id === a.teacher_id)) : undefined;
      const ext = a.external_teacher_id ? externals.find((x) => x.id === a.external_teacher_id) : undefined;
      const person = a.external_teacher_id ? { name: ext?.name ?? "—", src: null } : a.teacher_id ? { name: p ? `${p.first_name} ${p.last_name}` : "—", src: p ? avatarUrl(p) : null } : { name: NO_TEACHER_LABEL, src: null };
      people.set(person.name, person);
    }
    const names = [...people.keys()];
    return {
      id: sid,
      code: s?.code ?? "—",
      name: s?.name_th ?? "—",
      who: names.join(", "),
      teachers: [...people.values()],
      need: Math.max(...list.map((a) => a.periods_per_week)),
      placed: countPlacedSlots(roomEntries.filter((e) => ids.has(e.teaching_assignment_id))),
      tone: styling.color(sid, room.id),
    };
  });
  const roomTeachers = new Set(mine.flatMap((a) => whoKey(a) ?? []));
  // Teachers of this room who are busy teaching another room at the same time.
  const ghostEntries = showOthers
    ? deptEntries.filter(
        (e) => e.teaching_assignment.classroom_id !== room.id && whoKey(e.teaching_assignment) !== null &&
          roomTeachers.has(whoKey(e.teaching_assignment)!),
      )
    : [];

  return (
    <div className="grid flex-1 items-start gap-3 lg:grid-cols-[auto_minmax(0,1fr)]">
      <PickerList
        title="ห้องเรียน"
        unit="ห้อง"
        searchPlaceholder="ค้นหาห้องเรียน..."
        selectedId={room.id}
        onSelect={setPickedId}
        items={sorted.map((c) => ({
          id: c.id,
          name: label(c),
          subtitle: homeroomOf(c.id).map((t) => `${t.first_name} ${t.last_name}`).join(", ") || "ยังไม่มีครูประจำชั้น",
          subjects: new Set(assignments.filter((a) => a.classroom_id === c.id).map((a) => a.subject_id)).size,
          search: `${label(c)} ${homeroomOf(c.id).map((t) => `${t.first_name} ${t.last_name}`).join(" ")}`,
          avatar: (
            <Avatar
              name={(() => {
                const t = homeroomOf(c.id)[0];
                return t ? `${t.first_name} ${t.last_name}` : "?";
              })()}
              src={homeroomOf(c.id)[0] ? avatarUrl(homeroomOf(c.id)[0]!) : undefined}
              className="h-10 w-10 text-xs"
            />
          ),
        }))}
      />

      <section className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-3">
          <span className="flex h-14 w-14 items-center justify-center rounded-full bg-accent/15 text-accent">
            <Users className="h-6 w-6" />
          </span>
          <div className="min-w-0 flex-1 font-sans">
            <p className="truncate text-base font-medium text-foreground">{label(room)}</p>
            <p className="truncate text-xs text-muted-foreground">
              {term ? `ภาคเรียนที่ ${term} · ` : ""}ปีการศึกษา {academicYear}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setSummaryOpen((o) => !o)}
            aria-expanded={summaryOpen}
            aria-label={summaryOpen ? "ซ่อนสรุปห้องเรียน" : "แสดงสรุปห้องเรียน"}
            className={cn(COLLAPSE_BOX, "md:hidden")}
          >
            <ChevronDown className={cn("h-4 w-4 transition-transform", summaryOpen && "rotate-180")} />
          </button>
          <div className={cn("flex flex-wrap gap-2", !summaryOpen && "hidden md:flex")}>
            <StatChip
              icon={BookIcon}
              value={new Set(mine.map((a) => a.subject_id)).size}
              label="รายวิชา"
            />
            <StatChip
              icon={TimeIcon}
              value={`${countPlacedSlots(roomEntries)}/${countTeachingSlots(mergePeriods(defaultPeriods, gradePeriods))}`}
              label="คาบที่จัดแล้ว"
              progress={countPlacedSlots(roomEntries) / Math.max(1, countTeachingSlots(mergePeriods(defaultPeriods, gradePeriods)))}
            />
            <StatChip
              icon={Users}
              value={students}
              label="นักเรียน"
            />
          </div>
          <label className={cn("w-full cursor-pointer items-center justify-end gap-2 border-t border-border pt-2 text-xs text-muted-foreground", summaryOpen ? "flex" : "hidden md:flex")}>
            <Switch checked={showOthers} onChange={setShowOthers} size="xs" />
            แสดงคาบครูคนอื่น (ครูของห้องนี้ที่ติดสอนห้องอื่น)
          </label>
        </div>

        <div className="flex w-full border-b border-border" role="tablist">
          {(
            [
              ["week", "ตารางเรียนรายสัปดาห์"],
              ["subjects", "รายวิชาที่เรียน"],
            ] as const
          ).map(([key, label]) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)} className={lineTab(tab === key, true)}>
              {label}
            </button>
          ))}
        </div>

        {tab === "week" ? (
          <ClassroomTimetable
            key={room.id}
            departmentId={departmentId}
            classroomId={room.id}
            academicYear={academicYear}
            term={term}
            mayEdit={mayEdit}
            classrooms={classrooms}
            gradeLevels={gradeLevels}
            teachers={teachers}
            ghostEntries={ghostEntries}
          />
        ) : (
          <SubjectLoad rows={subjectRows} by="teacher" />
        )}
      </section>
    </div>
  );
}

function ClassroomTimetable({
  departmentId,
  classroomId,
  academicYear,
  term,
  mayEdit,
  classrooms,
  gradeLevels,
  teachers,
  onBack,
  ghostEntries,
  legendAction,
}: {
  legendAction?: ReactNode;
  departmentId: string;
  classroomId: string;
  ghostEntries?: ScheduleEntryRow[];
  academicYear: number;
  term: number | null;
  mayEdit: boolean;
  classrooms: Classroom[];
  gradeLevels: GradeLevel[];
  teachers: ProfileRow[];
  onBack?: () => void;
}) {
  const classroomGradeLevelId = classrooms.find((c) => c.id === classroomId)?.grade_level_id ?? null;
  const classroom = classrooms.find((c) => c.id === classroomId);
  const classroomLabel = classroom
    ? classroomLabelOf(classroom, gradeLevels)
    : "—";
  const { data: defaultPeriods = [], isLoading: loadingDefaultPeriods } = useDepartmentPeriods(departmentId);
  const { data: gradePeriods = [], isLoading: loadingGradePeriods } = usePeriodsForGrade(
    departmentId,
    classroomGradeLevelId,
  );
  const periods = useMemo(() => mergePeriods(defaultPeriods, gradePeriods), [defaultPeriods, gradePeriods]);
  const { data: entries = [], isLoading: loadingEntries } = useClassroomSchedule(classroomId, academicYear, term);
  const { data: assignments = [] } = useDepartmentTeachingAssignments(departmentId, academicYear, term);
  // The role-filtered `teachers` list can miss people the viewer can't read roles for; look up the card teachers by id too.
  const teacherIds = useMemo(
    () =>
      [
        ...new Set(
          [...entries, ...(ghostEntries ?? [])].flatMap((e) =>
            e.teaching_assignment.teacher_id ? [e.teaching_assignment.teacher_id] : [],
          ),
        ),
      ].sort(),
    [entries, ghostEntries],
  );
  const { data: cardTeachers = [] } = useProfilesByIds(teacherIds);
  const findTeacher = (id: string) => teachers.find((x) => x.id === id) ?? cardTeachers.find((x) => x.id === id);
  const { data: externals = [] } = useExternalTeachers();
  const { data: subjects = [] } = useSubjects({
    search: "",
    departmentId,
    learningAreaId: "",
    gradeLevelId: "",
    term: "",
    subjectType: "",
    includeInactive: true,
  });

  const candidates = useMemo(
    () => assignments.filter((a) => a.classroom_id === classroomId),
    [assignments, classroomId],
  );
  // For the place sheet's "free teachers" tab: who is busy when, and everyone who could be asked to teach.
  const { data: deptEntries = [] } = useDepartmentSchedule(departmentId, academicYear, term, mayEdit);
  const freeSource = useMemo(
    () => ({
      entries: deptEntries,
      roster: [
        ...teachers.map((t) => ({ key: t.id, name: profileFullName(t) })),
        ...[...new Set(assignments.flatMap((a) => a.external_teacher_id ?? []))].map((id) => ({
          key: EXT + id,
          name: externals.find((x) => x.id === id)?.name ?? "—",
        })),
      ],
    }),
    [deptEntries, teachers, assignments, externals],
  );
  const styling = useTimetableStyling(subjects, classrooms, gradeLevels);

  return (
    <>
      {onBack && <BackHeader label={classroomLabel} onBack={onBack} />}
      <TimetableGrid
        periods={periods}
        entries={entries}
        candidates={candidates}
        freeSource={freeSource}
        styling={styling}
        scope={{ departmentId, academicYear, term }}
        ghostEntries={ghostEntries}
        legendAction={legendAction}
        mode="classroom"
        mayEdit={mayEdit}
        isLoading={loadingDefaultPeriods || loadingGradePeriods || loadingEntries}
        subjectLabel={(id) => subjects.find((s) => s.id === id)?.code ?? "—"}
        subjectName={(id) => subjects.find((s) => s.id === id)?.name_th ?? ""}
        teacherLabel={(id, externalId) => {
          if (externalId) return externals.find((x) => x.id === externalId)?.name ?? "—";
          if (!id) return NO_TEACHER_LABEL;
          const t = findTeacher(id);
          return t ? `${t.first_name} ${t.last_name}` : "—";
        }}
        roomLabel={(id) => {
          const c = classrooms.find((x) => x.id === id);
          const g = gradeLevels.find((x) => x.id === c?.grade_level_id)?.code;
          return c ? `${g ? gradeShortLabel(g) : "—"}/${c.name}` : "—";
        }}
      />
    </>
  );
}

/** ม.1/1 — short grade code + room name (the full grade name is too long for cards and lists). */
function classroomLabelOf(c: Classroom, gradeLevels: GradeLevel[]) {
  const code = gradeLevels.find((g) => g.id === c.grade_level_id)?.code;
  return `${code ? gradeShortLabel(code) : "—"}/${c.name}`;
}

export type TimetableStyling = {
  /** Class string for a subject's card: area hue, grade shade. */
  color: (subjectId: string, classroomId: string) => string;
  /** Same hue and shade as `color`, as a gradient — for the timetable grid cards. */
  gradient: (subjectId: string, classroomId: string) => string;
  /** Coloured border + text of the subject's area hue (white-card chip). */
  outline: (subjectId: string) => string;
  typeLabel: (subjectId: string) => string;
  /** Pill classes for the subject-type badge. */
  typeBadge: (subjectId: string) => string;
  /** Shade class of an area's hue at a grade step, for the legend ramp (area id = any area id). */
  step: (areaId: string, step: 0 | 1 | 2) => string;
  /** Areas present among these subjects, for the legend. */
  legend: (subjectIds: string[]) => { id: string; name: string; dot: string }[];
};

export function useTimetableStyling(
  subjects: { id: string; learning_area_id: string; subject_type: keyof typeof SUBJECT_TYPE_LABEL }[],
  classrooms: Classroom[],
  gradeLevels: GradeLevel[],
): TimetableStyling {
  const colors = useSubjectColors(gradeLevels);
  return useMemo(() => {
    const byId = new Map(subjects.map((s) => [s.id, s]));
    return {
      color: (subjectId, classroomId) =>
        colors.shade(byId.get(subjectId)?.learning_area_id, classrooms.find((c) => c.id === classroomId)?.grade_level_id),
      gradient: (subjectId, classroomId) =>
        colors.gradient(byId.get(subjectId)?.learning_area_id, classrooms.find((c) => c.id === classroomId)?.grade_level_id),
      outline: (subjectId) => colors.outline(byId.get(subjectId)?.learning_area_id),
      typeLabel: (subjectId) => {
        const t = byId.get(subjectId)?.subject_type;
        return t ? SUBJECT_TYPE_LABEL[t] : "";
      },
      typeBadge: (subjectId) => {
        const t = byId.get(subjectId)?.subject_type;
        return t ? SUBJECT_TYPE_BADGE[t] : "";
      },
      step: (areaId, step) => colors.shadeAt(areaId, step),
      legend: (ids) => colors.legend(ids.map((id) => byId.get(id)?.learning_area_id)),
    };
  }, [colors, subjects, classrooms]);
}

type PickerItem = {
  id: string;
  name: string;
  subtitle?: string;
  /** Subjects taught / scheduled — shown as the pill and used for the second sort. */
  subjects: number;
  /** Learning area; when any item has one the list can be sorted by it (items without one go last). */
  group?: string;
  search: string;
  avatar?: React.ReactNode;
};

/** Search + sort + count list shared by the teacher and classroom pickers. */
function PickerList({
  items,
  selectedId,
  onSelect,
  searchPlaceholder,
  title,
  unit,
}: {
  items: PickerItem[];
  selectedId: string;
  onSelect: (id: string) => void;
  searchPlaceholder: string;
  title: string;
  unit: string;
}) {
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<"name" | "subjects" | "group">("name");
  // Phones (below lg, same breakpoint as AppShell) start with the list folded; desktop starts open.
  const [collapsed, setCollapsed] = useState(() => typeof window !== "undefined" && window.matchMedia("(max-width: 1023px)").matches);

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = q ? items.filter((i) => i.search.toLowerCase().includes(q)) : items;
    const byName = (a: PickerItem, b: PickerItem) => a.name.localeCompare(b.name, "th", { numeric: true });
    if (sort === "subjects") return [...list].sort((a, b) => b.subjects - a.subjects || byName(a, b));
    if (sort === "group")
      return [...list].sort((a, b) => (a.group ? 0 : 1) - (b.group ? 0 : 1) || (a.group ?? "").localeCompare(b.group ?? "", "th") || byName(a, b));
    return [...list].sort(byName);
  }, [items, search, sort]);
  const hasGroups = items.some((i) => i.group);

  if (collapsed)
    return (
      <button
        type="button"
        onClick={() => setCollapsed(false)}
        aria-label={`แสดงรายการ${title}`}
        aria-expanded={false}
        className="flex w-full items-center gap-3 rounded-xl border border-border bg-card p-3 text-left text-sm text-muted-foreground transition-colors hover:bg-muted/60 lg:sticky lg:top-0 lg:h-10 lg:w-10 lg:justify-center lg:p-0"
      >
        <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-accent/15 text-accent lg:hidden">
          <Users className="h-6 w-6" />
        </span>
        <span className="flex-1 font-sans text-sm font-medium text-foreground lg:hidden">แสดงรายการ{title}</span>
        <span className={cn(COLLAPSE_BOX, "ml-auto lg:hidden")}>
          <ChevronDown className="h-4 w-4" />
        </span>
        <span className="hidden lg:block">
          <ChevronForward className="h-4 w-4" />
        </span>
      </button>
    );

  return (
    <aside className="flex max-h-[28rem] min-h-0 flex-col overflow-hidden rounded-xl border border-border bg-card lg:sticky lg:top-0 lg:max-h-[calc(100dvh-10rem)] lg:w-72">
      <div className="shrink-0 space-y-3 border-b border-border p-3">
        <div className="flex items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              className="pl-9"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
            />
          </div>
          <button
            type="button"
            onClick={() => setCollapsed(true)}
            aria-label={`ซ่อนรายการ${title}`}
            aria-expanded
            className={COLLAPSE_BOX}
          >
            <ChevronBack className="h-4 w-4" />
          </button>
        </div>
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            {title}ทั้งหมด {items.length} {unit}
          </p>
          <Select
            className="h-8 w-auto min-w-[8.5rem] text-xs"
            value={sort}
            onChange={(e) => setSort(e.target.value as "name" | "subjects" | "group")}
            aria-label="เรียงลำดับ"
          >
            <option value="name">เรียงตาม ชื่อ A-Z</option>
            <option value="subjects">เรียงตาม รายวิชา</option>
            {hasGroups && <option value="group">เรียงตาม กลุ่มสาระ</option>}
          </Select>
        </div>
      </div>
      <ul className="scrollbar-hidden min-h-0 flex-1 space-y-1 overflow-y-auto p-1.5">
        {shown.map((i) => (
          <li key={i.id}>
            <button
              type="button"
              onClick={() => onSelect(i.id)}
              className={cn(
                "flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left transition-colors",
                i.id === selectedId ? "bg-accent-soft" : "hover:bg-muted/60",
              )}
              aria-current={i.id === selectedId || undefined}
            >
              {i.avatar}
              <div className="min-w-0 flex-1 font-sarabun leading-tight">
                <p className="truncate text-sm font-medium text-foreground">{i.name}</p>
                {i.subtitle && <p className="truncate text-xs text-muted-foreground">{i.subtitle}</p>}
              </div>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{i.subjects} วิชา</span>
            </button>
          </li>
        ))}
        {shown.length === 0 && <li className="py-6 text-center text-xs text-muted-foreground">ไม่พบรายการที่ค้นหา</li>}
      </ul>
      {search.trim() && (
        <p className="shrink-0 border-t border-border px-4 py-3 text-xs text-muted-foreground">
          พบ {shown.length} จาก {items.length} {unit}
        </p>
      )}
    </aside>
  );
}

/** One figure + label on a neutral chip (the only colour on the page is the accent). `progress` 0–1 adds a thin meter under the figure. */
function StatChip({
  icon: Icon,
  value,
  label,
  progress,
}: {
  icon: (props: { className?: string }) => React.JSX.Element;
  value: string | number;
  label: string;
  progress?: number;
}) {
  return (
    <div className="flex items-center gap-2.5 rounded-xl bg-muted/60 px-3 py-2">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-card text-muted-foreground shadow-card">
        <Icon className="h-4 w-4" />
      </span>
      <div className="min-w-0 leading-tight">
        <p className="text-base font-semibold tabular-nums text-foreground">{value}</p>
        <p className="text-[11px] text-muted-foreground">{label}</p>
        {progress != null && (
          <div className="mt-1 h-1 w-16 overflow-hidden rounded-full bg-fill-strong" role="presentation">
            <div className="h-full rounded-full bg-accent" style={{ width: `${Math.round(Math.min(1, Math.max(0, progress)) * 100)}%` }} />
          </div>
        )}
      </div>
    </div>
  );
}

const SHOW_OTHERS_KEY = "timetable.showOtherTeachers";

/** Per-viewer "show other teachers' periods" switch; storage can be blocked, so every access is guarded. */
function useShowOthers() {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(SHOW_OTHERS_KEY) !== "0";
    } catch {
      return true;
    }
  });
  function set(next: boolean) {
    setOn(next);
    try {
      localStorage.setItem(SHOW_OTHERS_KEY, next ? "1" : "0");
    } catch {
      /* preference just won't persist */
    }
  }
  return [on, set] as const;
}

type TeacherTab = "week" | "subjects" | "hours";
const TEACHER_TABS: [TeacherTab, string][] = [
  ["week", "ตารางสอนรายสัปดาห์"],
  ["subjects", "รายวิชาที่สอน"],
  ["hours", "สรุปชั่วโมง"],
];

/** Master-detail: teacher list on the left, the picked teacher's schedule on the right. */
function TeacherWorkspace({
  departmentId,
  academicYear,
  term,
  mayEdit,
  classrooms,
  gradeLevels,
  teachers,
  defaultTeacherId,
}: {
  departmentId: string;
  academicYear: number;
  term: number | null;
  mayEdit: boolean;
  classrooms: Classroom[];
  gradeLevels: GradeLevel[];
  teachers: ProfileRow[];
  /** Whose timetable opens first (the signed-in teacher), falling back to the first on the list. */
  defaultTeacherId?: string;
}) {
  const [pickedId, setPickedId] = useState("");
  const [tab, setTab] = useState<TeacherTab>("week");

  const { data: assignments = [] } = useDepartmentTeachingAssignments(departmentId, academicYear, term);
  const { data: learningAreas = [] } = useLearningAreas();
  const { data: subjects = [] } = useSubjects({
    search: "",
    departmentId,
    learningAreaId: "",
    gradeLevelId: "",
    term: "",
    subjectType: "",
    includeInactive: true,
  });

  const styling = useTimetableStyling(subjects, classrooms, gradeLevels);
  const subjectById = useMemo(() => new Map(subjects.map((s) => [s.id, s])), [subjects]);
  const areaById = useMemo(() => new Map(learningAreas.map((a) => [a.id, a])), [learningAreas]);
  const classroomLabel = (id: string) => {
    const c = classrooms.find((x) => x.id === id);
    const g = gradeLevels.find((x) => x.id === c?.grade_level_id)?.code;
    return c ? `${g ? gradeShortLabel(g) : "—"}/${c.name}` : "—";
  };

  const summary = useMemo(() => {
    const map = new Map<string, { subjects: Set<string>; periods: number; assignments: TeachingAssignment[] }>();
    for (const a of assignments) {
      const who = whoKey(a);
      if (!who) continue;
      const cur = map.get(who) ?? { subjects: new Set<string>(), periods: 0, assignments: [] };
      cur.subjects.add(a.subject_id);
      cur.periods += a.periods_per_week;
      cur.assignments.push(a);
      map.set(who, cur);
    }
    return map;
  }, [assignments]);

  // ครูพิเศษ who teach in this department sit in the same list, after the teachers
  const { data: externals = [] } = useExternalTeachers();
  const usedExternals = externals.filter((x) => summary.has(EXT + x.id));
  const external = usedExternals.find((x) => EXT + x.id === pickedId);
  const teacher = external ? undefined : (teachers.find((t) => t.id === pickedId) ?? teachers.find((t) => t.id === defaultTeacherId) ?? teachers[0]);
  const teacherId = teacher?.id ?? "";
  const mine = summary.get(external ? EXT + external.id : teacherId);
  const { data: teacherEntries = [] } = useTeacherSchedule(teacherId, academicYear, term);
  const { data: externalEntries = [] } = useExternalTeacherSchedule(external?.id ?? null, academicYear, term);
  const entries = external ? externalEntries : teacherEntries;
  const { data: deptPeriods = [] } = useDepartmentPeriods(departmentId);

  const teacherArea = areaById.get(teacher?.learning_area_id ?? "");
  const areaText = (teacherArea?.parent_id ? areaById.get(teacherArea.parent_id) : teacherArea)?.name ?? "";

  const gradeRange = (() => {
    const idx = [...new Set((mine?.assignments ?? []).map((a) => classrooms.find((c) => c.id === a.classroom_id)?.grade_level_id))]
      .map((id) => gradeLevels.findIndex((g) => g.id === id))
      .filter((i) => i >= 0)
      .sort((a, b) => a - b);
    if (idx.length === 0) return "—";
    const lo = gradeShortLabel(gradeLevels[idx[0]!]!.code);
    const hi = gradeShortLabel(gradeLevels[idx[idx.length - 1]!]!.code);
    if (lo === hi) return lo;
    const prefix = lo.replace(/\d+$/, "");
    return hi.startsWith(prefix) ? `${lo}-${hi.slice(prefix.length)}` : `${lo}-${hi}`;
  })();

  if (teachers.length === 0) {
    return <EmptyState title="ไม่พบข้อมูล" description="ยังไม่มีครูในแผนกนี้" />;
  }

  const stats = [
    { icon: CalendarIcon, value: mine?.subjects.size ?? 0, label: "รายวิชา" },
    {
      icon: TimeIcon,
      value: `${countPlacedSlots(entries)}/${countTeachingSlots(deptPeriods)}`,
      label: "คาบที่จัดแล้ว",
      progress: countPlacedSlots(entries) / Math.max(1, countTeachingSlots(deptPeriods)),
    },
    { icon: GraduationCap, value: gradeRange, label: "ระดับที่สอน" },
  ];

  const perDay = [1, 2, 3, 4, 5, 6].map((d) => ({ day: d, count: entries.filter((e) => e.day_of_week === d).length }));
  const shownDays = perDay.filter((x) => x.day <= 5 || x.count > 0);
  const maxDay = Math.max(1, ...shownDays.map((x) => x.count));

  return (
    <div className="grid flex-1 items-start gap-3 lg:grid-cols-[auto_minmax(0,1fr)]">
      <PickerList
        title="ครู"
        unit="คน"
        searchPlaceholder="ค้นหาชื่อครู..."
        selectedId={external ? EXT + external.id : teacherId}
        onSelect={setPickedId}
        items={[
          ...teachers.map((t) => {
          const area = areaById.get(t.learning_area_id ?? "");
          return {
            id: t.id,
            name: profileFullName(t),
            subtitle: (area?.parent_id ? areaById.get(area.parent_id) : area)?.name ?? "—",
            group: (area?.parent_id ? areaById.get(area.parent_id) : area)?.name,
            subjects: summary.get(t.id)?.subjects.size ?? 0,
            search: [profileFullName(t), t.teacher_code ?? ""].join(" "),
            avatar: (
              <Avatar
                name={`${t.first_name} ${t.last_name}`}
                src={avatarUrl(t)}
                className="h-11 w-11 text-xs ring-2 ring-sky-200 dark:ring-sky-500/40"
              />
            ),
          };
          }),
          ...usedExternals.map((x) => ({
            id: EXT + x.id,
            name: x.name,
            subtitle: "ครูพิเศษ (ภายนอก)",
            subjects: summary.get(EXT + x.id)?.subjects.size ?? 0,
            search: x.name,
            avatar: <Avatar name={x.name} className="h-11 w-11 text-xs ring-2 ring-amber-200 dark:ring-amber-500/40" />,
          })),
        ]}
      />

      <section className="min-w-0 space-y-3">
        {(teacher || external) && (
          <>
            <div className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card p-3">
              <Avatar
                name={external ? external.name : `${teacher!.first_name} ${teacher!.last_name}`}
                src={teacher ? avatarUrl(teacher) : undefined}
                className="h-14 w-14 text-base"
              />
              <div className="min-w-0 flex-1 font-sarabun">
                <p className="truncate text-base font-semibold text-foreground">{external ? external.name : profileFullName(teacher!)}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {external ? "ครูพิเศษ (ภายนอก)" : areaText ? `กลุ่มสาระการเรียนรู้ ${areaText}` : "ยังไม่ระบุกลุ่มสาระ"}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                {stats.map((st) => (
                  <StatChip key={st.label} {...st} />
                ))}
              </div>
            </div>

            <div className="flex w-full border-b border-border" role="tablist">
              {TEACHER_TABS.map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tab === key}
                  onClick={() => setTab(key)}
                  className={lineTab(tab === key, true)}
                >
                  {label}
                </button>
              ))}
            </div>

            {tab === "week" && (
              <TeacherTimetable
                departmentId={departmentId}
                teacherId={teacherId}
                externalId={external?.id}
                academicYear={academicYear}
                term={term}
                mayEdit={mayEdit}
                classrooms={classrooms}
                gradeLevels={gradeLevels}
                teachers={teachers}
              />
            )}

            {tab === "subjects" && (
              <SubjectLoad
                rows={(mine?.assignments ?? []).map((a) => ({
                  id: a.id,
                  code: subjectById.get(a.subject_id)?.code ?? "—",
                  name: subjectById.get(a.subject_id)?.name_th ?? "—",
                  who: classroomLabel(a.classroom_id),
                  need: a.periods_per_week,
                  placed: entries.filter((e) => e.teaching_assignment_id === a.id).length,
                  tone: styling.color(a.subject_id, a.classroom_id),
                }))}
                by="room"
              />
            )}

            {tab === "hours" && (
              <div className="space-y-3 rounded-xl border border-border bg-card p-4">
                <p className="text-sm text-muted-foreground">
                  จัดลงตารางแล้ว <span className="font-semibold text-foreground">{countPlacedSlots(entries)}</span> จาก{" "}
                  <span className="font-semibold text-foreground">{mine?.periods ?? 0}</span> คาบ/สัปดาห์
                </p>
                <ul className="space-y-2">
                  {shownDays.map(({ day, count }) => (
                    <li key={day} className="flex items-center gap-3 text-xs">
                      <span className="w-16 shrink-0 text-muted-foreground">{DAY_LABEL[day]}</span>
                      <div className="h-2 flex-1 overflow-hidden rounded-full bg-muted">
                        <div className="h-full rounded-full bg-accent" style={{ width: `${(count / maxDay) * 100}%` }} />
                      </div>
                      <span className="w-12 shrink-0 text-right">{count} คาบ</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}

type LoadRow = { id: string; code: string; name: string; who: string; /** the teachers behind `who`, with photos (room view) */ teachers?: { name: string; src: string | null }[]; need: number; placed: number; tone: string };

/** Placed vs needed periods as colour AND a word: ครบ / ขาด n / เกิน n. */
function placement({ placed, need }: LoadRow) {
  if (placed === need) return { text: "ครบ", text_cls: "text-success", bar: "bg-success", pill: "bg-success/10 text-success" };
  if (placed < need) return { text: `ขาด ${need - placed}`, text_cls: "text-warning", bar: "bg-warning", pill: "bg-warning/10 text-warning" };
  return { text: `เกิน ${placed - need}`, text_cls: "text-destructive", bar: "bg-destructive", pill: "bg-destructive/10 text-destructive" };
}

function PlacementBar({ row, className }: { row: LoadRow; className?: string }) {
  return (
    <div className={cn("h-1.5 overflow-hidden rounded-full bg-fill-strong", className)} role="presentation">
      <div className={cn("h-full rounded-full", placement(row).bar)} style={{ width: `${Math.min(1, row.placed / Math.max(1, row.need)) * 100}%` }} />
    </div>
  );
}

/** Teachers with their photo, one per line (periods taught together list every teacher). */
function TeacherLines({ teachers, size = "h-5 w-5" }: { teachers: { name: string; src: string | null }[]; size?: string }) {
  return (
    <div className="space-y-1">
      {teachers.map((p) => (
        <div key={p.name} className="flex min-w-0 items-center gap-2">
          {p.name !== NO_TEACHER_LABEL && <Avatar name={p.name} src={p.src} className={cn(size, "text-[9px]")} />}
          <span className="truncate text-xs text-foreground">{p.name}</span>
        </div>
      ))}
    </div>
  );
}

/** A teacher's subjects with how many of their weekly periods are on the timetable; cards on phones, a table on desktop, switchable. */
function SubjectLoad({ rows: unsorted, by }: { rows: LoadRow[]; /** what `who` is: the room (teacher's list) or the teachers (room's list) */ by: "room" | "teacher" }) {
  const [view, setView] = useState<"cards" | "table">(defaultView());
  // by subject code, then room (ม.4/1 before ม.5/1)
  const rows = useMemo(
    () => [...unsorted].sort((a, b) => a.code.localeCompare(b.code, "th", { numeric: true }) || a.who.localeCompare(b.who, "th", { numeric: true })),
    [unsorted],
  );
  const total = rows.reduce((n, r) => n + r.need, 0);

  if (rows.length === 0) {
    return <p className="rounded-xl border border-border bg-card px-3 py-8 text-center text-sm text-muted-foreground">{by === "room" ? "ยังไม่มีภาระงานสอน" : "ยังไม่มีรายวิชาของห้องนี้"}</p>;
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <p className="text-sm text-muted-foreground">
          <span className="font-medium tabular-nums text-foreground">{rows.length}</span> วิชา · <span className="font-medium tabular-nums text-foreground">{total}</span> คาบ/สัปดาห์
        </p>
        <ViewToggle value={view} onChange={setView} className="ml-auto hidden lg:flex" />
      </div>

      {view === "table" ? (
        /* same table as the student roster: no head fill, tall hairline rows, two-line first cell, tinted pills */
        <div className="table-panel table-bare border-t border-border">
          <div className="table-panel-scroll scrollbar-hidden">
            <table className="w-full min-w-[36rem] text-xs">
              <thead className="text-left text-[11px] text-foreground/70">
                <tr>
                  <th className="px-4 py-3">วิชา</th>
                  <th className="px-4 py-3">{by === "room" ? "ห้อง" : "ครูผู้สอน"}</th>
                  <th className="px-4 py-3 text-right">คาบ/สัปดาห์</th>
                  <th className="px-4 py-3">จัดในตารางแล้ว</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const st = placement(r);
                  return (
                    <tr key={r.id} className="h-12 border-t border-border first:border-t-0">
                      <td className="px-4 py-0">
                        <div className="flex min-w-0 items-center gap-3">
                          <span aria-hidden className={cn("h-8 w-1 shrink-0 rounded-full", r.tone)} />
                          <div className="min-w-0">
                            <p className="truncate text-[13px] font-medium">{r.name}</p>
                            <p className="font-mono text-[11px] tabular-nums text-foreground/70">{r.code}</p>
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-0">
                        {by === "room" ? (
                          <span className={cn("inline-flex rounded-md px-2 py-0.5 text-[11px] font-medium", levelTone(r.who))}>{r.who}</span>
                        ) : r.teachers ? (
                          <TeacherLines teachers={r.teachers} />
                        ) : (
                          <span className="text-foreground">{r.who}</span>
                        )}
                      </td>
                      <td className="px-4 py-0 text-right tabular-nums">{r.need}</td>
                      <td className="px-4 py-0">
                        <span title={st.text} className={cn("inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-medium", st.pill)}>
                          <span className="tabular-nums">
                            {r.placed}/{r.need}
                          </span>
                          <span className="sr-only">{st.text}</span>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {rows.map((r) => {
            const st = placement(r);
            return (
              <li key={r.id} className="relative min-w-0 overflow-hidden rounded-xl border border-border bg-card py-3 pl-4 pr-3 shadow-card">
                <span aria-hidden className={cn("absolute inset-y-0 left-0 w-1", r.tone)} />
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium tabular-nums text-muted-foreground">{r.code}</span>
                  {by === "room" && <span className="ml-auto rounded-md bg-muted px-1.5 py-px text-xs font-semibold">{r.who}</span>}
                </div>
                <p className="mt-1 line-clamp-2 text-[15px] font-semibold leading-snug">{r.name}</p>
                {by === "teacher" && (r.teachers ? <div className="mt-1.5 text-xs"><TeacherLines teachers={r.teachers} /></div> : <p className="truncate text-xs text-muted-foreground">{r.who}</p>)}
                <div className="mt-3 space-y-1.5">
                  <PlacementBar row={r} />
                  <p className="flex items-baseline justify-between text-xs">
                    <span className="text-muted-foreground">
                      จัดแล้ว <span className="font-medium tabular-nums text-foreground">{r.placed}</span>/<span className="tabular-nums">{r.need}</span> คาบ
                    </span>
                    <span className={cn("font-medium", st.text_cls)}>{st.text}</span>
                  </p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function TeacherTimetable({
  departmentId,
  teacherId,
  externalId,
  academicYear,
  term,
  mayEdit,
  classrooms,
  gradeLevels,
  teachers,
}: {
  departmentId: string;
  teacherId: string;
  /** Set for a ครูพิเศษ (external teacher): the schedule and candidates are theirs and teacherId is ignored. */
  externalId?: string;
  academicYear: number;
  term: number | null;
  mayEdit: boolean;
  classrooms: Classroom[];
  gradeLevels: GradeLevel[];
  teachers: ProfileRow[];
}) {
  const { data: periods = [], isLoading: loadingPeriods } = useDepartmentPeriods(departmentId);
  const teacherSchedule = useTeacherSchedule(externalId ? null : teacherId, academicYear, term);
  const externalSchedule = useExternalTeacherSchedule(externalId ?? null, academicYear, term);
  const { data: externals = [] } = useExternalTeachers();
  const { data: entries = [], isLoading: loadingEntries } = externalId ? externalSchedule : teacherSchedule;
  const { data: assignments = [] } = useDepartmentTeachingAssignments(departmentId, academicYear, term);
  const { data: subjects = [] } = useSubjects({
    search: "",
    departmentId,
    learningAreaId: "",
    gradeLevelId: "",
    term: "",
    subjectType: "",
    includeInactive: true,
  });

  const candidates = useMemo(
    () => assignments.filter((a) => (externalId ? a.external_teacher_id === externalId : a.teacher_id === teacherId)),
    [assignments, teacherId, externalId],
  );
  const styling = useTimetableStyling(subjects, classrooms, gradeLevels);

  return (
    <>
      <TimetableGrid
        periods={periods}
        entries={entries}
        candidates={candidates}
        styling={styling}
        scope={{ departmentId, academicYear, term }}
        mode="teacher"
        mayEdit={mayEdit}
        isLoading={loadingPeriods || loadingEntries}
        subjectLabel={(id) => subjects.find((s) => s.id === id)?.code ?? "—"}
        subjectName={(id) => subjects.find((s) => s.id === id)?.name_th ?? ""}
        teacherLabel={(id, externalId) => {
          if (externalId) return externals.find((x) => x.id === externalId)?.name ?? "—";
          if (!id) return NO_TEACHER_LABEL;
          const t = teachers.find((x) => x.id === id);
          return t ? profileFullName(t) : "—";
        }}
        roomLabel={(id) => {
          const c = classrooms.find((x) => x.id === id);
          const g = gradeLevels.find((x) => x.id === c?.grade_level_id)?.code;
          return c ? `${g ? gradeShortLabel(g) : "—"}/${c.name}` : "—";
        }}
      />
    </>
  );
}

function BackHeader({ label, onBack }: { label: string; onBack: () => void }) {
  return (
    <div className="mb-2 flex shrink-0 items-center gap-1">
      <button
        type="button"
        onClick={onBack}
        className="flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-foreground hover:bg-muted"
      >
        <ChevronBack className="h-3.5 w-3.5" />
        {label}
      </button>
    </div>
  );
}

/** Entries sharing a day+period (co-teaching, เรียนรวม) fill one slot, so they count once. */
const countPlacedSlots = (entries: { day_of_week: number; period_no: number }[]) =>
  new Set(entries.map((e) => `${e.day_of_week}-${e.period_no}`)).size;

const countTeachingSlots = (periods: PeriodDefinition[]) => periods.filter((p) => p.period_type === "teaching").length;

/**
 * Periods taught together (เรียนรวม): the same subject for the same room in one slot is ONE card that names every teacher.
 * Only in the room view; the teacher view lists one teacher's own periods, so nothing there repeats.
 */
function groupCoTaught(list: ScheduleEntryRow[], merge: boolean): ScheduleEntryRow[][] {
  const keyOf = (e: ScheduleEntryRow) => `${e.teaching_assignment.subject_id}|${e.teaching_assignment.classroom_id}`;
  const cards: ScheduleEntryRow[][] = [];
  for (const e of list) {
    const hit = merge ? cards.find((c) => keyOf(c[0]!) === keyOf(e)) : undefined;
    if (hit) hit.push(e);
    else cards.push([e]);
  }
  return cards;
}

function TimetableGrid({
  periods,
  entries,
  candidates,
  mode,
  mayEdit,
  isLoading,
  subjectLabel,
  subjectName,
  teacherLabel,
  roomLabel,
  styling,
  scope,
  ghostEntries = [],
  freeSource,
  legendAction,
}: {
  legendAction?: ReactNode;
  freeSource?: FreeSource;
  periods: PeriodDefinition[];
  entries: ScheduleEntryRow[];
  candidates: TeachingAssignment[];
  /** Faint, read-only entries of other teachers (same rooms) — context only. */
  ghostEntries?: ScheduleEntryRow[];
  mode: "classroom" | "teacher";
  mayEdit: boolean;
  isLoading: boolean;
  subjectLabel: (id: string) => string;
  subjectName: (id: string) => string;
  teacherLabel: (id: string | null, externalId?: string | null) => string;
  roomLabel: (id: string) => string;
  styling: TimetableStyling;
  /** Where these entries live — used to look up what a rejected placement collided with. */
  scope: { departmentId: string; academicYear: number; term: number | null };
}) {
  const del = useDeleteScheduleEntry();
  const move = useMoveScheduleEntry();
  const setRoom = useSetEntryRoom();
  const { data: venues = [] } = useRooms(scope.departmentId);
  const venueName = (id: string | null) => (id ? venues.find((v) => v.id === id)?.name : undefined);
  const gradePill = (classroomId: string) => {
    const label = roomLabel(classroomId);
    return { label, className: levelTone(label) };
  };
  const toast = useToast();
  const [drag, setDrag] = useState<{ id: string; ids: string[]; day: number; periodNo: number } | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);
  const [placing, setPlacing] = useState<{ day: number; periodNo: number } | null>(null);
  const [deleting, setDeleting] = useState<string[] | null>(null);

  const days = useMemo(() => [...new Set(periods.map((p) => p.day_of_week))].sort((a, b) => a - b), [periods]);
  const todayDow = new Date().getDay(); // 1 = Monday … 6 = Saturday, matches day_of_week
  const maxPeriodNo = periods.reduce((m, p) => Math.max(m, p.period_no), 0);

  const ghostAt = useMemo(() => {
    const map = new Map<string, ScheduleEntryRow[]>();
    for (const e of ghostEntries) {
      const key = `${e.day_of_week}-${e.period_no}`;
      map.set(key, [...(map.get(key) ?? []), e]);
    }
    return map;
  }, [ghostEntries]);

  const displayNo = (periodNo: number) => {
    let n = 0;
    for (let i = 1; i <= periodNo; i++) {
      if (days.some((d) => periodAt.get(`${d}-${i}`)?.period_type === "teaching")) n++;
    }
    return n;
  };

  /** Thai explanation for a rejected place/move; for a clash, names what already occupies the slot. */
  async function explainFailure(
    err: unknown,
    a: Pick<TeachingAssignment, "teacher_id" | "external_teacher_id" | "classroom_id" | "group_id">,
    day: number,
    periodNo: number,
    selfEntryId?: string,
    room?: string | null,
  ): Promise<string> {
    const raw = err instanceof Error ? err.message : "";
    const where = `${DAY_LABEL[day] ?? day} คาบ ${displayNo(periodNo)}`;
    if (/not teaching/.test(raw)) return `${where} เป็นช่วงพัก ไม่ใช่คาบเรียน`;
    if (/locked\/archived/.test(raw)) return "ภาคเรียนนี้ถูกล็อกหรือเก็บถาวรแล้ว แก้ตารางไม่ได้";
    if (/no period_definitions/.test(raw)) return `ยังไม่ได้ตั้งค่าเวลาของ ${where}`;
    if (/room conflict/.test(raw)) {
      const all = await fetchDepartmentSchedule(scope.departmentId, scope.academicYear, scope.term).catch(() => []);
      const mine = selfEntryId ? entries.find((x) => x.id === selfEntryId) : undefined;
      const roomId = room ?? mine?.room_id ?? null;
      const lines = all
        .filter((e) => e.id !== selfEntryId && e.room_id === roomId && e.day_of_week === day && e.period_no === periodNo)
        .map((e) => `• ${subjectLabel(e.teaching_assignment.subject_id)} ${subjectName(e.teaching_assignment.subject_id)} · ${roomLabel(e.teaching_assignment.classroom_id)}`);
      return `ห้อง ${venueName(roomId) ?? ""} ถูกใช้แล้ว — ${where}${lines.length ? `\n${lines.join("\n")}` : ""}`;
    }
    if (!/schedule conflict/.test(raw)) return raw || "ไม่สำเร็จ";

    const all = await fetchDepartmentSchedule(scope.departmentId, scope.academicYear, scope.term).catch(() => []);
    const lines = all
      .filter(
        (e) =>
          e.id !== selfEntryId &&
          e.day_of_week === day &&
          e.period_no === periodNo &&
          ((whoKey(a) !== null && whoKey(e.teaching_assignment) === whoKey(a)) || e.teaching_assignment.classroom_id === a.classroom_id) &&
          !(a.group_id && e.teaching_assignment.group_id === a.group_id),
      )
      .map((e) => {
        const t = e.teaching_assignment;
        const why = [whoKey(a) !== null && whoKey(t) === whoKey(a) && "ครูมีคาบนี้แล้ว", t.classroom_id === a.classroom_id && "ห้องมีคาบนี้แล้ว"]
          .filter(Boolean)
          .join(" และ ");
        return `• ${subjectLabel(t.subject_id)} ${subjectName(t.subject_id)} · ${teacherLabel(t.teacher_id, t.external_teacher_id)} · ${roomLabel(t.classroom_id)} (${why})`;
      });
    return lines.length
      ? `ชนกับคาบที่จัดไว้แล้ว — ${where}\n${lines.join("\n")}`
      : `${where}: ครูหรือห้องมีคาบนี้แล้ว`;
  }

  const periodAt = useMemo(() => {
    const map = new Map<string, PeriodDefinition>();
    for (const p of periods) map.set(`${p.day_of_week}-${p.period_no}`, p);
    return map;
  }, [periods]);

  const entriesAt = useMemo(() => {
    const map = new Map<string, ScheduleEntryRow[]>();
    for (const e of entries) {
      const key = `${e.day_of_week}-${e.period_no}`;
      map.set(key, [...(map.get(key) ?? []), e]);
    }
    return map;
  }, [entries]);

  // Read-only phones get a one-day list instead of the 48rem grid (see below).
  const [pickedDay, setPickedDay] = useState<number | null>(null);
  const listDay = pickedDay ?? (days.includes(new Date().getDay()) ? new Date().getDay() : days[0] ?? 0);

  if (isLoading) {
    const skeletonDays = [1, 2, 3, 4, 5];
    return (
      <div
        className="overflow-x-auto rounded-lg border border-border bg-card"
        role="status"
        aria-label="กำลังโหลด"
      >
        <table className="w-full min-w-[40rem] table-fixed text-xs">
          <thead className="bg-muted text-left text-xs text-muted-foreground">
            <tr>
              <th className="w-12 px-2 py-2 font-medium">คาบ</th>
              {skeletonDays.map((d) => (
                <th key={d} className="px-2 py-2 text-center font-medium">
                  {DAY_LABEL[d] ?? d}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[0, 1, 2, 3, 4, 5].map((periodNo) => (
              <tr key={periodNo} className="border-t border-border align-top">
                <td className="px-2 py-2 text-center">
                  <Skeleton className="mx-auto h-3 w-4" />
                </td>
                {skeletonDays.map((d) => (
                  <td key={d} className="px-1 py-1">
                    <Skeleton className="h-6 rounded" />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  if (days.length === 0) {
    return (
      <EmptyState
        title="ไม่พบข้อมูล"
        description="ยังไม่ได้ตั้งค่าคาบเวลาของแผนกนี้ — ไปที่ตั้งค่าระบบ"
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
    <div className="sm:hidden">
        <div className="mb-3 flex gap-2" role="tablist">
          {days.map((d) => (
            <button
              key={d}
              type="button"
              role="tab"
              aria-selected={d === listDay}
              onClick={() => setPickedDay(d)}
              className={cn(
                "h-9 min-w-0 flex-1 truncate rounded-full px-2 text-[13px] font-medium transition-colors",
                d === listDay ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground",
              )}
            >
              {DAY_LABEL[d] ?? d}
            </button>
          ))}
        </div>
        <ul className="space-y-2">
          {periods
            .filter((pd) => pd.day_of_week === listDay)
            .sort((x, y) => x.period_no - y.period_no)
            .map((pd) => {
              const time = `${hhmm(pd.start_time)} – ${hhmm(pd.end_time)}`;
              if (pd.period_type === "break") {
                return (
                  <li key={pd.period_no} className="flex items-center justify-center gap-2 rounded-xl bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
                    <RestaurantIcon className="h-3.5 w-3.5" />
                    {pd.label} {time}
                  </li>
                );
              }
              const cell = entriesAt.get(`${listDay}-${pd.period_no}`) ?? [];
              return (
                <li key={pd.period_no} className="flex gap-3">
                  <div className="w-12 shrink-0 pt-2 text-center">
                    <p className="text-base font-semibold">{teachingOrdinal(periods, listDay, pd.period_no)}</p>
                    <p className="text-[10px] leading-tight text-muted-foreground">{hhmm(pd.start_time)}<br />{hhmm(pd.end_time)}</p>
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    {cell.length === 0 ? (
                      <p className="flex min-h-[4.25rem] items-center rounded-xl bg-muted/40 px-3 text-xs text-muted-foreground">ว่าง</p>
                    ) : (
                      groupCoTaught(cell, mode === "classroom").map((group) => {
                        const e = group[0]!;
                        const sid = e.teaching_assignment.subject_id;
                        return (
                          <TimetableCard
                            key={e.id}
                            tone={styling.color(sid, e.teaching_assignment.classroom_id)}
                            code={subjectLabel(sid)}
                            name={subjectName(sid)}
                            grade={gradePill(e.teaching_assignment.classroom_id)}
                            who={mode === "classroom" ? [...new Set(group.map((x) => teacherLabel(x.teaching_assignment.teacher_id, x.teaching_assignment.external_teacher_id)))] : undefined}
                            badge={{ className: styling.typeBadge(sid), title: styling.typeLabel(sid) }}
                            footer={
                              venueName(e.room_id) && (
                                <p className="truncate text-xs text-muted-foreground">{venueName(e.room_id)}</p>
                              )
                            }
                          />
                        );
                      })
                    )}
                  </div>
                </li>
              );
            })}
        </ul>
    </div>
    <div className="hidden min-h-0 flex-1 overflow-x-auto rounded-xl border border-border bg-card sm:block">
      <table className="h-full w-full min-w-[48rem] table-fixed border-collapse text-xs">
        <thead className="bg-muted/60 text-muted-foreground">
          <tr className="h-11">
            <th className="w-24 px-2 py-3 text-center font-medium">คาบ / เวลา</th>
            {days.map((d) => (
              <th key={d} className={cn("border-l border-border px-2 py-3 text-center font-medium", d === todayDow && "text-accent")}>
                {DAY_LABEL[d] ?? d}
                {d === todayDow && <span className="ml-1.5 rounded-full bg-accent-soft px-1.5 py-px text-[10px] font-semibold">วันนี้</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: maxPeriodNo }, (_, i) => i + 1).map((periodNo) => {
            const slots = days.map((d) => periodAt.get(`${d}-${periodNo}`));
            const first = slots.find(Boolean);
            const allBreak = slots.every((pd) => !pd || pd.period_type === "break");

            if (first && allBreak) {
              return (
                <tr key={periodNo} className="h-8 border-t border-border bg-muted/40">
                  <td colSpan={days.length + 1} className="px-2 py-2 text-center text-muted-foreground">
                    <span className="inline-flex items-center gap-2">
                      <RestaurantIcon className="h-3.5 w-3.5" />
                      {first.label} {hhmm(first.start_time)} – {hhmm(first.end_time)}
                    </span>
                  </td>
                </tr>
              );
            }

            return (
              <tr key={periodNo} className="border-t border-border align-top">
                <td className="bg-muted/40 px-2 py-2 text-center">
                  <p className="text-lg font-semibold tabular-nums text-foreground">
                    {slots.some((pd) => pd?.period_type === "teaching") ? displayNo(periodNo) : "—"}
                  </p>
                  {first && (
                    <p className="text-[11px] tabular-nums text-muted-foreground">
                      {hhmm(first.start_time)}–{hhmm(first.end_time)}
                    </p>
                  )}
                </td>
                {days.map((day, i) => {
                  const pd = slots[i];
                  const cellEntries = entriesAt.get(`${day}-${periodNo}`) ?? [];

                  if (!pd) return <td key={day} className="border-l border-border p-1" />;

                  if (pd.period_type === "break") {
                    return (
                      <td key={day} className="border-l border-border p-1">
                        <div className="rounded-lg bg-muted px-1.5 py-3 text-center text-muted-foreground">
                          {pd.label}
                        </div>
                      </td>
                    );
                  }

                  const cellKey = `${day}-${periodNo}`;
                  const canDrop = !!drag && (drag.day !== day || drag.periodNo !== periodNo);
                  return (
                    <td
                      key={day}
                      className={cn("group/cell border-l border-border p-0.5 transition-colors", day === todayDow && "bg-accent-soft/40", canDrop && overKey === cellKey && "bg-accent/15")}
                      onDragOver={(ev) => {
                        if (!canDrop) return;
                        ev.preventDefault();
                        setOverKey(cellKey);
                      }}
                      onDragLeave={() => setOverKey((k) => (k === cellKey ? null : k))}
                      onDrop={(ev) => {
                        ev.preventDefault();
                        if (!drag || !canDrop) return;
                        const ids = drag.ids;
                        setDrag(null);
                        setOverKey(null);
                        // a co-taught card moves all its teachers' periods together
                        void (async () => {
                          for (const id of ids) {
                            try {
                              await move.mutateAsync({ id, day_of_week: day, period_no: periodNo });
                            } catch (err) {
                              const moved = entries.find((x) => x.id === id)?.teaching_assignment;
                              const msg = await (moved ? explainFailure(err, moved, day, periodNo, id) : Promise.resolve(err instanceof Error ? err.message : "ไม่สำเร็จ"));
                              toast(`ย้ายคาบไม่ได้ — ${msg}`, "error", { durationMs: 8000 });
                              return;
                            }
                          }
                        })();
                      }}
                    >
                      <div className="flex h-full flex-col gap-0.5">
                        {groupCoTaught(cellEntries, mode === "classroom").map((group) => {
                          const e = group[0]!;
                          const subjectId = e.teaching_assignment.subject_id;
                          return (
                            <TimetableCard
                              key={e.id}
                              draggable={mayEdit}
                              onDragStart={(ev) => {
                                ev.dataTransfer.effectAllowed = "move";
                                ev.dataTransfer.setData("text/plain", e.id);
                                setDrag({ id: e.id, ids: group.map((x) => x.id), day, periodNo });
                              }}
                              onDragEnd={() => {
                                setDrag(null);
                                setOverKey(null);
                              }}
                              dragging={drag?.id === e.id}
                              className={cn(mayEdit && "cursor-grab transition-shadow hover:shadow-md active:cursor-grabbing")}
                              tone={styling.color(subjectId, e.teaching_assignment.classroom_id)}
                              code={subjectLabel(subjectId)}
                              name={subjectName(subjectId)}
                              grade={gradePill(e.teaching_assignment.classroom_id)}
                              who={mode === "classroom" ? [...new Set(group.map((x) => teacherLabel(x.teaching_assignment.teacher_id, x.teaching_assignment.external_teacher_id)))] : undefined}
                              badge={{ className: styling.typeBadge(subjectId), title: styling.typeLabel(subjectId) }}
                              action={
                                mayEdit && (
                                  <button
                                    type="button"
                                    aria-label="ลบคาบนี้"
                                    onClick={() => setDeleting(group.map((x) => x.id))}
                                    className="rounded-md p-1.5 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-current"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                )
                              }
                              footer={
                                mayEdit ? (
                                  <Select
                                    aria-label="ห้องเรียน"
                                    value={e.room_id ?? ""}
                                    onChange={(ev) => {
                                      const room_id = ev.target.value || null;
                                      // a co-taught card sets the room for every teacher's period
                                      void Promise.all(
                                        group.map((x) =>
                                          setRoom.mutateAsync({ id: x.id, room_id }).catch((err) =>
                                            explainFailure(err, x.teaching_assignment, day, periodNo, x.id, room_id).then((msg) => {
                                              toast(`ตั้งห้องไม่ได้ — ${msg}`, "error", { durationMs: 8000 });
                                            }),
                                          ),
                                        ),
                                      );
                                    }}
                                    className={cn("h-6 border-transparent bg-transparent px-1.5 text-xs text-muted-foreground hover:border-border md:text-xs", e.room_id && "text-foreground")}
                                  >
                                    <option value="">ไม่ระบุห้อง</option>
                                    {venues
                                      .filter((v) => v.is_active || v.id === e.room_id)
                                      .map((v) => (
                                        <option key={v.id} value={v.id}>
                                          {v.name}
                                        </option>
                                      ))}
                                  </Select>
                                ) : (
                                  venueName(e.room_id) && (
                                    <p className="truncate text-xs text-muted-foreground">{venueName(e.room_id)}</p>
                                  )
                                )
                              }
                            />
                          );
                        })}
                        {(ghostAt.get(cellKey) ?? []).map((g) => (
                          <div
                            key={g.id}
                            title={`${subjectName(g.teaching_assignment.subject_id)} — ${teacherLabel(g.teaching_assignment.teacher_id, g.teaching_assignment.external_teacher_id)}`}
                            className="truncate rounded-lg border border-dashed border-border bg-muted/40 px-2 py-1 text-[11px] text-muted-foreground opacity-60"
                          >
                            {subjectLabel(g.teaching_assignment.subject_id)} · {teacherLabel(g.teaching_assignment.teacher_id, g.teaching_assignment.external_teacher_id)} ·{" "}
                            {roomLabel(g.teaching_assignment.classroom_id)}
                          </div>
                        ))}
                        {mayEdit ? (
                          <button
                            type="button"
                            aria-label="เพิ่มคาบ"
                            onClick={() => setPlacing({ day, periodNo })}
                            className={cn(
                              "flex w-full items-center justify-center rounded-lg text-muted-foreground transition-[opacity,background-color,color] hover:bg-accent-soft hover:text-accent focus-visible:opacity-100",
                              // empty slot: a visible drop target; filled slot: a slim add row that only shows on hover
                              cellEntries.length === 0 && !ghostAt.has(cellKey)
                                ? "min-h-14 flex-1 border border-dashed border-border"
                                : "h-5 opacity-0 group-hover/cell:opacity-100 [@media(hover:none)]:opacity-100",
                            )}
                          >
                            <Plus className="h-3 w-3" />
                          </button>
                        ) : (
                          cellEntries.length === 0 &&
                          !ghostAt.has(cellKey) && (
                            <p className="flex flex-1 items-center justify-center py-4 text-muted-foreground">—</p>
                          )
                        )}
                      </div>
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>

      <PlaceSheet
        open={placing !== null}
        day={placing?.day ?? 0}
        periodNo={placing?.periodNo ?? 0}
        periodLabel={placing ? displayNo(placing.periodNo) : 0}
        subjectName={subjectName}
        styling={styling}
        explainFailure={explainFailure}
        candidates={candidates}
        entries={entries}
        freeSource={freeSource}
        mode={mode}
        subjectLabel={subjectLabel}
        teacherLabel={teacherLabel}
        roomLabel={roomLabel}
        venues={venues}
        onClose={() => setPlacing(null)}
      />
    </div>
    <TimetableLegend action={legendAction} />
    <ConfirmDialog
      open={deleting !== null}
      title="ลบคาบนี้ออกจากตาราง?"
      description={deleting && deleting.length > 1 ? `คาบนี้สอนร่วมกัน ${deleting.length} คน จะลบของทุกคนออกพร้อมกัน` : undefined}
      pending={del.isPending}
      onCancel={() => setDeleting(null)}
      onConfirm={() => {
        const ids = deleting ?? [];
        void (async () => {
          for (const id of ids) {
            try {
              await del.mutateAsync(id);
            } catch (err) {
              toast(`ลบคาบไม่ได้ — ${err instanceof Error ? err.message : "ไม่สำเร็จ"}`, "error", { durationMs: 8000 });
              break;
            }
          }
          setDeleting(null);
        })();
      }}
    />
    </div>
  );
}

/** Only the optional action (e.g. a button) sits under the grid; the colour key was removed. */
function TimetableLegend({ action }: { action?: ReactNode }) {
  return action ? <div className="flex justify-end">{action}</div> : null;
}

type PlaceFilter = "all" | "open" | "done" | "free";
/** Classroom view only: every placed entry of the department and the people who could teach, for the "free teachers" tab. */
type FreeSource = { entries: ScheduleEntryRow[]; roster: { key: string; name: string }[] };

function PlaceSheet({
  open,
  day,
  periodNo,
  periodLabel,
  candidates,
  entries,
  freeSource,
  mode,
  subjectLabel,
  subjectName,
  teacherLabel,
  roomLabel,
  venues,
  styling,
  explainFailure,
  onClose,
}: {
  freeSource?: FreeSource;
  open: boolean;
  day: number;
  periodNo: number;
  /** Number shown to the user (teaching periods only); periodNo is the DB slot. */
  periodLabel: number;
  candidates: TeachingAssignment[];
  entries: ScheduleEntryRow[];
  mode: "classroom" | "teacher";
  subjectLabel: (id: string) => string;
  subjectName: (id: string) => string;
  teacherLabel: (id: string | null, externalId?: string | null) => string;
  roomLabel: (id: string) => string;
  venues: Room[];
  styling: TimetableStyling;
  explainFailure: (
    err: unknown,
    a: Pick<TeachingAssignment, "teacher_id" | "external_teacher_id" | "classroom_id" | "group_id">,
    day: number,
    periodNo: number,
    selfEntryId?: string,
    room?: string | null,
  ) => Promise<string>;
  onClose: () => void;
}) {
  const toast = useToast();
  const create = useCreateScheduleEntry();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<PlaceFilter>("all");
  const [sort, setSort] = useState<"code" | "left">("code");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [placing, setPlacing] = useState(false);
  const [roomId, setRoomId] = useState("");

  useEffect(() => {
    if (!open) return;
    setRoomId("");
    setSearch("");
    setFilter("all");
    setSelected(new Set());
  }, [open]);

  const countOf = (assignmentId: string) => entries.filter((e) => e.teaching_assignment_id === assignmentId).length;
  const isDone = (a: TeachingAssignment) => countOf(a.id) >= a.periods_per_week;
  const doneCount = candidates.filter(isDone).length;

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    return candidates
      .filter((a) => (filter === "all" ? true : filter === "done" ? isDone(a) : !isDone(a)))
      .filter((a) => !q || `${subjectLabel(a.subject_id)} ${subjectName(a.subject_id)}`.toLowerCase().includes(q))
      .sort((a, b) =>
        sort === "left"
          ? b.periods_per_week - countOf(b.id) - (a.periods_per_week - countOf(a.id))
          : subjectLabel(a.subject_id).localeCompare(subjectLabel(b.subject_id), "th", { numeric: true }),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidates, entries, search, filter, sort]);

  // Teachers with nothing in this slot, those who teach here first. Other departments' clashes are still caught by the server.
  const freeGroups = useMemo(() => {
    if (!freeSource) return [];
    const busy = new Set(
      freeSource.entries.filter((e) => e.day_of_week === day && e.period_no === periodNo).flatMap((e) => whoKey(e.teaching_assignment) ?? []),
    );
    const q = search.trim().toLowerCase();
    return freeSource.roster
      .filter((t) => !busy.has(t.key))
      .map((t) => ({ ...t, items: candidates.filter((a) => whoKey(a) === t.key && !isDone(a)) }))
      .filter((t) => !q || t.name.toLowerCase().includes(q) || t.items.some((a) => `${subjectLabel(a.subject_id)} ${subjectName(a.subject_id)}`.toLowerCase().includes(q)))
      .sort((a, b) => Number(b.items.length > 0) - Number(a.items.length > 0) || a.name.localeCompare(b.name, "th"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [freeSource, candidates, entries, day, periodNo, search]);

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  async function placeSelected() {
    setPlacing(true);
    const ids = [...selected];
    const results = await Promise.allSettled(
      ids.map((id) => create.mutateAsync({ teaching_assignment_id: id, day_of_week: day, period_no: periodNo, room_id: roomId || null })),
    );
    setPlacing(false);
    const failed = await Promise.all(
      results.flatMap((r, i) => {
        if (r.status !== "rejected") return [];
        const assignment = candidates.find((x) => x.id === ids[i])!;
        return [explainFailure(r.reason, assignment, day, periodNo, undefined, roomId || null).then((msg) => `${subjectLabel(assignment.subject_id)}: ${msg}`)];
      }),
    );
    if (failed.length === 0) {
      toast(`วางคาบสำเร็จ ${ids.length} รายวิชา`);
      onClose();
      return;
    }
    toast(`วางคาบไม่ได้\n${failed.join("\n\n")}`, "error", { durationMs: 8000 });
    // keep only the ones that failed selected so the user can fix and retry
    setSelected(new Set(ids.filter((_, i) => results[i]!.status === "rejected")));
  }

  const renderCard = (a: TeachingAssignment) => {
            const count = countOf(a.id);
            const full = count >= a.periods_per_week;
            const checked = selected.has(a.id);
            return (
              <li key={a.id}>
                <button
                  type="button"
                  onClick={() => toggle(a.id)}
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
                  <span className={cn("flex h-11 w-11 shrink-0 items-center justify-center rounded-xl", styling.color(a.subject_id, a.classroom_id))}>
                    <BookIcon className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1 font-sarabun leading-tight">
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      {subjectLabel(a.subject_id)}
                      <span className={cn("rounded-full px-1.5 py-px text-[10px]", styling.typeBadge(a.subject_id))}>
                        {styling.typeLabel(a.subject_id)}
                      </span>
                    </p>
                    <p className="truncate text-sm font-medium text-foreground">{subjectName(a.subject_id)}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {mode === "classroom" ? teacherLabel(a.teacher_id, a.external_teacher_id) : roomLabel(a.classroom_id)}
                    </p>
                  </div>
                  <div className="shrink-0 text-center leading-tight">
                    <p
                      className={cn(
                        "rounded-lg px-3 py-1 text-sm font-semibold",
                        full ? "bg-warning/15 text-warning" : "bg-success/15 text-success",
                      )}
                    >
                      {count}/{a.periods_per_week}
                    </p>
                    <p className="mt-0.5 text-[11px] text-muted-foreground">วางแล้ว</p>
                  </div>
                </button>
              </li>
            );
  };

  const tabs: [PlaceFilter, string, number][] = [
    ["all", "ทั้งหมด", candidates.length],
    ["open", "ยังไม่ครบ", candidates.length - doneCount],
    ["done", "ครบแล้ว", doneCount],
    ...(freeSource ? ([["free", "ครูที่ว่าง", freeGroups.length]] as [PlaceFilter, string, number][]) : []),
  ];

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={`วางคาบ — ${DAY_LABEL[day] ?? day} คาบ ${periodLabel}`}
      description="เลือกวิชาที่ต้องการวางคาบในวันและเวลาที่กำหนด"
      footer={
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs text-muted-foreground">เลือกแล้ว {selected.size} รายวิชา</p>
          {selected.size > 0 && (
            <button type="button" onClick={() => setSelected(new Set())} className="text-xs text-accent hover:underline">
              ล้างการเลือก
            </button>
          )}
          <div className="ml-auto flex gap-2">
            <Button variant="outline" onClick={onClose}>
              ยกเลิก
            </Button>
            <Button onClick={placeSelected} disabled={selected.size === 0 || placing}>
              {placing ? <Spinner className="h-3 w-3" /> : (
                <>
                  <CalendarIcon className="h-3.5 w-3.5" />
                  วางคาบที่เลือก
                </>
              )}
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
            placeholder="ค้นหารหัสวิชา หรือชื่อวิชา..."
            aria-label="ค้นหาวิชา"
          />
        </div>

        <div className="scrollbar-hidden -mx-1 flex gap-2 overflow-x-auto px-1 py-1">
            {tabs.map(([key, label, n]) => (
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
        <Select className="w-full" value={roomId} onChange={(e) => setRoomId(e.target.value)} aria-label="ห้องเรียน">
          <option value="">ไม่ระบุห้อง</option>
          {venues.filter((v) => v.is_active).map((v) => (
            <option key={v.id} value={v.id}>
              {v.name}
            </option>
          ))}
        </Select>
        <div>
          <Select
            className="w-full"
            value={sort}
            onChange={(e) => setSort(e.target.value as "code" | "left")}
            aria-label="เรียงลำดับ"
          >
            <option value="code">เรียงตาม รหัสวิชา</option>
            <option value="left">เรียงตาม คาบที่เหลือ</option>
          </Select>
        </div>

        <ul className="space-y-2">
          {filter === "free"
            ? freeGroups.map((t) => (
                <li key={t.key} className="space-y-2">
                  <p className={cn("px-1 pt-1 text-xs font-medium", t.items.length ? "text-foreground" : "text-muted-foreground/60")}>
                    {t.name} <span className="font-normal text-success">ว่าง</span>
                    {t.items.length === 0 && <span className="ml-1.5 font-normal">· ไม่มีภาระงานในห้องนี้</span>}
                  </p>
                  {t.items.length > 0 && <ul className="space-y-2">{t.items.map(renderCard)}</ul>}
                </li>
              ))
            : shown.map(renderCard)}
          {(filter === "free" ? freeGroups.length === 0 : shown.length === 0) && (
            <li className="py-8 text-center text-sm text-muted-foreground">
              {candidates.length === 0
                ? "ยังไม่มีภาระงานสอนให้วาง — ไปมอบหมายที่หน้าภาระงานสอนก่อน"
                : "ไม่พบวิชาที่ตรงเงื่อนไข"}
            </li>
          )}
        </ul>
      </div>
    </Sheet>
  );
}

/** Pick a day and a teaching period: every teacher of the department with no class in that slot. */
function FreeTeachersSheet({
  open,
  onOpenChange,
  departmentId,
  academicYear,
  term,
  teachers,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  departmentId: string;
  academicYear: number;
  term: number | null;
  teachers: ProfileRow[];
}) {
  const { data: periods = [] } = useDepartmentPeriods(departmentId);
  const { data: entries = [], isLoading } = useDepartmentSchedule(departmentId, academicYear, term, open);
  const { data: assignments = [] } = useDepartmentTeachingAssignments(departmentId, academicYear, term);
  const { data: externals = [] } = useExternalTeachers();
  const [day, setDay] = useState(1);
  const [pickedNo, setPickedNo] = useState<number | null>(null);

  // Same numbering as the grid: teaching periods counted across the days, so "คาบ 3" means the same row everywhere.
  const teachingNos = [...new Set(periods.filter((p) => p.period_type === "teaching").map((p) => p.period_no))].sort((a, b) => a - b);
  const periodNo = pickedNo ?? teachingNos[0] ?? 0;
  const labelOf = (no: number) => teachingNos.indexOf(no) + 1;

  const busy = new Set(entries.filter((e) => e.day_of_week === day && e.period_no === periodNo).flatMap((e) => whoKey(e.teaching_assignment) ?? []));
  const usedExternals = new Set(assignments.flatMap((a) => (a.external_teacher_id ? [a.external_teacher_id] : [])));
  const roster = [
    ...teachers.map((t) => ({ key: t.id, name: profileFullName(t) })),
    ...externals.filter((x) => usedExternals.has(x.id)).map((x) => ({ key: EXT + x.id, name: x.name })),
  ];
  const free = roster.filter((t) => !busy.has(t.key)).sort((a, b) => a.name.localeCompare(b.name, "th"));

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="ครูว่างคาบนี้"
      description="เลือกวันและคาบ เพื่อดูครูที่ไม่มีคาบสอนในเวลานั้น"
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="วัน">
            <Select value={day} onChange={(e) => setDay(Number(e.target.value))}>
              {ALL_DAYS.map((d) => (
                <option key={d} value={d}>
                  {DAY_LABEL[d]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="คาบ">
            <Select value={periodNo} onChange={(e) => setPickedNo(Number(e.target.value))}>
              {teachingNos.map((no) => (
                <option key={no} value={no}>
                  คาบ {labelOf(no)}
                </option>
              ))}
            </Select>
          </Field>
        </div>

        {isLoading ? (
          <Spinner />
        ) : free.length === 0 ? (
          <p className="rounded-xl bg-muted px-3 py-4 text-center text-sm text-muted-foreground">ไม่มีครูว่างในคาบนี้</p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {free.map((t) => (
              <li key={t.key} className="px-3 py-2 text-sm">
                {t.name}
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-muted-foreground">
          ว่าง {free.length} จาก {roster.length} คน
        </p>
      </div>
    </Sheet>
  );
}

function RoomsSheet({ open, onOpenChange, departmentId }: { open: boolean; onOpenChange: (o: boolean) => void; departmentId: string }) {
  const { data: rooms = [] } = useRooms(departmentId);
  const save = useSaveRoom();
  const toast = useToast();
  const [name, setName] = useState("");
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);

  const run = (r: Parameters<typeof save.mutate>[0], done?: () => void) =>
    save.mutate(r, {
      onSuccess: done,
      onError: (err) => toast(/duplicate key/.test(err.message) ? "มีห้องชื่อนี้แล้ว" : err.message, "error"),
    });

  const sorted = useMemo(() => [...rooms].sort((a, b) => a.name.localeCompare(b.name, "th", { numeric: true })), [rooms]);
  const shown = sorted.filter((r) => r.name.toLowerCase().includes(search.trim().toLowerCase()));
  const activeCount = rooms.filter((r) => r.is_active).length;

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="จัดการห้อง"
      description="ห้องที่ใช้เรียนจริง เช่น 305, ห้องแล็บวิทย์ ปิดห้องที่เลิกใช้แล้วได้โดยไม่กระทบคาบเดิม"
      footer={
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const n = name.trim();
            if (n) run({ department_id: departmentId, name: n }, () => setName(""));
          }}
        >
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="ชื่อห้องใหม่ เช่น PB-306" aria-label="ชื่อห้องใหม่" />
          <Button type="submit" disabled={!name.trim() || save.isPending}>
            <Plus className="h-3.5 w-3.5" />
            เพิ่มห้อง
          </Button>
        </form>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input type="search" className="pl-9" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="ค้นหาห้อง..." aria-label="ค้นหาห้อง" />
          </div>
          <p className="shrink-0 rounded-full bg-muted px-3 py-1.5 text-xs text-muted-foreground">
            ใช้งาน {activeCount}/{rooms.length}
          </p>
        </div>

        <ul className="grid grid-cols-2 gap-2">
          {shown.map((r) => (
            <li
              key={r.id}
              className={cn(
                "flex items-center gap-2 rounded-xl border p-2.5 pl-3 transition-colors",
                r.is_active ? "border-border bg-card" : "border-transparent bg-muted/50",
              )}
            >
              {editing?.id === r.id ? (
                <Input
                  autoFocus
                  className="h-8"
                  value={editing.name}
                  onChange={(e) => setEditing({ id: r.id, name: e.target.value })}
                  onBlur={() => {
                    const n = editing.name.trim();
                    setEditing(null);
                    if (n && n !== r.name) run({ id: r.id, department_id: departmentId, name: n });
                  }}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                  aria-label="ชื่อห้อง"
                />
              ) : (
                <button
                  type="button"
                  title="กดเพื่อเปลี่ยนชื่อ"
                  onClick={() => setEditing({ id: r.id, name: r.name })}
                  className="min-w-0 flex-1 text-left leading-tight"
                >
                  <span className={cn("block truncate text-sm font-medium", !r.is_active && "text-muted-foreground")}>{r.name}</span>
                  <span className="block text-[11px] text-muted-foreground">{r.is_active ? "ใช้งาน" : "ปิดใช้งาน"}</span>
                </button>
              )}
              <Switch
                size="xs"
                checked={r.is_active}
                onChange={(v) => run({ id: r.id, department_id: departmentId, name: r.name, is_active: v })}
                label={`เปิดใช้ห้อง ${r.name}`}
              />
            </li>
          ))}
        </ul>
        {shown.length === 0 && (
          <p className="py-8 text-center text-sm text-muted-foreground">{rooms.length === 0 ? "ยังไม่มีห้อง — เพิ่มห้องแรกด้านล่าง" : "ไม่พบห้องที่ค้นหา"}</p>
        )}
      </div>
    </Sheet>
  );
}

const lineTab = (active: boolean, grow = false) =>
  cn(
    "inline-flex h-8 min-w-0 items-center justify-center border-b-2 px-3 text-xs font-medium transition-colors -mb-px",
    grow ? "flex-1" : "shrink-0",
    active
      ? "border-foreground text-foreground"
      : "border-transparent text-muted-foreground hover:text-foreground",
  );
