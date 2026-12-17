import { fetchAll } from "@/lib/fetchAll";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { LeaveRequest, LeaveStatus, Profile } from "@/lib/database.types";
import { supabase } from "@/lib/supabase";
import { storage } from "@/lib/storage";
import { bangkok, rulesAt, type Audience, type Policy } from "../../shared/leave";

export function useLeavePolicy(audience: Audience, history = false) {
  return useQuery({
    queryKey: ["leave_types", audience, history],
    queryFn: async () => {
      const { data, error } = await supabase.rpc("leave_policy", { audience, action: history ? "history" : "read" });
      if (error) throw new Error(error.message);
      return data as Policy;
    },
  });
}

export function useLeaveTypes(audience: Audience = "staff", date = "") {
  const query = useLeavePolicy(audience);
  const types = query.data ? [...rulesAt(query.data, date || bangkok().date).types.values()] : [];
  return { ...query, policy: query.data, data: types.sort((a,b) => a.name.localeCompare(b.name,"th")) };
}

// --------------------------------------------------------------- leave_requests
// The Worker counts pending and approved days per quota period when a request is submitted.

export function useMyLeaveRequests(profileId: string | null) {
  return useQuery({
    queryKey: ["leave_requests", "mine", profileId],
    enabled: !!profileId,
    queryFn: () => fetchAll<LeaveRequest>((from, to) => supabase
      .from("leave_requests")
      .select("*")
      .eq("profile_id", profileId!)
      .order("start_date", { ascending: false })
      .order("id")
      .range(from, to)),
  });
}

/** RLS already limits this to the caller's approval scope (own department, or org-wide). Empty status = all. */
export function useLeaveApprovals(status: LeaveStatus | "") {
  return useQuery({
    queryKey: ["leave_requests", "approvals", status],
    queryFn: async (): Promise<LeaveRequest[]> => {
      let query = supabase.from("leave_requests").select("*").order("start_date", { ascending: false });
      if (status) query = query.eq("status", status);
      const { data, error } = await query;
      if (error) throw error;
      return data;
    },
  });
}

export type PendingStaffLeave = LeaveRequest & {
  profile: Pick<Profile, "department_id" | "prefix" | "first_name" | "last_name" | "avatar_path" | "updated_at"> | null;
};

/** Teacher/staff leave waiting for a decision, within the caller's scope (RLS) minus their own requests (a requester never approves their own; DB: 0148). */
export function usePendingStaffLeave(approverId: string, enabled: boolean) {
  return useQuery({
    queryKey: ["leave_requests", "pending_for_home", approverId],
    enabled,
    queryFn: async (): Promise<PendingStaffLeave[]> => {
      const { data, error } = await supabase
        .from("leave_requests")
        .select("*, profile:profiles!profile_id(department_id, prefix, first_name, last_name, avatar_path, updated_at)")
        .eq("status", "pending")
        .neq("profile_id", approverId)
        .order("start_date");
      if (error) throw error;
      return data as unknown as PendingStaffLeave[];
    },
  });
}

const LEAVE_BUCKET = "leave-attachments";

/** Uploads to the private bucket under `${ownerId}/...` (folder = auth.uid(), what the storage policies check). */
export async function uploadLeaveAttachment(ownerId: string, file: File): Promise<string> {
  const ext = file.name.includes(".") ? file.name.split(".").pop() : null;
  const path = `${ownerId}/${crypto.randomUUID()}${ext ? `.${ext}` : ""}`;
  const { error } = await storage.from(LEAVE_BUCKET).upload(path, file);
  if (error) throw error;
  return path;
}

export function useRequestLeave() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (params: {
      profileId: string;
      leaveTypeId: string;
      startDate: string;
      endDate: string;
      reason: string;
      file: File | null;
    }) => {
      const attachmentPath = params.file ? await uploadLeaveAttachment(params.profileId, params.file) : null;
      const { error } = await supabase.from("leave_requests").insert({
        profile_id: params.profileId,
        leave_type_id: params.leaveTypeId,
        start_date: params.startDate,
        end_date: params.endDate,
        reason: params.reason,
        attachment_path: attachmentPath,
      });
      if (error) throw new Error(error.message);
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["leave_requests"] }),
  });
}

export function useCancelLeaveRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("leave_requests").update({ status: "cancelled" }).eq("id", id);
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["leave_requests"] }),
  });
}

export function useSetLeaveStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      status,
      approvedBy,
    }: {
      id: string;
      status: Exclude<LeaveStatus, "pending" | "cancelled">;
      approvedBy: string;
    }) => {
      const { error } = await supabase
        .from("leave_requests")
        .update({ status, approved_by: approvedBy, approved_at: new Date().toISOString() })
        .eq("id", id);
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["leave_requests"] }),
  });
}

/** Private bucket — no public URL, sign one on demand (e.g. an approver opening the attachment). */
export async function leaveAttachmentUrl(path: string): Promise<string> {
  const { data, error } = await storage.from(LEAVE_BUCKET).createSignedUrl(path, 60);
  if (error) throw error;
  return data.signedUrl;
}
