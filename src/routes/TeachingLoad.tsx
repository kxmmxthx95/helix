import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useAuth } from "@/auth/AuthProvider";
import {
  BookIcon,
  CalendarIcon,
  CheckboxIcon,
  ChevronBack,
  ChevronForward,
  LinkIcon,
  Plus,
  Search,
  SquareIcon,
  UnlinkIcon,
  Users,
  X,
} from "@/components/icons";
import { AddExternalTeacher, ExternalTeacherActions } from "@/components/ExternalTeacherPanel";
import { Sheet } from "@/components/Sheet";
import { TeacherHandoverSheet } from "@/components/TeacherHandoverSheet";
import { useToast } from "@/components/Toast";
import {
  Avatar,
  Button,
  Card,
  EmptyState,
  Field,
  Input,
  Select,
  Skeleton,
  Spinner,
  Switch,
} from "@/components/ui";
import { avatarUrl } from "@/hooks/useAvatar";
import { useExternalTeachers } from "@/hooks/useExternalTeachers";
import { EXT, whoKey } from "@/lib/externalTeacher";
import { useAcademicTerms, useActiveAcademicYear, useCurrentTerm } from "@/hooks/useAcademicTerms";
import { useLearningAreas, useSubjects } from "@/hooks/useCurriculum";
import { useSubjectColors } from "@/hooks/useSubjectColors";
import {
  useCurriculumSubjectsAtGrade,
  useGradeLevels,
} from "@/hooks/useCurriculumStructure";
import {
  useDepartments,
  useProfiles,
  type ProfileRow,
} from "@/hooks/useProfiles";
import { useDepartmentSettings } from "@/hooks/useSettings";
import { useClassroomsByDepartment } from "@/hooks/useStatusManagement";
import {
  useCreateTeachingAssignment,
  useDeleteTeachingAssignment,
  useDepartmentTeachingAssignments,
  useLinkAssignments,
  useUnlinkAssignmentGroup,
  useUpdateAssignmentTeacher,
  useUpdateTeachingAssignmentPeriods,
} from "@/hooks/useTeachingLoad";
import { profileFullName, type Classroom, type GradeLevel, type Subject, type TeachingAssignment } from "@/lib/database.types";
import { gradeShortLabel, levelTone } from "@/lib/gradeLevels";
import { canManage, canManageAcademic, isDeptHead, isOrgWide } from "@/lib/roles";
import { cn } from "@/lib/utils";

const AREA_TONES = [
  "bg-accent/10 text-accent",
  "bg-success/15 text-success",
  "bg-purple-500/10 text-purple-500",
  "bg-warning/15 text-warning",
  "bg-pink-500/10 text-pink-500",
];

const TERM_LABEL: Record<number, string> = { 1: "ภาคเรียน 1", 2: "ภาคเรียน 2" };

/** Pseudo teacher id for the list entry that holds activity subjects with no teacher (teacher_id = null). */
const NO_TEACHER = "__none__";
const NO_TEACHER_LABEL = "ไม่มีครู (กิจกรรม)";
const teacherKey = (a: Pick<TeachingAssignment, "teacher_id" | "external_teacher_id">) => whoKey(a) ?? NO_TEACHER;

