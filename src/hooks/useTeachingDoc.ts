import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DocTemplate, DocTemplateSlot } from "@/lib/database.types";
import { compressImage } from "@/lib/image";
import { storage } from "@/lib/storage";
import { supabase } from "@/lib/supabase";

// Teaching documents (worker migration 0019): read through the API, written only by the teaching_doc_save RPC.

export type DocPageDraft = { key: string; template_id: string; blocks: Record<string, string> };
export type TeachingDoc = { id: string; version: number; studentVisible: boolean; pages: DocPageDraft[] };
export type TemplateWithSlots = DocTemplate & { slots: DocTemplateSlot[] };

const BUCKET = "teaching-doc-images";

export function useTeachingDoc(lessonId: string, topicId: string | null) {
  return useQuery({
    queryKey: ["teaching_doc", lessonId, topicId],
    queryFn: async (): Promise<TeachingDoc | null> => {
      let q = supabase.from("teaching_docs").select("id, version, student_visible, pages:teaching_doc_pages(id, template_id, sort_order, blocks:teaching_doc_blocks(slot_id, body))").eq("lesson_id", lessonId);
      q = topicId ? q.eq("topic_id", topicId) : q.is("topic_id", null);
      const { data, error } = await q.maybeSingle();
      if (error) throw error;
      if (!data) return null;
      const d = data as unknown as { id: string; version: number; student_visible: number; pages: { id: string; template_id: string; sort_order: number; blocks: { slot_id: string; body: string }[] }[] };
      return { id: d.id, version: d.version, studentVisible: d.student_visible === 1, pages: [...d.pages].sort((a, b) => a.sort_order - b.sort_order).map((p) => ({ key: p.id, template_id: p.template_id, blocks: Object.fromEntries(p.blocks.map((b) => [b.slot_id, b.body])) })) };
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

export function useSetDocVisible(lessonId: string, topicId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ docId, visible }: { docId: string; visible: boolean }) => {
      const { error } = await supabase.rpc("teaching_doc_set_visible", { p_doc_id: docId, p_visible: visible });
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["teaching_doc", lessonId, topicId] }),
  });
}

/** Which documents a lesson has (the lesson's own, and which topics): what a row shows as "has a document". Students only get the ones shown to them (read policy). */
export function useDocStatus(lessonId: string) {
  return useQuery({
    queryKey: ["teaching_doc", "status", lessonId],
    queryFn: async () => {
      const { data, error } = await supabase.from("teaching_docs").select("topic_id, pages:teaching_doc_pages(count)").eq("lesson_id", lessonId);
      if (error) throw error;
      const rows = data as unknown as { topic_id: string | null; pages: { count: number }[] }[];
      const withPages = rows.filter((r) => (r.pages[0]?.count ?? 0) > 0);
      return { lesson: withPages.some((r) => r.topic_id === null), topics: new Set(withPages.flatMap((r) => (r.topic_id ? [r.topic_id] : []))) };
    },
  });
}
