import { useQuery } from "@tanstack/react-query";
import type { TimetableVersion } from "@/lib/database.types";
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
