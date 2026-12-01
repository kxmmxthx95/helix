import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";
import { currentVersionId, fetchTimetableVersions, usePinnedVersion, useTimetableVersions } from "@/hooks/useTimetableVersions";
import type { Room, ScheduleEntry, TeachingAssignment } from "@/lib/database.types";
import { supabase } from "@/lib/supabase";
import { inForce, versionAt } from "@/lib/timetableVersion";
import { todayIso } from "@/lib/utils";

// ------------------------------------------------------------- schedule_entries
// A schedule_entries row is a slot (assignment + day + period) that keeps its identity; a timetable version lists the slots it uses and the
// room it gives each (timetable_version_entries). Reads return the rows of the version in force on `at` (default today) — or of one pinned
// `versionId` (a draft being edited) — flattened so callers still see "an entry with its room". Writes go through the timetable RPCs
// (one transaction each); the DB triggers (not these hooks) enforce conflicts, period validity and term locks inside a version.

export type ScheduleEntryRow = ScheduleEntry & {
  /** The version this row was read from. */
  version_id: string;
  teaching_assignment: Pick<
    TeachingAssignment,
    "teacher_id" | "external_teacher_id" | "subject_id" | "classroom_id" | "periods_per_week" | "group_id"
  >;
};

export type VersionOpts = { at?: string; versionId?: string };

const ENTRY = "entry:schedule_entries!inner(*, teaching_assignments!inner(teacher_id,external_teacher_id,subject_id,classroom_id,periods_per_week,group_id))";

function mapRow(row: unknown): ScheduleEntryRow {
  const r = row as { version_id: string; room_id: string | null; entry: ScheduleEntry & { teaching_assignments: ScheduleEntryRow["teaching_assignment"] } };
  const { teaching_assignments, ...entry } = r.entry;
  return { ...entry, room_id: r.room_id, version_id: r.version_id, teaching_assignment: teaching_assignments };
}

/** Rows of the version in force (versions load once and are shared by every schedule hook). */
function useInForce<Q extends { data: ScheduleEntryRow[] | undefined; isLoading: boolean; isPending: boolean }>(q: Q, opts?: VersionOpts) {
  const v = useTimetableVersions();
  const pinned = usePinnedVersion();
  const versionId = opts?.versionId ?? pinned;
  const data = useMemo(
    () => (q.data && v.data ? inForce(q.data, v.data, opts?.at ?? todayIso(), versionId) : undefined),
    [q.data, v.data, opts?.at, versionId],
  );
  return { ...q, data, isLoading: q.isLoading || v.isLoading, isPending: q.isPending || v.isPending };
}

export function useClassroomSchedule(classroomId: string | null, academicYear: number, term: number | null, opts?: VersionOpts) {
  const q = useQuery({
    queryKey: ["schedule_entries", "by_classroom", classroomId, academicYear, term],
    enabled: !!classroomId,
    queryFn: async (): Promise<ScheduleEntryRow[]> => {
      let q = supabase
        .from("timetable_version_entries")
        .select(`version_id, room_id, ${ENTRY}`)
        .eq("entry.teaching_assignments.classroom_id", classroomId!)
        .eq("entry.teaching_assignments.academic_year", academicYear);
      q = term === null ? q.is("entry.teaching_assignments.term", null) : q.eq("entry.teaching_assignments.term", term);
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []).map(mapRow);
    },
  });
  return useInForce(q, opts);
}

export const useTeacherSchedule = (teacherId: string | null, academicYear: number, term: number | null, opts?: VersionOpts) =>
  useScheduleOf("teacher_id", teacherId, academicYear, term, opts);

/** The same, for a ครูพิเศษ (an external teacher with no profile). */
export const useExternalTeacherSchedule = (externalId: string | null, academicYear: number, term: number | null, opts?: VersionOpts) =>
  useScheduleOf("external_teacher_id", externalId, academicYear, term, opts);

