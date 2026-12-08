import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DocStyle, DocTemplate, DocTemplateSlot } from "@/lib/database.types";
import { DEFAULT_TEMPLATES, type SlotDraft } from "@/lib/docTemplates";
import { supabase } from "@/lib/supabase";

// Teaching-document templates (worker migration 0018). Heads write; everyone signed in reads.

export type DocTemplateRow = DocTemplate & { slots: DocTemplateSlot[] };
/** A slot as the editor holds it: `id` is set for a saved slot, absent for a new one. */
export type EditSlot = SlotDraft & { id?: string };

const KEY = ["doc_templates"];

export function useDocTemplates(areaId: string | null) {
  return useQuery({
    queryKey: [...KEY, areaId],
    enabled: !!areaId,
    queryFn: async (): Promise<DocTemplateRow[]> => {
      const { data, error } = await supabase.from("doc_templates").select("*, slots:doc_template_slots(*)").eq("learning_area_id", areaId!).order("sort_order").order("created_at").order("id");
      if (error) throw error;
      return data as unknown as DocTemplateRow[];
    },
  });
}

function useInvalidating<V, R = void>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => void qc.invalidateQueries({ queryKey: KEY }) });
}

async function insertTemplate(areaId: string, name: string, sortOrder: number, slots: SlotDraft[]): Promise<string> {
  const { data, error } = await supabase.from("doc_templates").insert({ learning_area_id: areaId, name, sort_order: sortOrder }).select("id").single();
  if (error) throw error;
  const id = (data as { id: string }).id;
  if (!slots.length) return id;
  const { error: e2 } = await supabase.from("doc_template_slots").insert(slots.map((s) => ({ template_id: id, kind: s.kind, col: s.col, row: s.row, w: s.w, h: s.h })));
  if (e2) throw e2;
  return id;
}

/** Adds the five starter templates after the existing ones; a name already in the area is skipped (unique per area). */
export const useAddDefaultTemplates = () =>
  useInvalidating(async ({ areaId, existing }: { areaId: string; existing: DocTemplateRow[] }) => {
    const have = new Set(existing.map((t) => t.name));
    let order = existing.reduce((m, t) => Math.max(m, t.sort_order), -1) + 1;
    for (const t of DEFAULT_TEMPLATES) if (!have.has(t.name)) await insertTemplate(areaId, t.name, order++, t.slots);
  });

export const useCreateTemplate = () =>
  useInvalidating(async ({ areaId, name, sortOrder }: { areaId: string; name: string; sortOrder: number }) => insertTemplate(areaId, name, sortOrder, [{ kind: "content", col: 0, row: 0, w: 12, h: 16 }]));

/** Copies a template with its slots under a free name ("… (สำเนา)", "… (สำเนา 2)"); resolves to the new id. */
export const useDuplicateTemplate = () =>
  useInvalidating(async ({ source, existing }: { source: DocTemplateRow; existing: DocTemplateRow[] }) => {
    const have = new Set(existing.map((t) => t.name));
    let name = `${source.name} (สำเนา)`;
    for (let n = 2; have.has(name); n++) name = `${source.name} (สำเนา ${n})`;
    return insertTemplate(source.learning_area_id, name, existing.reduce((m, t) => Math.max(m, t.sort_order), -1) + 1, source.slots);
  });

export const useRenameTemplate = () =>
  useInvalidating(async ({ id, name }: { id: string; name: string }) => {
    const { error } = await supabase.from("doc_templates").update({ name }).eq("id", id);
    if (error) throw error;
  });

export const useDeleteTemplate = () =>
  useInvalidating(async (id: string) => {
    const { error } = await supabase.from("doc_templates").delete().eq("id", id);
    if (error) throw error;
  });

/** Saves the editor's slot list in place: saved slots keep their id (later documents key their content on it). */
export const useSaveSlots = () =>
  useInvalidating(async ({ templateId, saved, next }: { templateId: string; saved: DocTemplateSlot[]; next: EditSlot[] }) => {
    const keep = new Set(next.flatMap((s) => (s.id ? [s.id] : [])));
    for (const s of saved) if (!keep.has(s.id)) {
      const { error } = await supabase.from("doc_template_slots").delete().eq("id", s.id);
      if (error) throw error;
    }
    for (const s of next) {
      const { id, ...box } = s;
      const { error } = id ? await supabase.from("doc_template_slots").update(box).eq("id", id) : await supabase.from("doc_template_slots").insert({ template_id: templateId, ...box });
      if (error) throw error;
    }
  });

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

/** How many pages hold content in any of these slots (they stay in the database, hidden, when the slot is deleted). */
export async function countSlotContent(slotIds: string[]): Promise<number> {
  if (!slotIds.length) return 0;
  const { count, error } = await supabase.from("teaching_doc_blocks").select("page_id", { count: "exact", head: true }).in("slot_id", slotIds);
  if (error) throw error;
  return count ?? 0;
}
