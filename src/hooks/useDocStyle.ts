import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DocStyle } from "@/lib/database.types";
import { supabase } from "@/lib/supabase";

// School-wide look of teaching documents (worker migration 0018: one row, id 1). Everyone signed in reads; super_admin / director write.

export function useDocStyle() {
  return useQuery({
    queryKey: ["doc_style"],
    queryFn: async (): Promise<DocStyle> => {
      const { data, error } = await supabase.from("doc_style").select("*").eq("id", 1).single();
      if (error) throw error;
      return data as DocStyle;
    },
  });
}

export function useSaveDocStyle() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (patch: Partial<Pick<DocStyle, "font" | "accent" | "header_note">>) => {
      const { error } = await supabase.from("doc_style").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", 1);
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["doc_style"] }),
  });
}