function useScheduleOf(column: "teacher_id" | "external_teacher_id", teacherId: string | null, academicYear: number, term: number | null, opts?: VersionOpts) {
  const q = useQuery({
    queryKey: ["schedule_entries", column === "teacher_id" ? "by_teacher" : "by_external_teacher", teacherId, academicYear, term],
    enabled: !!teacherId,
    queryFn: async (): Promise<ScheduleEntryRow[]> => {
      let q = supabase
        .from("timetable_version_entries")
        .select(`version_id, room_id, ${ENTRY}`)
        .eq(`entry.teaching_assignments.${column}`, teacherId!)
        .eq("entry.teaching_assignments.academic_year", academicYear);
      q = term === null ? q.is("entry.teaching_assignments.term", null) : q.eq("entry.teaching_assignments.term", term);
      const { data, error } = await q;
      if (error) throw error;
      return (data ?? []).map(mapRow);
    },
  });
  return useInForce(q, opts);
}

/** Every placed entry of a department for one year/term, in every version (filter with inForce). Also called directly to explain a conflict with fresh data. */
export async function fetchDepartmentSchedule(
  departmentId: string,
  academicYear: number,
  term: number | null,
  opts?: VersionOpts,
): Promise<ScheduleEntryRow[]> {
  let q = supabase
    .from("timetable_version_entries")
    .select(
      "version_id, room_id, entry:schedule_entries!inner(*, teaching_assignments!inner(teacher_id,external_teacher_id,subject_id,classroom_id,periods_per_week,group_id,academic_year,term,classroom:classrooms!inner(grade_level:grade_levels!inner(department_id))))",
    )
    .eq("entry.teaching_assignments.academic_year", academicYear)
    .eq("entry.teaching_assignments.classroom.grade_level.department_id", departmentId);
  q = term === null ? q.is("entry.teaching_assignments.term", null) : q.eq("entry.teaching_assignments.term", term);
  const { data, error } = await q;
  if (error) throw error;
  const rows = (data ?? []).map(mapRow);
  return inForce(rows, await fetchTimetableVersions(departmentId), opts?.at ?? todayIso(), opts?.versionId);
}

/** The faint "other teachers" layer. Off until `enabled`. */
export function useDepartmentSchedule(
  departmentId: string | null,
  academicYear: number,
  term: number | null,
  enabled: boolean,
  opts?: VersionOpts,
) {
  const pinned = usePinnedVersion();
  const o = { ...opts, versionId: opts?.versionId ?? pinned };
  return useQuery({
    queryKey: ["schedule_entries", "by_department", departmentId, academicYear, term, o.at ?? null, o.versionId ?? null],
    enabled: enabled && !!departmentId,
    queryFn: () => fetchDepartmentSchedule(departmentId!, academicYear, term, o),
  });
}

export type ScheduleEntryDraft = Pick<ScheduleEntry, "teaching_assignment_id" | "day_of_week" | "period_no"> & {
  room_id?: string | null;
  /** Default: the version in force today for the assignment's department. */
  version_id?: string;
};

/** The version a write without an explicit version goes to: the one in force today for the assignment's department. */
async function versionOfAssignment(assignmentId: string): Promise<string> {
  const { data, error } = await supabase
    .from("teaching_assignments")
    .select("classroom:classrooms!inner(grade_level:grade_levels!inner(department_id))")
    .eq("id", assignmentId)
    .single();
  if (error) throw error;
  const dept = (data as unknown as { classroom: { grade_level: { department_id: string } } }).classroom.grade_level.department_id;
  return currentVersionId(dept);
}

