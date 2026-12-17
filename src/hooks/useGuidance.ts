import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { GuidanceResult } from "@/lib/database.types";
import { supabase } from "@/lib/supabase";

/** A student's finished inventories, newest first. RLS decides who may read them (self, guardian, teachers of the room, heads). */
export function useGuidanceResults(studentId: string | null) {
  return useQuery({
    queryKey: ["guidance_results", studentId],
    enabled: !!studentId,
    queryFn: async (): Promise<GuidanceResult[]> => {
      const { data, error } = await supabase.from("guidance_results").select("*").eq("student_id", studentId!).order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

export function useSubmitGuidance() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (answers: number[]) => {
      const { error } = await supabase.rpc("guidance_submit", { p_answers: answers });
      if (error) throw error;
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["guidance_results"] }),
  });
}
