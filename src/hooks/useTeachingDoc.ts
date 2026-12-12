import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Value } from "platejs";
import { compressImage } from "@/lib/image";
import { storage } from "@/lib/storage";
import { supabase } from "@/lib/supabase";

// Teaching documents (worker migrations 0019, 0023): one flowing Plate document per lesson / topic. Read through the API, written only by the teaching_doc_save RPC.

export type TeachingDoc = { id: string; version: number; studentVisible: boolean; body: Value };

const BUCKET = "teaching-doc-images";

export const parseDocBody = (body: string | null | undefined): Value => {
  try {
    const v = JSON.parse(body ?? "[]");
    if (Array.isArray(v) && v.length) return v as Value;
  } catch { /* fall through to an empty paragraph */ }
  return [{ type: "p", children: [{ text: "" }] }];
};

export function useTeachingDoc(lessonId: string, topicId: string | null) {
  return useQuery({
    queryKey: ["teaching_doc", lessonId, topicId],
    queryFn: async (): Promise<TeachingDoc | null> => {
      let q = supabase.from("teaching_docs").select("id, version, student_visible, body").eq("lesson_id", lessonId);
      q = topicId ? q.eq("topic_id", topicId) : q.is("topic_id", null);
      const { data, error } = await q.maybeSingle();
      if (error) throw error;
      if (!data) return null;
      const d = data as unknown as { id: string; version: number; student_visible: number; body: string };
      return { id: d.id, version: d.version, studentVisible: d.student_visible === 1, body: parseDocBody(d.body) };
    },
    // The editor owns the content once open: a background refetch must not swap it under the caret (autosave keeps the version itself).
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
}

/** Saves the whole body if `version` is still the latest; resolves to the new version. The caller keeps the version (no refetch: the editor already holds the content). */
export function useSaveTeachingDoc(lessonId: string, topicId: string | null) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ version, body }: { version: number; body: Value }) => {
      const { data, error } = await supabase.rpc("teaching_doc_save", { p_lesson_id: lessonId, p_topic_id: topicId, p_version: version, p_body: JSON.stringify(body) });
      if (error) throw error;
      return (data as { id: string; version: number });
    },
    onSuccess: (r, { body }) => {
      qc.setQueryData<TeachingDoc | null>(["teaching_doc", lessonId, topicId], (old) => ({ id: r.id, version: r.version, studentVisible: old?.studentVisible ?? true, body }));
      void qc.invalidateQueries({ queryKey: ["teaching_doc", "status", lessonId] });
    },
  });
}

/** Resizes (max 1600px, JPEG) and uploads a picture under the lesson's folder; returns its public URL. */
export async function uploadDocImage(file: Blob, lessonId: string): Promise<string> {
  if (file.size > 10 * 1024 * 1024) throw new Error("รูปใหญ่เกิน 10 MB");
  const blob = await compressImage(file, 1600, 0.85);
  const path = `${lessonId}/${crypto.randomUUID()}.jpg`;
  const { error } = await storage.from(BUCKET).upload(path, blob, { cacheControl: "31536000" });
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
    onSuccess: (_r, { visible }) => qc.setQueryData<TeachingDoc | null>(["teaching_doc", lessonId, topicId], (old) => (old ? { ...old, studentVisible: visible } : old)),
  });
}

/** Which documents a lesson has (the lesson's own, and which topics): what a row shows as "has a document". Students only get the ones shown to them (read policy). */
export function useDocStatus(lessonId: string) {
  return useQuery({
    queryKey: ["teaching_doc", "status", lessonId],
    queryFn: async () => {
      const { data, error } = await supabase.from("teaching_docs").select("topic_id").eq("lesson_id", lessonId).neq("body", "[]");
      if (error) throw error;
      const rows = data as unknown as { topic_id: string | null }[];
      return { lesson: rows.some((r) => r.topic_id === null), topics: new Set(rows.flatMap((r) => (r.topic_id ? [r.topic_id] : []))) };
    },
  });
}
