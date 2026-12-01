import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { currentVersionId, usePinnedVersion, useVersionIdAt } from "@/hooks/useTimetableVersions";
import type { PeriodDefinition } from "@/lib/database.types";
import { supabase } from "@/lib/supabase";

// ------------------------------------------------------------- period_definitions
// Per department, per day — day_of_week is part of the row (not a shared
// grid) because Mon/Wed/Fri commonly differ in real Thai private schools.
// See migration 0019. grade_level_id (0031) optionally overrides the
// department default for one grade — null rows are the department default.
// Every row belongs to a timetable version (0001_timetable_versions): the hooks read the grid of the version in force on `at` (default
// today) or of one pinned `versionId`; the writes go to the version in force today unless the draft names one.

type At = { at?: string; versionId?: string; /** every version's rows (to time entries of past and future timetables) */ allVersions?: boolean };
/** The version whose grid to read. */
function useGridVersion(departmentId: string | null, opts?: At) {
  const cur = useVersionIdAt(departmentId, opts?.at);
  const pinned = usePinnedVersion();
  return opts?.versionId ?? pinned ?? cur.versionId;
}

export function useDepartmentPeriods(departmentId: string | null, opts?: At) {
  const versionId = useGridVersion(departmentId, opts);
  return useQuery({
    queryKey: ["period_definitions", departmentId, "default", versionId],
    enabled: !!departmentId && !!versionId,
    queryFn: async (): Promise<PeriodDefinition[]> => {
      const { data, error } = await supabase
        .from("period_definitions")
        .select("*")
        .eq("version_id", versionId!)
        .is("grade_level_id", null)
        .order("day_of_week")
        .order("period_no");
      if (error) throw error;
      return data;
    },
  });
}

/** Department default rows plus every grade override — for callers that resolve times per grade (see periodTimes). */
export function useAllDepartmentPeriods(departmentId: string | null, opts?: At) {
  const current = useGridVersion(departmentId, opts);
  const versionId = opts?.allVersions ? "*" : current;
  return useQuery({
    queryKey: ["period_definitions", departmentId, "all", versionId],
    enabled: !!departmentId && !!versionId,
    queryFn: async (): Promise<PeriodDefinition[]> => {
      let q = supabase.from("period_definitions").select("*").eq("department_id", departmentId!);
      if (versionId !== "*") q = q.eq("version_id", versionId!);
      const { data, error } = await q;
      if (error) throw error;
      return data;
    },
  });
}

export function usePeriodsForGrade(departmentId: string | null, gradeLevelId: string | null, opts?: At) {
  const versionId = useGridVersion(departmentId, opts);
  return useQuery({
    queryKey: ["period_definitions", departmentId, gradeLevelId, versionId],
    enabled: !!departmentId && !!gradeLevelId && !!versionId,
    queryFn: async (): Promise<PeriodDefinition[]> => {
      const { data, error } = await supabase
        .from("period_definitions")
        .select("*")
        .eq("version_id", versionId!)
        .eq("grade_level_id", gradeLevelId!)
        .order("day_of_week")
        .order("period_no");
      if (error) throw error;
      return data;
    },
  });
}

export type PeriodDefinitionDraft = Pick<
  PeriodDefinition,
  | "department_id"
  | "grade_level_id"
  | "day_of_week"
  | "period_no"
  | "period_type"
  | "label"
  | "start_time"
  | "end_time"
> & {
  /** Default: the version in force today for the department. */
  version_id?: string;
};

export function useSavePeriodDefinition() {
  const qc = useQueryClient();
  const pinned = usePinnedVersion();
  return useMutation({
    mutationFn: async ({ id, ...draft }: PeriodDefinitionDraft & { id?: string }) => {
      const { error } = id
        ? await supabase.from("period_definitions").update(draft).eq("id", id)
        : await supabase.from("period_definitions").insert({ ...draft, version_id: draft.version_id ?? pinned ?? (await currentVersionId(draft.department_id)) });
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["period_definitions"] }),
  });
}

export function useDeletePeriodDefinition() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("period_definitions").delete().eq("id", id);
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["period_definitions"] }),
  });
}

/** Quick-setup wizard: replace a scope's rows for the given days, then insert the generated set. */
export function useGeneratePeriods() {
  const qc = useQueryClient();
  const pinned = usePinnedVersion();
  return useMutation({
    mutationFn: async ({
      departmentId,
      gradeLevelId,
      days,
      rows,
      versionId,
    }: {
      departmentId: string;
      gradeLevelId: string | null;
      days: number[];
      rows: PeriodDefinitionDraft[];
      versionId?: string;
    }) => {
      const version = versionId ?? pinned ?? (await currentVersionId(departmentId));
      let del = supabase.from("period_definitions").delete().eq("version_id", version).in("day_of_week", days);
      del = gradeLevelId ? del.eq("grade_level_id", gradeLevelId) : del.is("grade_level_id", null);
      const { error: delError } = await del;
      if (delError) throw delError;

      if (rows.length === 0) return;
      const { error: insertError } = await supabase.from("period_definitions").insert(rows.map((r) => ({ ...r, version_id: version })));
      if (insertError) throw insertError;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["period_definitions"] }),
  });
}

export type ScheduledSlot = { id: string; day_of_week: number; period_no: number; grade_level_id: string };

/** Every slot of a department's timetable (the version in force, or the pinned one) for one year (all terms), reduced to day+period+grade — used to check a period-structure change before saving it. */
export function useDepartmentScheduledSlots(departmentId: string | null, academicYear: number, opts?: At) {
  const versionId = useGridVersion(departmentId, opts);
  return useQuery({
    queryKey: ["schedule_entries", "slots_by_department", departmentId, academicYear, versionId],
    enabled: !!departmentId && !!versionId,
    queryFn: async (): Promise<ScheduledSlot[]> => {
      const { data, error } = await supabase
        .from("timetable_version_entries")
        .select(
          "entry:schedule_entries!inner(id, day_of_week, period_no, teaching_assignments!inner(academic_year, classroom:classrooms!inner(grade_level_id, grade_level:grade_levels!inner(department_id))))",
        )
        .eq("version_id", versionId!)
        .eq("entry.teaching_assignments.academic_year", academicYear)
        .eq("entry.teaching_assignments.classroom.grade_level.department_id", departmentId!);
      if (error) throw error;
      return (data ?? []).map((r) => {
        const row = (r as unknown as {
          entry: { id: string; day_of_week: number; period_no: number; teaching_assignments: { classroom: { grade_level_id: string } } };
        }).entry;
        return {
          id: row.id,
          day_of_week: row.day_of_week,
          period_no: row.period_no,
          grade_level_id: row.teaching_assignments.classroom.grade_level_id,
        };
      });
    },
  });
}

/** Grades that have their own period rows (everyone else falls back to the department default). */
export function useGradesWithPeriodOverride(departmentId: string | null, opts?: At) {
  const versionId = useGridVersion(departmentId, opts);
  return useQuery({
    queryKey: ["period_definitions", departmentId, "override_grades", versionId],
    enabled: !!departmentId && !!versionId,
    queryFn: async (): Promise<Set<string>> => {
      const { data, error } = await supabase
        .from("period_definitions")
        .select("grade_level_id")
        .eq("version_id", versionId!)
        .not("grade_level_id", "is", null);
      if (error) throw error;
      return new Set((data ?? []).map((r) => r.grade_level_id as string));
    },
  });
}
