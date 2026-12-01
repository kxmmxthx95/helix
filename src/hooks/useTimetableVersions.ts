import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useContext } from "react";
import type { TimetableActivationSummary, TimetableVersion } from "@/lib/database.types";
import { supabase } from "@/lib/supabase";
import { versionAt } from "@/lib/timetableVersion";
import { todayIso } from "@/lib/utils";

// ------------------------------------------------------------- timetable_versions
// A timetable (period grid + the slots each class uses) is a version; the one in force on a date is the latest active version
// that has started (lib/timetableVersion). Few rows, so every hook reads them all and picks in the browser.

export async function fetchTimetableVersions(departmentId?: string | null): Promise<TimetableVersion[]> {
  let q = supabase.from("timetable_versions").select("*").order("effective_from");
  if (departmentId) q = q.eq("department_id", departmentId);
  const { data, error } = await q;
  if (error) throw error;
  return data;
}

export function useTimetableVersions(departmentId?: string | null) {
  return useQuery({
    queryKey: ["timetable_versions", departmentId ?? "all"],
    queryFn: () => fetchTimetableVersions(departmentId),
    staleTime: 60_000,
  });
}

/** The version in force for a department on `at` (default today). `versionId` is undefined until the versions are loaded. */
export function useVersionIdAt(departmentId: string | null | undefined, at?: string) {
  const q = useTimetableVersions(departmentId);
  const versionId = departmentId && q.data ? versionAt(q.data, departmentId, at ?? todayIso())?.id : undefined;
  return { versionId, isLoading: q.isLoading };
}

/** Same, for the mutations that write into "the timetable as it is today". */
export async function currentVersionId(departmentId: string, at?: string): Promise<string> {
  const v = versionAt(await fetchTimetableVersions(departmentId), departmentId, at ?? todayIso());
  if (!v) throw new Error("ยังไม่มีตารางสอนที่ใช้อยู่สำหรับแผนกนี้");
  return v.id;
}

/**
 * The timetable version the Timetable page is working on (a draft being edited, or a past one being looked at); undefined = the one in force today.
 * Every schedule / period hook and mutation falls back to it, so the editor needs no version argument at its call sites.
 */
export const PinnedVersionContext = createContext<string | undefined>(undefined);
export const usePinnedVersion = () => useContext(PinnedVersionContext);

// ------------------------------------------------------------- draft → start from a date → undo
const refresh = (qc: ReturnType<typeof useQueryClient>) =>
  Promise.all(["timetable_versions", "schedule_entries", "period_definitions", "teaching_plan_slots", "attendance_covers"].map((k) => qc.invalidateQueries({ queryKey: [k] })));

/** A new draft: a copy of the timetable in force today (empty if none yet). Resolves to the draft's id. */
export function useCreateTimetableDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { departmentId: string; name: string; blank?: boolean }): Promise<string> => {
      const { data, error } = await supabase.rpc("create_timetable_draft", { p_department_id: v.departmentId, p_name: v.name, p_blank: v.blank ?? false });
      if (error) throw error;
      return data as string;
    },
    onSettled: () => void refresh(qc),
  });
}

export function useDeleteTimetableDraft() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (versionId: string) => {
      const { error } = await supabase.rpc("delete_timetable_draft", { p_version_id: versionId });
      if (error) throw error;
    },
    onSettled: () => void refresh(qc),
  });
}

/** What starting the draft on that date would change — nothing is changed. */
export function usePreviewTimetableActivation() {
  return useMutation({
    mutationFn: async (v: { versionId: string; from: string }): Promise<TimetableActivationSummary> => {
      const { data, error } = await supabase.rpc("preview_timetable_activation", { p_version_id: v.versionId, p_effective_from: v.from });
      if (error) throw error;
      return data as TimetableActivationSummary;
    },
  });
}

export function useActivateTimetable() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { versionId: string; from: string }): Promise<TimetableActivationSummary> => {
      const { data, error } = await supabase.rpc("activate_timetable", { p_version_id: v.versionId, p_effective_from: v.from });
      if (error) throw error;
      return data as TimetableActivationSummary;
    },
    onSettled: () => void refresh(qc),
  });
}

export function useUndoTimetableActivation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (versionId: string) => {
      const { error } = await supabase.rpc("undo_timetable_activation", { p_version_id: versionId });
      if (error) throw error;
    },
    onSettled: () => void refresh(qc),
  });
}
