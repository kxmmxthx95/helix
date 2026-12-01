import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ExternalTeacher } from "@/lib/database.types";
import { supabase } from "@/lib/supabase";

// ครูพิเศษ (external teachers): a name only, school-wide, no login (worker migration 0003).
// Used wherever a teaching_assignments row can be taught by someone who is not a profile.

const KEY = ["external_teachers"];

export function useExternalTeachers() {
  return useQuery({
    queryKey: KEY,
    staleTime: 60_000,
    queryFn: async (): Promise<ExternalTeacher[]> => {
      const { data, error } = await supabase.from("external_teachers").select("*").order("name");
      if (error) throw error;
      return data as ExternalTeacher[];
    },
  });
}

export function useCreateExternalTeacher() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (name: string) => {
      const { data, error } = await supabase.from("external_teachers").insert({ name: name.trim() }).select("id").single();
      if (error) throw (error as { code?: string }).code === "23505" ? new Error("มีชื่อนี้อยู่แล้ว") : error;
      return data.id as string;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
}

export function useRenameExternalTeacher() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, name }: { id: string; name: string }) => {
      const { error } = await supabase.from("external_teachers").update({ name: name.trim() }).eq("id", id);
      if (error) throw (error as { code?: string }).code === "23505" ? new Error("มีชื่อนี้อยู่แล้ว") : error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
}

export function useDeleteExternalTeacher() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("external_teachers").delete().eq("id", id);
      if (error) {
        // 23503: teaching_assignments (on delete restrict) still point at this teacher
        if ((error as { code?: string }).code === "23503") throw new Error("ลบไม่ได้ — ครูพิเศษคนนี้ยังมีรายวิชาที่สอน");
        throw error;
      }
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
}