export function TeachingLoad() {
  const { profile: me } = useAuth();
  const { data: departments = [] } = useDepartments();
  const orgWide = me ? isOrgWide(me.roles) : false;
  const mayEdit = me ? canManage(me.roles) : false;
  const academic = me ? canManageAcademic(me.roles) : false;

  const [pickedDept, setPickedDept] = useState("");
  const [selectedTeacherId, setSelectedTeacherId] = useState("");

  const departmentId = orgWide ? pickedDept : (me?.department_id ?? "");
  const { data: currentTerm } = useCurrentTerm(departmentId || null);
  const [pickedTerm, setTerm] = useState<1 | 2 | null>(null);
  const term = pickedTerm ?? currentTerm?.term ?? 1;
  const department = departments.find((d) => d.id === departmentId);
  const splitsByTerm = department?.code === "SEC";

  const { data: activeYear } = useActiveAcademicYear(departmentId || null);
  const academicYear = activeYear ?? new Date().getFullYear() + 543;
  const { data: deptSettings } = useDepartmentSettings(departmentId || null);

  if (!me || (!orgWide && !isDeptHead(me.roles))) {
    return (
      <Card className="text-sm text-muted-foreground">
        ไม่มีสิทธิ์เข้าถึงเมนูนี้
      </Card>
    );
  }

  return (
    <div className="page-fill">
      <div className="flex shrink-0 flex-wrap items-center gap-3">
        {orgWide && departments.length > 0 && (
          <Select
            className="w-auto min-w-[10rem]"
            value={pickedDept}
            onChange={(e) => {
              setPickedDept(e.target.value);
              setSelectedTeacherId("");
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
        )}

        {splitsByTerm ? (
          <div role="tablist" aria-label="ภาคเรียน" className="flex shrink-0 rounded-lg bg-muted p-0.5">
            {[1, 2].map((t) => (
              <button
                key={t}
                type="button"
                role="tab"
                aria-selected={term === t}
                onClick={() => setTerm(t as 1 | 2)}
                className={cn(
                  "flex h-9 items-center justify-center rounded-md px-3.5 text-[13px] font-medium transition-colors md:h-7",
                  term === t ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {TERM_LABEL[t]}/{academicYear}
              </button>
            ))}
          </div>
        ) : (
          departmentId && (
            <span className="inline-flex h-8 items-center gap-2 rounded-lg border border-border px-3 text-xs">
              <CalendarIcon className="h-3.5 w-3.5" />
              ปีการศึกษา {academicYear}
            </span>
          )
        )}
      </div>

      {!departmentId ? (
        <div className="flex flex-1 items-center justify-center">
          <EmptyState
            title="เลือกแผนก"
            description="เลือกแผนกเพื่อดูภาระงานสอน"
            icon={Users}
          />
        </div>
      ) : (
        <TeachingLoadBoard
          departmentId={departmentId}
          academicYear={academicYear}
          term={splitsByTerm ? term : null}
          minPeriods={deptSettings?.min_periods_per_week ?? null}
          maxPeriods={deptSettings?.max_periods_per_week ?? null}
          mayEdit={mayEdit}
          academic={academic}
          selectedTeacherId={selectedTeacherId}
          onSelectTeacher={setSelectedTeacherId}
        />
      )}
    </div>
  );
}

function loadStatus(
  total: number,
  min: number | null,
  max: number | null,
): "low" | "high" | "ok" {
  if (min !== null && total < min) return "low";
  if (max !== null && total > max) return "high";
  return "ok";
}

/** Load vs the department's min/max rule: fill = periods, tick = minimum. Hidden when the department sets no rule. */
function LoadMeter({ value, min, max, className }: { value: number; min: number | null; max: number | null; className?: string }) {
  if (min === null && max === null) return null;
  const cap = Math.max(max ?? 0, min ?? 0, value, 1);
  const pct = (n: number) => `${Math.min(100, (n / cap) * 100)}%`;
  const state = loadStatus(value, min, max);
  return (
    <div role="img" aria-label={`${value} คาบ/สัปดาห์`} className={cn("relative h-1.5 overflow-hidden rounded-full bg-border", className)}>
      <div
        className={cn("h-full rounded-full", state === "ok" ? "bg-success" : state === "low" ? "bg-warning" : "bg-destructive")}
        style={{ width: pct(value) }}
      />
      {min !== null && <span className="absolute inset-y-0 w-px bg-foreground/40" style={{ left: pct(min) }} />}
    </div>
  );
}

type TeacherSortKey = "name" | "code" | "load";

function TeachingLoadBoard({
  departmentId,
  academicYear,
  term,
  minPeriods,
  maxPeriods,
  mayEdit,
  academic,
  selectedTeacherId,
  onSelectTeacher,
}: {
  departmentId: string;
  academicYear: number;
  term: number | null;
  minPeriods: number | null;
  maxPeriods: number | null;
  mayEdit: boolean;
  /** May create/hand over teacherless activities (the academic group, not ธุรการ). */
  academic: boolean;
  selectedTeacherId: string;
  onSelectTeacher: (id: string) => void;
}) {
  const { data: teachers = [] } = useProfiles({
    search: "",
    departmentId,
    role: "teacher",
    active: "true",
  });
  // Teachers who left (is_active = false) but still hold rows: kept in the list so the load can be handed over.
  const { data: inactiveTeachers = [] } = useProfiles({
    search: "",
    departmentId,
    role: "teacher",
    active: "false",
  });
  const { data: terms = [] } = useAcademicTerms(departmentId);
  const { data: externals = [] } = useExternalTeachers();
  const [handing, setHanding] = useState(false);
  const { data: assignments = [], isLoading } =
    useDepartmentTeachingAssignments(departmentId, academicYear, term);
  const del = useDeleteTeachingAssignment();
  const toast = useToast();
  const { data: learningAreas = [] } = useLearningAreas();
  const [search, setSearch] = useState("");
  const [listOpen, setListOpen] = useState(true);
  const [showLeavers, setShowLeavers] = useState(false);
  const [sortKey, setSortKey] = useState<TeacherSortKey>("name");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  const totalByTeacher = useMemo(() => {
    const totals = new Map<string, number>();
    for (const a of assignments) {
      const k = teacherKey(a);
      if (k !== NO_TEACHER) totals.set(k, (totals.get(k) ?? 0) + a.periods_per_week);
    }
    return totals;
  }, [assignments]);

  const sortedTeachers = useMemo(() => {
    const list = [...teachers];
    const dir = sortDir === "asc" ? 1 : -1;
    list.sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case "name":
          cmp = profileFullName(a).localeCompare(profileFullName(b), "th");
          break;
        case "code":
          cmp = (a.teacher_code ?? "").localeCompare(
            b.teacher_code ?? "",
            "th",
            { numeric: true },
          );
          break;
        case "load":
          cmp =
            (totalByTeacher.get(a.id) ?? 0) - (totalByTeacher.get(b.id) ?? 0);
          break;
      }
      return cmp * dir;
    });
    return list;
  }, [teachers, sortKey, sortDir, totalByTeacher]);

  const noTeacher = selectedTeacherId === NO_TEACHER;
  const selectedExternal = externals.find((x) => EXT + x.id === selectedTeacherId);
  const leavers = useMemo(
    () => inactiveTeachers.filter((t) => assignments.some((a) => a.teacher_id === t.id)),
    [inactiveTeachers, assignments],
  );
  const selectedTeacher = [...teachers, ...leavers].find((t) => t.id === selectedTeacherId);
  const leaverIds = new Set(leavers.map((t) => t.id));
  // The DB refuses to touch a locked/archived term (0018); do not offer the handover there.
  const termLocked = terms.some(
    (t) =>
      t.academic_year === academicYear &&
      (term === null || t.term_type === (term === 1 ? "term1" : "term2")) &&
      (t.status === "locked" || t.status === "archived"),
  );
  const teacherlessCount = assignments.filter((a) => teacherKey(a) === NO_TEACHER).length;
  const { data: classrooms = [] } = useClassroomsByDepartment(departmentId);
  const { data: gradeLevels = [] } = useGradeLevels(departmentId);
  const { data: allSubjects = [] } = useSubjects({
    search: "",
    departmentId,
    learningAreaId: "",
    gradeLevelId: "",
    term: "",
    subjectType: "",
    includeInactive: true,
  });
  // ระดับชั้น → ห้อง → รหัสวิชา
  const rows = useMemo(() => {
    const classroomById = new Map(classrooms.map((c) => [c.id, c]));
    const gradeOrder = new Map(gradeLevels.map((g) => [g.id, g.sort_order]));
    const code = new Map(allSubjects.map((x) => [x.id, x.code]));
    const key = (a: TeachingAssignment) => {
      const c = classroomById.get(a.classroom_id);
      return [
        gradeOrder.get(c?.grade_level_id ?? "") ?? 0,
        c?.name ?? "",
        code.get(a.subject_id) ?? "",
      ] as const;
    };
    return assignments
      .filter((a) => teacherKey(a) === selectedTeacherId)
      .sort((x, y) => {
        const [gx, cx, sx] = key(x);
        const [gy, cy, sy] = key(y);
        return (
          gx - gy ||
          cx.localeCompare(cy, "th", { numeric: true }) ||
          sx.localeCompare(sy, "th", { numeric: true })
        );
      });
  }, [assignments, selectedTeacherId, classrooms, gradeLevels, allSubjects]);
  const handoverLabel = (a: TeachingAssignment) => {
    const c = classrooms.find((x) => x.id === a.classroom_id);
    const g = gradeLevels.find((x) => x.id === c?.grade_level_id);
    const sub = allSubjects.find((x) => x.id === a.subject_id);
    return {
      title: sub?.name_th ?? "—",
      code: sub?.code ?? "—",
      room: c ? `${g ? gradeShortLabel(g.code) : "—"}/${c.name}` : "—",
      periods: a.periods_per_week,
    };
  };
  const areaName = (t: ProfileRow) =>
    learningAreas.find((l) => l.id === t.learning_area_id)?.name ?? "—";

  const subjectCountByTeacher = useMemo(() => {
    const counts = new Map<string, number>();
    for (const a of assignments) {
      const k = teacherKey(a);
      if (k !== NO_TEACHER) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return counts;
  }, [assignments]);

  const q = search.trim().toLowerCase();
  const visibleTeachers = q
    ? sortedTeachers.filter((t) =>
        `${profileFullName(t)} ${t.teacher_code ?? ""}`
          .toLowerCase()
          .includes(q),
      )
    : sortedTeachers;
  // Leavers are hidden unless asked for (or selected), so a teacher whose load is not handed over stays out of sight.
  const leaversShown = (showLeavers || leavers.some((t) => t.id === selectedTeacherId) ? leavers : []).filter(
    (t) => !q || profileFullName(t).toLowerCase().includes(q),
  );

  const totalPeriods = rows.reduce((sum, a) => sum + a.periods_per_week, 0);
  const classroomCount = new Set(rows.map((a) => a.classroom_id)).size;
  // no min/max for activities without a teacher or for ครูพิเศษ (paid by the hour, not by the school's load rule)
  const loadState = noTeacher || selectedExternal ? "ok" : loadStatus(totalPeriods, minPeriods, maxPeriods);
  // Teacher picker for activities gets its own column so every row keeps one height.
  const showTeacherCol =
    academic && mayEdit && rows.some((a) => allSubjects.find((x) => x.id === a.subject_id)?.subject_type === "activity");
  const extQ = search.trim().toLowerCase();
  const visibleExternals = extQ ? externals.filter((x) => x.name.toLowerCase().includes(extQ)) : externals;

  return (
    <div className={cn("grid min-h-0 flex-1 gap-4 lg:items-stretch", listOpen ? "lg:grid-cols-[22rem_minmax(0,1fr)]" : "lg:grid-cols-[4rem_minmax(0,1fr)]")}>
      {!listOpen && (
        <div className="table-panel hidden items-center gap-2 py-3 lg:flex">
          <Button variant="ghost" size="icon" aria-label="แสดงรายชื่อครู" title="แสดงรายชื่อครู" onClick={() => setListOpen(true)}>
            <ChevronForward className="h-3.5 w-3.5" />
          </Button>
          <ul className="table-panel-scroll scrollbar-hidden flex flex-col items-center gap-1.5 px-1">
            {[
              ...((academic || teacherlessCount > 0)
                ? [{ key: NO_TEACHER, name: NO_TEACHER_LABEL, node: <span className="flex h-9 w-9 items-center justify-center rounded-full bg-muted text-muted-foreground"><Users className="h-4 w-4" /></span> }]
                : []),
              ...[...leaversShown, ...visibleTeachers].map((t) => ({ key: t.id, name: profileFullName(t), node: <Avatar name={profileFullName(t)} src={avatarUrl(t)} className="h-9 w-9" /> })),
              ...visibleExternals.map((x) => ({ key: EXT + x.id, name: x.name, node: <Avatar name={x.name} className="h-9 w-9" /> })),
            ].map((x) => (
              <li key={x.key}>
                <button
                  type="button"
                  title={x.name}
                  aria-label={x.name}
                  aria-current={selectedTeacherId === x.key}
                  onClick={() => onSelectTeacher(x.key)}
                  className={cn("rounded-full p-0.5 ring-2 transition-colors", selectedTeacherId === x.key ? "ring-accent" : "ring-transparent hover:ring-border")}
                >
                  {x.node}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className={cn("table-panel", !listOpen && "lg:hidden")}>
        <div className="shrink-0 space-y-3 border-b border-border p-3">
          <div className="flex gap-2">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="pl-9"
                placeholder="ค้นหาชื่อครู..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="ค้นหาครู"
              />
            </div>
            <Button variant="outline" size="icon" className="hidden shrink-0 lg:inline-flex" aria-label="ซ่อนรายชื่อครู" title="ซ่อนรายชื่อครู" onClick={() => setListOpen(false)}>
              <ChevronBack className="h-3 w-3" />
            </Button>
          </div>
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>ครูทั้งหมด {teachers.length} คน</span>
            <Select
              className="w-auto min-w-[8.5rem]"
              value={`${sortKey}:${sortDir}`}
              onChange={(e) => {
                const [k, d] = e.target.value.split(":");
                setSortKey(k as TeacherSortKey);
                setSortDir(d as "asc" | "desc");
              }}
              aria-label="เรียงลำดับ"
            >
              <option value="name:asc">เรียงตาม ชื่อ A-Z</option>
              <option value="name:desc">เรียงตาม ชื่อ Z-A</option>
              <option value="code:asc">เรียงตาม รหัส</option>
              <option value="load:desc">ภาระงานมาก-น้อย</option>
              <option value="load:asc">ภาระงานน้อย-มาก</option>
            </Select>
          </div>
          {leavers.length > 0 && (
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <input type="checkbox" checked={showLeavers} onChange={(e) => setShowLeavers(e.target.checked)} />
              แสดงครูที่ย้ายออก ({leavers.length})
            </label>
          )}
        </div>

        <ul className="table-panel-scroll scrollbar-hidden space-y-1 p-2">
          {(academic || teacherlessCount > 0) && (
            <li>
              <button
                type="button"
                onClick={() => onSelectTeacher(NO_TEACHER)}
                aria-current={noTeacher}
                className={cn(
                  "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors",
                  noTeacher ? "bg-accent/10" : "hover:bg-muted",
                )}
              >
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  <Users className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{NO_TEACHER_LABEL}</span>
                  <span className="block truncate text-xs text-muted-foreground">ชุมนุม ลูกเสือ ฯลฯ ที่ไม่ผูกครู</span>
                </span>
                <span className="shrink-0 rounded-full bg-muted px-2.5 py-0.5 text-xs text-muted-foreground">
                  {teacherlessCount} รายวิชา
                </span>
              </button>
            </li>
          )}
          {[...leaversShown, ...visibleTeachers].map((t) => {
            const active = selectedTeacherId === t.id;
            const left = leaverIds.has(t.id);
            const status = loadStatus(
              totalByTeacher.get(t.id) ?? 0,
              minPeriods,
              maxPeriods,
            );
            return (
              <li key={t.id}>
                <button
                  type="button"
                  onClick={() => onSelectTeacher(t.id)}
                  aria-current={active}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors",
                    active ? "bg-accent/10" : "hover:bg-muted",
                  )}
                >
                  <Avatar
                    name={profileFullName(t)}
                    src={avatarUrl(t)}
                    className="h-10 w-10"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">
                      {profileFullName(t)}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {areaName(t)}
                    </span>
                    <LoadMeter className="mt-1.5" value={totalByTeacher.get(t.id) ?? 0} min={minPeriods} max={maxPeriods} />
                  </span>
                  <span
                    title={`${totalByTeacher.get(t.id) ?? 0} คาบ/สัปดาห์`}
                    className={cn(
                      "shrink-0 rounded-full px-2.5 py-0.5 text-xs",
                      active
                        ? "bg-accent/15 font-medium text-accent"
                        : left
                        ? "bg-destructive/15 text-destructive"
                        : status === "ok"
                          ? "bg-muted text-muted-foreground"
                          : "bg-warning/15 text-warning",
                    )}
                  >
                    {left ? "ย้ายออก · ค้าง " : ""}
                    {subjectCountByTeacher.get(t.id) ?? 0} รายวิชา
                  </span>
                </button>
              </li>
            );
          })}
          {(visibleExternals.length > 0 || academic) && (
            <li className="px-3 pb-1 pt-3 text-xs font-medium text-muted-foreground">ครูพิเศษ (ภายนอก)</li>
          )}
          {visibleExternals.map((x) => {
            const key = EXT + x.id;
            const active = selectedTeacherId === key;
            return (
              <li key={x.id}>
                <button
                  type="button"
                  onClick={() => onSelectTeacher(key)}
                  aria-current={active}
                  className={cn(
                    "flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors",
                    active ? "bg-accent/10" : "hover:bg-muted",
                  )}
                >
                  <Avatar name={x.name} className="h-10 w-10" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{x.name}</span>
                    <span className="block truncate text-xs text-muted-foreground">ครูพิเศษ · {totalByTeacher.get(key) ?? 0} คาบ/สัปดาห์</span>
                  </span>
                  <span className="shrink-0 rounded-full bg-muted px-2.5 py-0.5 text-xs text-muted-foreground">
                    {subjectCountByTeacher.get(key) ?? 0} รายวิชา
                  </span>
                </button>
              </li>
            );
          })}
          {academic && (
            <li className="px-1 pt-1">
              <AddExternalTeacher onCreated={(id) => onSelectTeacher(EXT + id)} />
            </li>
          )}
          {isLoading && (
            <li
              role="status"
              aria-label="กำลังโหลด"
              className="flex items-center gap-3 px-3 py-2.5"
            >
              <Skeleton className="h-10 w-10 rounded-full" />
              <Skeleton className="h-3 w-32" />
            </li>
          )}
          {!isLoading && visibleTeachers.length === 0 && (
            <li className="px-3 py-8 text-center text-sm text-muted-foreground">
              {teachers.length === 0
                ? "ยังไม่มีครูในแผนกนี้"
                : "ไม่พบครูที่ค้นหา"}
            </li>
          )}
        </ul>

        <div className="shrink-0 border-t border-border px-3 py-2 text-xs text-muted-foreground">
          แสดง {visibleTeachers.length} จาก {teachers.length} คน
        </div>
      </div>

      {noTeacher || selectedTeacher || selectedExternal ? (
        <div className="flex min-h-0 flex-col gap-4 scrollbar-hidden overflow-auto p-px">
          <Card className="shrink-0 space-y-4">
            <div className="flex flex-wrap items-center gap-4">
              {selectedTeacher ? (
                <Avatar
                  name={profileFullName(selectedTeacher)}
                  src={avatarUrl(selectedTeacher)}
                  className="h-16 w-16 text-lg"
                />
              ) : selectedExternal ? (
                <Avatar name={selectedExternal.name} className="h-16 w-16 text-lg" />
              ) : (
                <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                  <Users className="h-6 w-6" />
                </span>
              )}
              <div className="min-w-0 flex-1">
                <h3 className="font-heading truncate text-lg font-semibold">
                  {selectedTeacher ? profileFullName(selectedTeacher) : selectedExternal ? selectedExternal.name : NO_TEACHER_LABEL}
                </h3>
                <p className="truncate text-sm text-muted-foreground">
                  {selectedTeacher
                    ? areaName(selectedTeacher)
                    : selectedExternal
                      ? "ครูพิเศษ (ภายนอก) · ไม่มีบัญชีเข้าระบบ ฝ่ายวิชาการเช็คชื่อและลงคะแนนแทน"
                      : "ไม่นับเป็นภาระงานสอนของครูคนใด"}
                </p>
              </div>
              {academic && selectedExternal && (
                <ExternalTeacherActions teacher={selectedExternal} onDeleted={() => onSelectTeacher("")} />
              )}
              {mayEdit && selectedTeacher && rows.length > 0 && (
                <Button
                  variant="outline"
                  disabled={termLocked}
                  title={termLocked ? "ภาคเรียนนี้ล็อกแล้ว ส่งต่อไม่ได้" : undefined}
                  onClick={() => setHanding(true)}
                >
                  ส่งต่อภาระงาน
                </Button>
              )}
              {mayEdit && ((!noTeacher && !selectedExternal) || academic) && (
                <NewAssignmentForm
                  departmentId={departmentId}
                  teacherId={noTeacher || selectedExternal ? null : selectedTeacherId}
                  externalTeacherId={selectedExternal?.id ?? null}
                  academicYear={academicYear}
                  term={term}
                  existingAssignments={rows}
                />
              )}
            </div>

            {selectedTeacher && (
              <TeacherHandoverSheet
                open={handing}
                onClose={() => setHanding(false)}
                fromName={profileFullName(selectedTeacher)}
                rows={rows.map((a) => ({ assignment: a, ...handoverLabel(a) }))}
                allAssignments={assignments}
                receivers={teachers.filter((t) => t.id !== selectedTeacher.id)}
              />
            )}

            <div className="grid grid-cols-3 divide-x divide-border rounded-xl bg-muted/50">
              <StatTile label="รายวิชาที่รับผิดชอบ" value={rows.length} unit="รายวิชา" />
              <StatTile
                label="รวมคาบสอน"
                value={totalPeriods}
                unit="คาบ/สัปดาห์"
                warn={
                  loadState !== "ok"
                    ? loadState === "low"
                      ? `ต่ำกว่า ${minPeriods}`
                      : `เกิน ${maxPeriods}`
                    : undefined
                }
              >
                {!noTeacher && !selectedExternal && <LoadMeter className="mt-2" value={totalPeriods} min={minPeriods} max={maxPeriods} />}
              </StatTile>
              <StatTile label="ห้องเรียนที่สอน" value={classroomCount} unit="ห้องเรียน" />
            </div>
          </Card>

          <div className="table-panel min-h-[12rem] shrink-0 lg:flex-1">
            <div className="shrink-0 border-b border-border px-4 py-3 text-sm font-semibold">
              รายวิชาที่รับผิดชอบ ({rows.length} รายวิชา)
            </div>
            {rows.length === 0 ? (
              <div className="flex flex-1 items-center justify-center">
                <EmptyState
                  title="ยังไม่มีวิชาที่มอบหมาย"
                  description="กดเพิ่มรายวิชาเพื่อมอบหมายภาระงานสอน"
                />
              </div>
            ) : (
              <div className="table-panel-scroll scrollbar-hidden">
                <table className="w-full text-[13px]">
                  <thead className="sticky top-0 z-10 text-left text-xs">
                    <tr>
                      <th className="w-12 px-4 py-3">#</th>
                      <th className="px-4 py-3">รายวิชา</th>
                      {showTeacherCol && <th className="px-4 py-3">ครูผู้สอน</th>}
                      <th className="px-4 py-3">รหัสวิชา</th>
                      <th className="px-4 py-3">ระดับชั้น</th>
                      <th className="px-4 py-3">ห้องเรียน</th>
                      <th className="px-4 py-3 text-center">คาบ/สัปดาห์</th>
                      {mayEdit && <th className="w-24 px-4 py-3" />}
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((a, i) => (
                      <AssignmentRow
                        key={a.id}
                        index={i + 1}
                        assignment={a}
                        allAssignments={assignments}
                        teachers={teachers}
                        departmentId={departmentId}
                        mayEdit={mayEdit}
                        academic={academic}
                        showTeacherCol={showTeacherCol}
                        onDelete={() => del.mutate(a.id, { onError: (err) => toast(err instanceof Error ? err.message : "ลบไม่สำเร็จ", "error") })}
                      />
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-border bg-muted/50 font-semibold">
                      <td className="px-4 py-3" colSpan={showTeacherCol ? 6 : 5}>
                        รวม
                      </td>
                      <td className="px-4 py-3 text-center tabular-nums">
                        {totalPeriods}
                      </td>
                      {mayEdit && <td />}
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="table-panel">
          <div className="flex flex-1 items-center justify-center px-3 py-8 text-sm text-muted-foreground">
            เลือกครูทางซ้ายเพื่อดู/มอบหมายภาระงานสอน
          </div>
        </div>
      )}
    </div>
  );
}

function StatTile({
  label,
  value,
  unit,
  warn,
  children,
}: {
  label: string;
  value: number;
  unit: string;
  warn?: string;
  children?: ReactNode;
}) {
  return (
    <div className="min-w-0 px-4 py-3">
      <p className="truncate text-xs text-muted-foreground">{label}</p>
      <p className="mt-1 flex items-baseline gap-1.5">
        <span className="font-heading text-2xl font-semibold leading-none tabular-nums">{value}</span>
        <span className={cn("truncate text-xs", warn ? "text-warning" : "text-muted-foreground")}>{warn ? `${unit} · ${warn}` : unit}</span>
      </p>
      {children}
    </div>
  );
}

function AssignmentRow({
  index,
  assignment,
  allAssignments,
  teachers,
  departmentId,
  mayEdit: mayEditLoad,
  academic,
  showTeacherCol,
  onDelete,
}: {
  index: number;
  assignment: TeachingAssignment;
  allAssignments: TeachingAssignment[];
  teachers: ProfileRow[];
  departmentId: string;
  mayEdit: boolean;
  academic: boolean;
  showTeacherCol: boolean;
  onDelete: () => void;
}) {
  // A teacherless activity is the academic group's call (matches teaching_assignments_write, 0084).
  const mayEdit = mayEditLoad && (assignment.teacher_id !== null || academic);
  const { data: subjects = [] } = useSubjects({
    search: "",
    departmentId,
    learningAreaId: "",
    gradeLevelId: "",
    term: "",
    subjectType: "",
    includeInactive: true,
  });
  const { data: classrooms = [] } = useClassroomsByDepartment(departmentId);
  const { data: gradeLevels = [] } = useGradeLevels(departmentId);
  const unlink = useUnlinkAssignmentGroup();
  const updatePeriods = useUpdateTeachingAssignmentPeriods();
  const updateTeacher = useUpdateAssignmentTeacher();
  const { data: externals = [] } = useExternalTeachers();
  const toast = useToast();
  const [linking, setLinking] = useState(false);
  const [periodsDraft, setPeriodsDraft] = useState(String(assignment.periods_per_week));

  useEffect(() => setPeriodsDraft(String(assignment.periods_per_week)), [assignment.periods_per_week]);

  function commitPeriods() {
    const n = Number(periodsDraft);
    if (!Number.isInteger(n) || n < 0 || n === assignment.periods_per_week) {
      setPeriodsDraft(String(assignment.periods_per_week));
      return;
    }
    updatePeriods.mutate(
      { id: assignment.id, periods_per_week: n },
      {
        onError: (err) => {
          setPeriodsDraft(String(assignment.periods_per_week));
          toast(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ", "error");
        },
      },
    );
  }

  const subject = subjects.find((s) => s.id === assignment.subject_id);
  const classroom = classrooms.find((c) => c.id === assignment.classroom_id);
  const gradeLevel = gradeLevels.find(
    (g) => g.id === classroom?.grade_level_id,
  );
  const gradeLabel = gradeLevel ? gradeShortLabel(gradeLevel.code) : null;

  const groupMates = assignment.group_id
    ? allAssignments.filter(
        (a) => a.id !== assignment.id && a.group_id === assignment.group_id,
      )
    : [];

  function label(a: TeachingAssignment) {
    const s = subjects.find((x) => x.id === a.subject_id);
    const c = classrooms.find((x) => x.id === a.classroom_id);
    const g = gradeLevels.find((x) => x.id === c?.grade_level_id);
    const gLabel = g ? gradeShortLabel(g.code) : null;
    const t = teachers.find((x) => x.id === a.teacher_id);
    const ext = externals.find((x) => x.id === a.external_teacher_id);
    return `${ext ? ext.name : a.teacher_id === null ? "ไม่มีครู" : t ? profileFullName(t) : "—"} · ${s ? s.code : "—"} · ${c ? `${gLabel ?? "—"}/${c.name}` : "—"}`;
  }

  return (
    <tr className="h-14 border-t border-border first:border-t-0">
      <td className="px-4 py-0 tabular-nums text-muted-foreground">{index}</td>
      <td className="px-4 py-0">
        <span className="block text-sm font-medium">{subject?.name_th ?? "—"}</span>
        {groupMates.length > 0 && (
          <span className="block text-[10px] text-accent">
            เรียนรวม/แบ่งคาบกับ {groupMates.map(label).join(", ")}
          </span>
        )}
      </td>
      {showTeacherCol && (
        <td className="px-4 py-0">
          {mayEdit && subject?.subject_type === "activity" && academic && (
            <Select
              className="h-8 w-auto min-w-[9rem] text-xs"
              value={teacherKey(assignment) === NO_TEACHER ? "" : teacherKey(assignment)}
              aria-label="ครูผู้สอนกิจกรรม"
              disabled={updateTeacher.isPending}
              onChange={(e) =>
                updateTeacher.mutate(
                  {
                    id: assignment.id,
                    teacher_id: e.target.value && !e.target.value.startsWith(EXT) ? e.target.value : null,
                    external_teacher_id: e.target.value.startsWith(EXT) ? e.target.value.slice(EXT.length) : null,
                  },
                  { onError: (err) => toast(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ", "error") },
                )
              }
            >
              <option value="">{NO_TEACHER_LABEL}</option>
              {teachers.map((t) => (
                <option key={t.id} value={t.id}>
                  {profileFullName(t)}
                </option>
              ))}
              {externals.length > 0 && (
                <optgroup label="ครูพิเศษ (ภายนอก)">
                  {externals.map((x) => (
                    <option key={x.id} value={EXT + x.id}>
                      {x.name}
                    </option>
                  ))}
                </optgroup>
              )}
            </Select>
          )}
        </td>
      )}
      <td className="px-4 py-0 font-mono text-xs tabular-nums text-muted-foreground">
        {subject?.code ?? "—"}
      </td>
      <td className="px-4 py-0">
        {gradeLabel ? (
          <span className={`inline-flex rounded-md px-2 py-0.5 text-xs font-medium ${levelTone(gradeLabel)}`}>{gradeLabel}</span>
        ) : (
          "—"
        )}
      </td>
      <td className="px-4 py-0">
        {classroom ? `${gradeLabel ?? "—"}/${classroom.name}` : "—"}
      </td>
      <td className="px-4 py-0 text-center tabular-nums">
        {mayEdit ? (
          <Input
            type="number"
            min={0}
            inputMode="numeric"
            className="mx-auto h-8 w-16 text-center"
            value={periodsDraft}
            onChange={(e) => setPeriodsDraft(e.target.value)}
            onBlur={commitPeriods}
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            aria-label="คาบ/สัปดาห์"
          />
        ) : (
          assignment.periods_per_week
        )}
      </td>
      {mayEdit && (
        <td className="px-4 py-0">
          <div className="flex shrink-0 items-center justify-end gap-1.5">
            {assignment.group_id ? (
              <Button
                variant="ghost"
                size="icon"
                aria-label="ยกเลิกผูกกลุ่ม"
                title="ยกเลิกผูกกลุ่ม"
                className="text-accent"
                disabled={unlink.isPending}
                onClick={() => {
                  if (confirm("ยกเลิกการผูกกลุ่มของรายการนี้?")) unlink.mutate(assignment.id);
                }}
              >
                <UnlinkIcon className="h-3.5 w-3.5" />
              </Button>
            ) : (
              <Button
                variant="ghost"
                size="icon"
                aria-label="ผูกกลุ่ม"
                title="ผูกกลุ่ม (เรียนรวม/แบ่งคาบ)"
                onClick={() => setLinking(true)}
              >
                <LinkIcon className="h-3.5 w-3.5" />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              aria-label="ลบ"
              onClick={onDelete}
            >
              <X className="h-3.5 w-3.5" />
            </Button>
          </div>
          <GroupLinkSheet
            open={linking}
            assignment={assignment}
            assignments={allAssignments}
            teachers={teachers}
            subjects={subjects}
            classrooms={classrooms}
            gradeLevels={gradeLevels}
            onClose={() => setLinking(false)}
          />
        </td>
      )}
    </tr>
  );
}

type LinkFilter = "all" | "open" | "linked";

/**
 * Picks the assignments that happen at the same time and tags them with one shared group_id —
 * เรียนรวม (same teacher, same slot, different classroom) or แบ่งคาบ (same classroom, different subject/teacher),
 * so the schedule check doesn't count them as a clash. See migration 0019. The assignment it was opened from starts selected.
 */
function GroupLinkSheet({
  open,
  assignment,
  assignments,
  teachers,
  subjects,
  classrooms,
  gradeLevels,
  onClose,
}: {
  open: boolean;
  assignment: TeachingAssignment;
  assignments: TeachingAssignment[];
  teachers: ProfileRow[];
  subjects: Subject[];
  classrooms: Classroom[];
  gradeLevels: GradeLevel[];
  onClose: () => void;
}) {
  const link = useLinkAssignments();
  const { data: externals = [] } = useExternalTeachers();
  const toast = useToast();
  const colors = useSubjectColors(gradeLevels);
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<LinkFilter>("all");
  const [sort, setSort] = useState<"teacher" | "code">("teacher");
  const [selected, setSelected] = useState<Set<string>>(new Set([assignment.id]));
  const [expanded, setExpanded] = useState<Set<string>>(new Set()); // teachers start collapsed

  useEffect(() => {
    if (!open) return;
    setSearch("");
    setFilter("all");
    setSelected(new Set([assignment.id]));
    setExpanded(new Set());
  }, [open, assignment.id]);

  const subjectOf = (a: TeachingAssignment) => subjects.find((s) => s.id === a.subject_id);
  const roomOf = (a: TeachingAssignment) => {
    const c = classrooms.find((x) => x.id === a.classroom_id);
    const g = gradeLevels.find((x) => x.id === c?.grade_level_id);
    return { c, label: c ? `${g ? gradeShortLabel(g.code) : "—"}/${c.name}` : "—" };
  };
  const teacherName = (id: string) => {
    if (id === NO_TEACHER) return NO_TEACHER_LABEL;
    if (id.startsWith(EXT)) return externals.find((x) => EXT + x.id === id)?.name ?? "—";
    const t = teachers.find((x) => x.id === id);
    return t ? profileFullName(t) : "—";
  };

  const linkedCount = assignments.filter((a) => a.group_id).length;
  const tabs: [LinkFilter, string, number][] = [
    ["all", "ทั้งหมด", assignments.length],
    ["open", "ยังไม่ผูกกลุ่ม", assignments.length - linkedCount],
    ["linked", "ผูกกลุ่มแล้ว", linkedCount],
  ];

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    const byTeacher = new Map<string, TeachingAssignment[]>();
    for (const a of assignments) {
      if (filter === "open" && a.group_id) continue;
      if (filter === "linked" && !a.group_id) continue;
      const s = subjects.find((x) => x.id === a.subject_id);
      const c = classrooms.find((x) => x.id === a.classroom_id);
      const g = gradeLevels.find((x) => x.id === c?.grade_level_id);
      const t = teachers.find((x) => x.id === a.teacher_id);
      const hay = `${t ? profileFullName(t) : teacherName(teacherKey(a))} ${s?.code ?? ""} ${s?.name_th ?? ""} ${g ? gradeShortLabel(g.code) : ""}/${c?.name ?? ""}`.toLowerCase();
      if (q && !hay.includes(q)) continue;
      byTeacher.set(teacherKey(a), [...(byTeacher.get(teacherKey(a)) ?? []), a]);
    }
    const code = (a: TeachingAssignment) => subjects.find((s) => s.id === a.subject_id)?.code ?? "";
    return [...byTeacher.entries()]
      .map(([teacherId, list]) => ({
        teacherId,
        items: [...list].sort((a, b) => code(a).localeCompare(code(b), "th", { numeric: true })),
      }))
      .sort((a, b) =>
        sort === "code"
          ? code(a.items[0]!).localeCompare(code(b.items[0]!), "th", { numeric: true })
          : teacherName(a.teacherId).localeCompare(teacherName(b.teacherId), "th"),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [assignments, subjects, classrooms, gradeLevels, teachers, externals, search, filter, sort]);

  const visibleIds = groups.flatMap((g) => g.items.map((a) => a.id));
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));

  function toggle(ids: string[], on: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      for (const id of ids) on ? next.add(id) : next.delete(id);
      return next;
    });
  }

  function submit() {
    const picked = assignments.filter((a) => selected.has(a.id));
    if (picked.length < 2) return;
    link.mutate(picked, {
      onSuccess: () => {
        toast(`ผูกกลุ่ม ${picked.length} รายการแล้ว`);
        onClose();
      },
      onError: () => toast("ผูกกลุ่มไม่สำเร็จ", "error"),
    });
  }

  const statusChip = (linked: boolean) => (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium",
        linked ? "bg-success/15 text-success" : "bg-warning/15 text-warning",
      )}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {linked ? "ผูกกลุ่มแล้ว" : "ยังไม่ผูก"}
    </span>
  );

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="ผูกกลุ่ม (เรียนรวม/แบ่งคาบ)"
      description="เลือกภาระงานสอนที่เกิดขึ้นพร้อมกัน — จะไม่ถูกนับว่าครู/ห้องชนกันในตารางสอน"
      footer={
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs text-muted-foreground">เลือกแล้ว {selected.size} รายการ</p>
          {selected.size > 0 && (
            <button type="button" onClick={() => setSelected(new Set())} className="text-xs text-accent hover:underline">
              ล้างการเลือก
            </button>
          )}
          <div className="ml-auto flex gap-2">
            <Button variant="outline" onClick={onClose}>
              ยกเลิก
            </Button>
            <Button onClick={submit} disabled={selected.size < 2 || link.isPending}>
              {link.isPending ? <Spinner className="h-3 w-3" /> : "ผูกกลุ่มที่เลือก"}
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
            placeholder="ค้นหาชื่อครู หรือรหัสวิชา หรือห้องเรียน..."
            aria-label="ค้นหา"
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
                filter === key ? "border-accent bg-accent/10 font-medium text-accent" : "border-transparent bg-muted text-muted-foreground hover:text-foreground",
              )}
            >
              {label} ({n})
            </button>
          ))}
        </div>
        <Select className="w-full" value={sort} onChange={(e) => setSort(e.target.value as "teacher" | "code")} aria-label="เรียงลำดับ">
          <option value="teacher">เรียงตามครู</option>
          <option value="code">เรียงตามรหัสวิชา</option>
        </Select>

        <div className="flex items-center justify-between border-y border-border py-2">
          <button
            type="button"
            onClick={() => toggle(visibleIds, !allVisibleSelected)}
            className="flex items-center gap-2 text-xs"
            aria-pressed={allVisibleSelected}
          >
            {allVisibleSelected ? <CheckboxIcon className="h-5 w-5 text-accent" /> : <SquareIcon className="h-5 w-5 text-muted-foreground" />}
            เลือกทั้งหมด
          </button>
          <span className="text-xs text-muted-foreground">เลือกแล้ว {selected.size} รายการ</span>
        </div>

        <div className="space-y-2">
          {groups.map(({ teacherId, items }) => {
            const teacher = teachers.find((t) => t.id === teacherId);
            const isOpen = expanded.has(teacherId);
            const unlinked = items.filter((a) => !a.group_id).length;
            return (
              <section key={teacherId} className="overflow-hidden rounded-xl border border-border">
                <button
                  type="button"
                  aria-expanded={isOpen}
                  onClick={() =>
                    setExpanded((prev) => {
                      const next = new Set(prev);
                      if (!next.delete(teacherId)) next.add(teacherId);
                      return next;
                    })
                  }
                  className="flex w-full items-center gap-3 px-3 py-2.5 text-left"
                >
                  <ChevronForward className={cn("h-3.5 w-3.5 text-muted-foreground transition-transform", isOpen && "rotate-90")} />
                  <Avatar name={teacherName(teacherId)} src={teacher ? avatarUrl(teacher) : null} className="h-10 w-10 text-xs" />
                  <div className="min-w-0 flex-1 leading-tight">
                    <p className="truncate text-sm font-semibold">{teacherName(teacherId)}</p>
                    <p className="text-xs text-muted-foreground">{items.length} รายการ</p>
                  </div>
                  {unlinked > 0 ? (
                    <span className="shrink-0 rounded-full bg-warning/15 px-2.5 py-1 text-[11px] font-medium text-warning">ยังไม่ผูก {unlinked}</span>
                  ) : (
                    statusChip(true)
                  )}
                </button>

                {isOpen && (
                  <ul className="divide-y divide-border border-t border-border">
                    {items.map((a) => {
                      const s = subjectOf(a);
                      const checked = selected.has(a.id);
                      const room = roomOf(a);
                      return (
                        <li key={a.id}>
                          <button
                            type="button"
                            aria-pressed={checked}
                            onClick={() => toggle([a.id], !checked)}
                            className={cn("flex w-full items-center gap-3 px-3 py-2 text-left", checked && "bg-accent/5")}
                          >
                            {checked ? (
                              <CheckboxIcon className="h-5 w-5 shrink-0 text-accent" />
                            ) : (
                              <SquareIcon className="h-5 w-5 shrink-0 text-muted-foreground" />
                            )}
                            <span
                              className={cn(
                                "flex h-10 w-10 shrink-0 items-center justify-center rounded-xl",
                                colors.shade(s?.learning_area_id, room.c?.grade_level_id),
                              )}
                            >
                              <BookIcon className="h-5 w-5" />
                            </span>
                            <div className="min-w-0 flex-1 leading-tight">
                              <p className="truncate text-xs font-medium">
                                {s?.code ?? "—"} {s?.name_th ?? ""}
                              </p>
                              <p className="text-[11px] text-muted-foreground">{room.label}</p>
                            </div>
                            {statusChip(!!a.group_id)}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </section>
            );
          })}
          {groups.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">ไม่พบภาระงานสอนที่ตรงเงื่อนไข</p>}
        </div>
      </div>
    </Sheet>
  );
}

function NewAssignmentForm({
  departmentId,
  teacherId,
  externalTeacherId = null,
  academicYear,
  term,
  existingAssignments,
}: {
  departmentId: string;
  /** Null (with no externalTeacherId) = teacherless activities (only activity subjects are offered). */
  teacherId: string | null;
  /** ครูพิเศษ: any subject may be taught by one, without a profile. */
  externalTeacherId?: string | null;
  academicYear: number;
  term: number | null;
  existingAssignments: TeachingAssignment[];
}) {
  const [open, setOpen] = useState(false);
  const [classroomId, setClassroomId] = useState("");
  // subject id -> periods/week (string, editable); presence = selected
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const [areaId, setAreaId] = useState("");
  // วิชาพิเศษ: subjects the school adds on its own are not in the grade's curriculum (ผังหลักสูตร), so they are offered on request
  const [showAll, setShowAll] = useState(false);
  const { data: learningAreas = [] } = useLearningAreas();

  const { data: classrooms = [] } = useClassroomsByDepartment(departmentId);
  const { data: gradeLevels = [] } = useGradeLevels(departmentId);
  const { data: subjects = [] } = useSubjects({
    search: "",
    departmentId,
    learningAreaId: "",
    gradeLevelId: "",
    term: "",
    subjectType: "",
    includeInactive: false,
  });
  const create = useCreateTeachingAssignment();
  const toast = useToast();

  const classroom = classrooms.find((c) => c.id === classroomId);
  const gradeLevelId = classroom?.grade_level_id ?? null;
  const { data: curriculumRows = [] } =
    useCurriculumSubjectsAtGrade(gradeLevelId);

  const termRows = useMemo(
    () =>
      curriculumRows.filter((r) =>
        term === null ? r.term === null : r.term === term,
      ),
    [curriculumRows, term],
  );

  const subjectById = useMemo(
    () => new Map(subjects.map((s) => [s.id, s])),
    [subjects],
  );

  const assignedSubjectIds = useMemo(() => {
    if (!classroomId) return new Set<string>();
    return new Set(
      existingAssignments
        .filter((a) => a.classroom_id === classroomId)
        .map((a) => a.subject_id),
    );
  }, [existingAssignments, classroomId]);

  const availableSubjects = useMemo(() => {
    if (!classroomId) return [];
    const seen = new Set<string>();
    const out: {
      id: string;
      code: string;
      name_th: string;
      hours_per_week: number;
      learning_area_id: string;
    }[] = [];
    for (const r of termRows) {
      if (assignedSubjectIds.has(r.subject_id) || seen.has(r.subject_id))
        continue;
      seen.add(r.subject_id);
      const s = subjectById.get(r.subject_id);
      if (!s || (teacherId === null && externalTeacherId === null && s.subject_type !== "activity")) continue;
      out.push({
        id: s.id,
        code: s.code,
        name_th: s.name_th,
        hours_per_week: s.hours_per_week,
        learning_area_id: s.learning_area_id,
      });
    }
    if (showAll)
      for (const s of subjects) {
        if (seen.has(s.id) || assignedSubjectIds.has(s.id) || (teacherId === null && externalTeacherId === null && s.subject_type !== "activity")) continue;
        out.push({ id: s.id, code: s.code, name_th: s.name_th, hours_per_week: s.hours_per_week, learning_area_id: s.learning_area_id });
      }
    out.sort((a, b) => a.code.localeCompare(b.code, "th", { numeric: true }));
    return out;
  }, [classroomId, termRows, assignedSubjectIds, subjectById, subjects, showAll, teacherId, externalTeacherId]);

  useEffect(() => {
    setClassroomId("");
    setPicked({});
  }, [teacherId, externalTeacherId]);

  useEffect(() => {
    setPicked({});
    setQuery("");
    setAreaId("");
    setShowAll(false);
  }, [classroomId]);

  function toggleSubject(id: string, hours: number) {
    setPicked((p) => {
      const { [id]: was, ...rest } = p;
      return was === undefined ? { ...p, [id]: String(hours) } : rest;
    });
  }

  const chosen = availableSubjects.filter((s) => picked[s.id] !== undefined);

  async function submit() {
    if (!classroomId || chosen.length === 0) return;
    try {
      for (const s of chosen) {
        await create.mutateAsync({
          teacher_id: teacherId,
          external_teacher_id: externalTeacherId,
          subject_id: s.id,
          classroom_id: classroomId,
          academic_year: academicYear,
          term,
          periods_per_week: Number(picked[s.id]),
        });
      }
      setPicked({});
      setOpen(false);
    } catch (err) {
      // already-saved subjects drop out of the list on refetch; the rest stay selected
      toast(err instanceof Error ? err.message : "เพิ่มรายวิชาไม่สำเร็จ", "error");
    }
  }

  const gradeLevelName = useMemo(
    () => new Map(gradeLevels.map((g) => [g.id, gradeShortLabel(g.code)])),
    [gradeLevels],
  );
  const gradeSort = useMemo(
    () => new Map(gradeLevels.map((g) => [g.id, g.sort_order])),
    [gradeLevels],
  );
  const sortedClassrooms = useMemo(() => {
    return [...classrooms].sort((a, b) => {
      const ga = gradeSort.get(a.grade_level_id) ?? 0;
      const gb = gradeSort.get(b.grade_level_id) ?? 0;
      if (ga !== gb) return ga - gb;
      return a.name.localeCompare(b.name, "th", { numeric: true });
    });
  }, [classrooms, gradeSort]);

  const areaName = new Map(learningAreas.map((l) => [l.id, l.name]));
  const areaIds = [
    ...new Set(availableSubjects.map((s) => s.learning_area_id)),
  ];
  const q = query.trim().toLowerCase();
  const shownSubjects = availableSubjects.filter(
    (s) =>
      (!areaId || s.learning_area_id === areaId) &&
      (!q || `${s.code} ${s.name_th}`.toLowerCase().includes(q)),
  );

  return (
    <>
      <Button className="shrink-0" onClick={() => setOpen(true)}>
        <Plus className="h-3.5 w-3.5" />
        เพิ่มรายวิชา
      </Button>

      <Sheet
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) setPicked({});
        }}
        side="left"
        title="เพิ่มรายวิชา"
        description="เลือกรายวิชา และห้องเรียนเพื่อเพิ่มในภาระงานสอน"
        footer={
          <div className="flex items-center gap-2">
            <span className="min-w-0 flex-1 text-xs text-muted-foreground">
              เลือกแล้ว {chosen.length} รายวิชา
            </span>
            <Button variant="outline" onClick={() => setOpen(false)}>
              ยกเลิก
            </Button>
            <Button
              onClick={submit}
              disabled={
                chosen.length === 0 ||
                chosen.some((s) => !Number(picked[s.id])) ||
                create.isPending
              }
            >
              {create.isPending ? (
                <Spinner className="h-3 w-3" />
              ) : (
                "เพิ่มรายวิชา"
              )}
            </Button>
          </div>
        }
      >
        <div className="space-y-3">
          <Field label="ห้องเรียน" required>
            <Select
              value={classroomId}
              onChange={(e) => setClassroomId(e.target.value)}
            >
              <option value="">— เลือกห้อง —</option>
              {sortedClassrooms.map((c) => (
                <option key={c.id} value={c.id}>
                  {gradeLevelName.get(c.grade_level_id) ?? "—"}/{c.name}
                </option>
              ))}
            </Select>
          </Field>

          {classroomId && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-border px-3 py-2 text-sm">
              <span>
                รวมวิชานอกผังหลักสูตร (วิชาพิเศษ)
                <span className="block text-xs text-muted-foreground">วิชาที่โรงเรียนเพิ่มเอง ไม่อยู่ในผังของระดับชั้นนี้</span>
              </span>
              <Switch size="sm" checked={showAll} onChange={setShowAll} label="รวมวิชานอกผังหลักสูตร" />
            </div>
          )}
          {!classroomId && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              เลือกห้องเพื่อดูรายวิชา
            </p>
          )}
          {classroomId && availableSubjects.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              ไม่มีรายวิชาให้มอบหมาย
            </p>
          )}
          {classroomId && availableSubjects.length > 0 && (
            <>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  className="pl-9"
                  placeholder="ค้นหารหัสวิชา หรือชื่อรายวิชา..."
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  aria-label="ค้นหารายวิชา"
                />
              </div>

              <div className="-mx-1 flex gap-2 scrollbar-hidden overflow-x-auto px-1 pb-1">
                {[
                  ["", "ทั้งหมด"],
                  ...areaIds.map((id) => [id, areaName.get(id) ?? "—"]),
                ].map(([id, name]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setAreaId(id!)}
                    className={cn(
                      "shrink-0 rounded-full border px-3 py-1 text-xs transition-colors",
                      areaId === id
                        ? "border-accent bg-accent/10 font-medium text-accent"
                        : "border-transparent bg-muted text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {name}
                  </button>
                ))}
              </div>

              <ul className="space-y-2">
                {shownSubjects.map((s) => {
                  const active = picked[s.id] !== undefined;
                  const tone =
                    AREA_TONES[
                      Math.max(areaIds.indexOf(s.learning_area_id), 0) %
                        AREA_TONES.length
                    ];
                  return (
                    <li
                      key={s.id}
                      className={cn(
                        "rounded-xl border transition-colors",
                        active
                          ? "border-accent bg-accent/10"
                          : "border-border hover:bg-muted",
                      )}
                    >
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={active}
                        onClick={() => toggleSubject(s.id, s.hours_per_week)}
                        className="flex w-full items-center gap-3 p-3 text-left"
                      >
                        <span
                          className={cn(
                            "flex h-12 w-12 shrink-0 items-center justify-center rounded-xl",
                            tone,
                          )}
                        >
                          <BookIcon className="h-5 w-5" />
                        </span>
                        <span className="min-w-0 flex-1 text-xs">
                          <span className="block font-medium">{s.code}</span>
                          <span className="block truncate text-sm font-semibold">
                            {s.name_th}
                          </span>
                          <span className="block truncate text-muted-foreground">
                            {areaName.get(s.learning_area_id) ?? "—"}
                          </span>
                        </span>
                        <span
                          aria-hidden
                          className={cn(
                            "flex h-5 w-5 shrink-0 items-center justify-center rounded-md border-2 text-[11px] leading-none",
                            active
                              ? "border-accent bg-accent text-accent-foreground"
                              : "border-border",
                          )}
                        >
                          {active && "✓"}
                        </span>
                      </button>
                      {active && (
                        <label className="flex items-center justify-end gap-2 px-3 pb-3 text-xs text-muted-foreground">
                          คาบ/สัปดาห์
                          <Input
                            type="number"
                            min={1}
                            value={picked[s.id]}
                            onChange={(e) =>
                              setPicked((p) => ({
                                ...p,
                                [s.id]: e.target.value,
                              }))
                            }
                            className="w-20"
                          />
                        </label>
                      )}
                    </li>
                  );
                })}
                {shownSubjects.length === 0 && (
                  <li className="py-6 text-center text-sm text-muted-foreground">
                    ไม่พบรายวิชาที่ค้นหา
                  </li>
                )}
              </ul>
            </>
          )}
        </div>
      </Sheet>
    </>
  );
}
