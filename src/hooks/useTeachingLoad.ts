import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TeachingAssignment } from "@/lib/database.types";
import { supabase } from "@/lib/supabase";

// ------------------------------------------------------------- teaching_assignments
// ครูสอนวิชาอะไรให้ห้องไหน + คาบ/สัปดาห์ (see migration 0017). Fetched once per
// department/year/term for every teacher at once — the page groups client-side
// into a per-teacher total (for the load-alert list) and a per-teacher detail
// view, rather than issuing one query per teacher.

export function useDepartmentTeachingAssignments(
  departmentId: string | null,
  academicYear: number,
  term: number | null,
) {
  return useQuery({
    queryKey: ["teaching_assignments", "by_department", departmentId, academicYear, term],
    enabled: !!departmentId,
    queryFn: async (): Promise<TeachingAssignment[]> => {
      let q = supabase
        .from("teaching_assignments")
        // Department via the classroom, not the teacher: teacherless activities (0084) have no teacher row to join.
        .select("*, classroom:classrooms!inner(grade_level:grade_levels!inner(department_id))")
        .eq("classroom.grade_level.department_id", departmentId!)
        .eq("academic_year", academicYear);
      q = term === null ? q.is("term", null) : q.eq("term", term);
      const { data, error } = await q;
      if (error) throw error;
      return data as unknown as TeachingAssignment[];
    },
  });
}

export type TeachingAssignmentDraft = Pick<
  TeachingAssignment,
  "teacher_id" | "subject_id" | "classroom_id" | "academic_year" | "term" | "periods_per_week"
> & { external_teacher_id?: string | null };

export function useCreateTeachingAssignment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (draft: TeachingAssignmentDraft) => {
      const { error } = await supabase.from("teaching_assignments").insert(draft);
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["teaching_assignments"] }),
  });
}

export function useUpdateTeachingAssignmentPeriods() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, periods_per_week }: { id: string; periods_per_week: number }) => {
      const { error } = await supabase
        .from("teaching_assignments")
        .update({ periods_per_week })
        .eq("id", id);
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["teaching_assignments"] }),
  });
}

/** Hand an activity over to a teacher or an external teacher, or take the teacher off (both null). The DB only allows both null for activity subjects. */
export function useUpdateAssignmentTeacher() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, teacher_id, external_teacher_id = null }: { id: string; teacher_id: string | null; external_teacher_id?: string | null }) => {
      const { error } = await supabase.from("teaching_assignments").update({ teacher_id, external_teacher_id }).eq("id", id);
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["teaching_assignments"] }),
  });
}

/** ส่งต่อภาระงานของครูที่ย้ายออก (migration 0210): one call, all-or-nothing. */
export function useHandoverAssignments() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ items, effective }: { items: { assignment_id: string; to_teacher: string }[]; effective: string }) => {
      const { data, error } = await supabase.rpc("handover_teaching_assignments", {
        p_items: items,
        p_effective: effective,
      });
      if (error) throw error;
      return data;
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["teaching_assignments"] });
      void qc.invalidateQueries({ queryKey: ["exam_sessions"] });
    },
  });
}

export function useDeleteTeachingAssignment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("teaching_assignments").delete().eq("id", id);
      if (error) {
        // 23503: period_attendance_records (on delete restrict) still point at this load's timetable slots
        if ((error as { code?: string }).code === "23503")
          throw new Error("ลบไม่ได้ — ภาระงานนี้มีข้อมูลเช็คชื่อรายคาบแล้ว");
        throw error;
      }
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["teaching_assignments"] }),
  });
}

// ------------------------------------------------------------------ group_id
// Tags 2+ assignment rows as an intentional เรียนรวม/แบ่งคาบ overlap — the
// schedule_entries conflict trigger skips rows that share a group_id (see
// migration 0019). Joining an already-grouped target reuses its group_id
// rather than creating a second group.

export function useLinkAssignmentGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ assignmentId, targetId }: { assignmentId: string; targetId: string }) => {
      const { data: target, error: fetchError } = await supabase
        .from("teaching_assignments")
        .select("group_id")
        .eq("id", targetId)
        .single();
      if (fetchError) throw fetchError;

      const groupId = target.group_id ?? crypto.randomUUID();
      const ids = target.group_id ? [assignmentId] : [assignmentId, targetId];
      const { error } = await supabase.from("teaching_assignments").update({ group_id: groupId }).in("id", ids);
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["teaching_assignments"] }),
  });
}

/** Puts every picked assignment into one group: reuses a group_id one of them already has, else mints a new one. */
export function useLinkAssignments() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (picked: { id: string; group_id: string | null }[]) => {
      const groupId = picked.find((a) => a.group_id)?.group_id ?? crypto.randomUUID();
      const { error } = await supabase
        .from("teaching_assignments")
        .update({ group_id: groupId })
        .in("id", picked.map((a) => a.id));
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["teaching_assignments"] }),
  });
}

export function useUnlinkAssignmentGroup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("teaching_assignments").update({ group_id: null }).eq("id", id);
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["teaching_assignments"] }),
  });
}

