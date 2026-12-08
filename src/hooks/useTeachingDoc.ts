import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DocTemplate, DocTemplateSlot } from "@/lib/database.types";
import { compressImage } from "@/lib/image";
import { storage } from "@/lib/storage";
import { supabase } from "@/lib/supabase";

// Teaching documents (worker migration 0019): read through the API, written only by the teaching_doc_save RPC.

export type DocPageDraft = { key: string; template_id: string; blocks: Record<string, string> };
export type TeachingDoc = { id: string; version: number; pages: DocPageDraft[] };
export type TemplateWithSlots = DocTemplate & { slots: DocTemplateSlot[] };

const BUCKET = "teaching-doc-images";

export function useTeachingDoc(lessonId: string, topicId: string | null) {
  return useQuery({
    queryKey: ["teaching_doc", lessonId, topicId],
    queryFn: async (): Promise<TeachingDoc | null> => {
      let q = supabase.from("teaching_docs").select("id, version, pages:teaching_doc_pages(id, template_id, sort_order, blocks:teaching_doc_blocks(slot_id, body))").eq("lesson_id", lessonId);
      q = topicId ? q.eq("topic_id", topicId) : q.is("topic_id", null);
      const { data, error } = await q.maybeSingle();
      if (error) throw error;
      if (!data) return null;
      const d = data as unknown as { id: string; version: number; pages: { id: string; template_id: string; sort_order: number; blocks: { slot_id: string; body: string }[] }[] };
      return { id: d.id, version: d.version, pages: [...d.pages].sort((a, b) => a.sort_order - b.sort_order).map((p) => ({ key: p.id, template_id: p.template_id, blocks: Object.fromEntries(p.blocks.map((b) => [b.slot_id, b.body])) })) };
    },
  });
}

/** Templates a lesson may use: those of the learning areas of the subjects it is tagged with (all templates when it has no tag yet). */
export function useLessonTemplates(lessonId: string) {
  return useQuery({
    queryKey: ["teaching_doc", "templates", lessonId],
    queryFn: async (): Promise<TemplateWithSlots[]> => {
      const tags = await supabase.from("plan_lesson_subjects").select("subjects(learning_area_id)").eq("lesson_id", lessonId);
      if (tags.error) throw tags.error;
      const areas = [...new Set((tags.data as unknown as { subjects: { learning_area_id: string } | null }[]).flatMap((t) => (t.subjects ? [t.subjects.learning_area_id] : [])))];
      let q = supabase.from("doc_templates").select("*, slots:doc_template_slots(*)").order("sort_order").order("created_at").order("id");
      if (areas.length) q = q.in("learning_area_id", areas);
      const { data, error } = await q;
      if (error) throw error;
      return data as unknown as TemplateWithSlots[];
    },
  });
}

export function useSaveTeachingDoc(lessonId: string, topicId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ version, pages }: { version: number; pages: DocPageDraft[] }) => {
      const { error } = await supabase.rpc("teaching_doc_save", { p_lesson_id: lessonId, p_topic_id: topicId, p_version: version, p_pages: pages.map((p) => ({ template_id: p.template_id, blocks: p.blocks })) });
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["teaching_doc", lessonId, topicId] }),
  });
}

/** Resizes (max 1600px) and uploads a slot picture under the lesson's folder; returns its public URL. */
export async function uploadDocImage(file: File, lessonId: string): Promise<string> {
  const blob = await compressImage(file, 1600, 0.85);
  const path = `${lessonId}/${crypto.randomUUID()}.jpg`;
  const { error } = await storage.from(BUCKET).upload(path, blob);
  if (error) throw error;
  return storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
}
