import { fetchAll } from "@/lib/fetchAll";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { StudentLeaveRequest } from "@/lib/database.types";
import { supabase } from "@/lib/supabase";
import { uploadLeaveAttachment } from "@/hooks/useLeave";

// ------------------------------------------------------- student_leave_requests
// Separate domain from leave_requests (staff) — see migration 0035. A parent
// or the student submits; the current homeroom teacher (or can_manage() in
// department) approves; approval auto-fills attendance_records via a DB
// trigger — nothing to do client-side for that part.

export function useStudentLeaveRequests(studentId: string | null) {
  return useQuery({
    queryKey: ["student_leave_requests", "by_student", studentId],
    enabled: !!studentId,
    queryFn: () => fetchAll<StudentLeaveRequest>((from, to) => supabase
      .from("student_leave_requests")
      .select("*")
      .eq("student_id", studentId!)
      .order("start_date", { ascending: false })
      .order("id")
      .range(from, to)),
  });
}

export type PendingStudentLeaveRequest = StudentLeaveRequest & {
  student: {
    department_id: string;
    student_code: string;
    first_name: string;
    last_name: string;
    avatar_path: string | null;
    updated_at: string;
    profile: { avatar_path: string | null; updated_at: string } | null;
  } | null;
};

/** RLS already limits this to the caller's approval scope (current homeroom, or can_manage() in department). */
export function usePendingStudentLeaveApprovals() {
  return useQuery({
    queryKey: ["student_leave_requests", "pending"],
    queryFn: async (): Promise<PendingStudentLeaveRequest[]> => {
      const { data, error } = await supabase
        .from("student_leave_requests")
        .select("*, student:students(department_id, student_code, first_name, last_name, avatar_path, updated_at, profile:profiles!profile_id(avatar_path, updated_at))")
        .eq("status", "pending")
        .order("start_date");
      if (error) throw error;
      return data as unknown as PendingStudentLeaveRequest[];
    },
  });
}

/** Approved leave rows covering `date` for any of `studentIds` — feeds the auto-leave lock in period check-in (server also enforces this via a trigger, see migration 0037). */
export function useApprovedLeaveOnDate(studentIds: string[], date: string) {
  return useQuery({
    queryKey: ["student_leave_requests", "approved_on_date", studentIds, date],
    enabled: studentIds.length > 0 && !!date,
    queryFn: async (): Promise<Set<string>> => {
      const { data, error } = await supabase
        .from("student_leave_requests")
        .select("student_id")
        .in("student_id", studentIds)
        .eq("status", "approved")
        .lte("start_date", date)
        .gte("end_date", date);
      if (error) throw error;
      return new Set(data.map((r) => r.student_id));
    },
  });
}

export function useRequestStudentLeave() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (params: {
      studentId: string;
      submittedBy: string;
      startDate: string;
      endDate: string;
      reason: string;
      leaveTypeId: string;
      file: File | null;
      /** Teacher/manager filing for the student: inserted already approved (migration 0178). */
      onBehalf?: boolean;
    }) => {
      const attachmentPath = params.file ? await uploadLeaveAttachment(params.submittedBy, params.file) : null;
      const { error } = await supabase.from("student_leave_requests").insert({
        student_id: params.studentId,
        submitted_by: params.submittedBy,
        start_date: params.startDate,
        end_date: params.endDate,
        reason: params.reason,
        leave_type_id: params.leaveTypeId,
        attachment_path: attachmentPath,
        ...(params.onBehalf && {
          status: "approved" as const,
          approved_by: params.submittedBy,
          approved_at: new Date().toISOString(),
        }),
      });
      if (error) throw new Error(error.message);
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["student_leave_requests"] });
      void qc.invalidateQueries({ queryKey: ["attendance_records"] });
    },
  });
}

export function useCancelStudentLeaveRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase
        .from("student_leave_requests")
        .update({ status: "cancelled" })
        .eq("id", id);
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["student_leave_requests"] }),
  });
}

export function useSetStudentLeaveStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      status,
      approvedBy,
    }: {
      id: string;
      status: "approved" | "rejected";
      approvedBy: string;
    }) => {
      const { error } = await supabase
        .from("student_leave_requests")
        .update({ status, approved_by: approvedBy, approved_at: new Date().toISOString() })
        .eq("id", id);
      if (error) throw error;
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["student_leave_requests"] });
      void qc.invalidateQueries({ queryKey: ["attendance_records"] });
    },
  });
}