/** Same for an existing slot: the version in force today among the ones that list it. */
async function versionOfEntry(entryId: string): Promise<string> {
  const { data, error } = await supabase.from("timetable_version_entries").select("version_id").eq("entry_id", entryId);
  if (error) throw error;
  const mine = new Set((data ?? []).map((r) => r.version_id));
  const versions = await fetchTimetableVersions();
  const today = todayIso();
  const current = [...new Set(versions.map((v) => v.department_id))].map((d) => versionAt(versions, d, today)?.id).find((id) => id && mine.has(id));
  const id = current ?? [...mine][0];
  if (!id) throw new Error("ไม่พบคาบนี้ในตารางสอน");
  return id;
}

export function useCreateScheduleEntry() {
  const qc = useQueryClient();
  const pinned = usePinnedVersion();
  return useMutation({
    mutationFn: async (draft: ScheduleEntryDraft) => {
      const { error } = await supabase.rpc("place_timetable_slot", {
        p_version_id: draft.version_id ?? pinned ?? (await versionOfAssignment(draft.teaching_assignment_id)),
        p_assignment_id: draft.teaching_assignment_id,
        p_day_of_week: draft.day_of_week,
        p_period_no: draft.period_no,
        p_room_id: draft.room_id ?? null,
      });
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["schedule_entries"] }),
  });
}

/** Drag-move: same assignment, new slot, in one version (the others keep the old slot). The DB trigger re-checks period type, conflicts and term lock. */
export function useMoveScheduleEntry() {
  const qc = useQueryClient();
  const pinned = usePinnedVersion();
  return useMutation({
    mutationFn: async ({ id, day_of_week, period_no, version_id }: { id: string; day_of_week: number; period_no: number; version_id?: string }) => {
      const { error } = await supabase.rpc("move_timetable_slot", {
        p_version_id: version_id ?? pinned ?? (await versionOfEntry(id)),
        p_entry_id: id,
        p_day_of_week: day_of_week,
        p_period_no: period_no,
      });
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["schedule_entries"] }),
  });
}

/** Take a slot out of one version; the slot row itself stays while attendance or a cover still points at it. */
export function useDeleteScheduleEntry() {
  const qc = useQueryClient();
  const pinned = usePinnedVersion();
  return useMutation({
    mutationFn: async (arg: string | { id: string; version_id?: string }) => {
      const { id, version_id } = typeof arg === "string" ? { id: arg, version_id: undefined } : arg;
      const { error } = await supabase.rpc("remove_timetable_slot", { p_version_id: version_id ?? pinned ?? (await versionOfEntry(id)), p_entry_id: id });
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["schedule_entries"] }),
  });
}

/** Set or clear the physical room of a placed entry in one version. The DB trigger rejects a double-booked room. */
export function useSetEntryRoom() {
  const qc = useQueryClient();
  const pinned = usePinnedVersion();
  return useMutation({
    mutationFn: async ({ id, room_id, version_id }: { id: string; room_id: string | null; version_id?: string }) => {
      const { error } = await supabase.rpc("set_timetable_slot_room", {
        p_version_id: version_id ?? pinned ?? (await versionOfEntry(id)),
        p_entry_id: id,
        p_room_id: room_id,
      });
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["schedule_entries"] }),
  });
}

// ----------------------------------------------------------------------- rooms
// Per-department physical rooms (migration 0161). Retired rooms stay listed
// so old entries still show a name; pickers filter on is_active themselves.

export function useRooms(departmentId: string | null) {
  return useQuery({
    queryKey: ["rooms", departmentId],
    enabled: !!departmentId,
    queryFn: async (): Promise<Room[]> => {
      const { data, error } = await supabase
        .from("rooms")
        .select("*")
        .eq("department_id", departmentId!)
        .order("name");
      if (error) throw error;
      return data;
    },
  });
}

export function useSaveRoom() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (r: { id?: string; department_id: string; name: string; is_active?: boolean }) => {
      const { id, ...fields } = r;
      const { error } = id
        ? await supabase.from("rooms").update(fields).eq("id", id)
        : await supabase.from("rooms").insert(fields);
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["rooms"] }),
  });
}
