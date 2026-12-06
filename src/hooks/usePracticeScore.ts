import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import type { PracticeAttempt, PracticeScoreConfigRow, PracticeScoreMine, PracticeSet } from "@/lib/database.types";

/** Practice score mode (โหมดเก็บคะแนน) — see worker/src/rpc/practice-score.ts. */

const KEY = ["practice_score"] as const;
// a saved config also moves a gradebook column
const refreshGradebook = (qc: ReturnType<typeof useQueryClient>) => {
  void qc.invalidateQueries({ queryKey: KEY });
  void qc.invalidateQueries({ queryKey: ["score_items"] });
  void qc.invalidateQueries({ queryKey: ["student_item_scores"] });
};

/** A room's scored practice sets (gradebook tab "แบบฝึกหัด"). */
export function useAssignmentPracticeConfigs(assignmentId: string | null) {
  return useQuery({
    queryKey: [...KEY, "list", assignmentId],
    enabled: !!assignmentId,
    queryFn: async (): Promise<PracticeScoreConfigRow[]> => {
      const { data, error } = await supabase.rpc("practice_score_list", { p_assignment_id: assignmentId! });
      if (error) throw error;
      return data;
    },
  });
}

export type PracticeScoreDraft = {
  id?: string | null;
  assignmentId: string;
  setId: string;
  questionCount: number;
  opensAt: string | null;
  closesAt: string | null;
  attemptsPerDay: number;
  passPct: number;
  maxScore: number;
};

export function useSavePracticeScoreConfig() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (d: PracticeScoreDraft) => {
      const { data, error } = await supabase.rpc("practice_score_save", {
        p_id: d.id ?? null,
        p_assignment_id: d.assignmentId,
        p_set_id: d.setId,
        p_question_count: d.questionCount,
        p_opens_at: d.opensAt,
        p_closes_at: d.closesAt,
        p_attempts_per_day: d.attemptsPerDay,
        p_pass_pct: d.passPct,
        p_max_score: d.maxScore,
      });
      if (error) throw error;
      return data;
    },
    onSettled: () => refreshGradebook(qc),
  });
}

export function useCopyPracticeScoreConfig() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, assignmentIds }: { id: string; assignmentIds: string[] }) => {
      const { data, error } = await supabase.rpc("practice_score_copy", { p_id: id, p_assignment_ids: assignmentIds });
      if (error) throw error;
      return data;
    },
    onSettled: () => refreshGradebook(qc),
  });
}

export function useDeletePracticeScoreConfig() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.rpc("practice_score_delete", { p_id: id });
      if (error) throw error;
    },
    onSettled: () => refreshGradebook(qc),
  });
}

/** Practice sets a teacher can score for a subject: sets of topics in lessons tagged with it, plus sets filed directly under it. Lesson order, then topic order. */
export function useSubjectPracticeSets(subjectId: string | null) {
  return useQuery({
    queryKey: [...KEY, "sets", subjectId],
    enabled: !!subjectId,
    queryFn: async (): Promise<{ set: PracticeSet; name: string }[]> => {
      const { data: tags, error } = await supabase
        .from("plan_lesson_subjects")
        .select("plan_lessons(sort_order, plan_topics(id, name, sort_order))")
        .eq("subject_id", subjectId!);
      if (error) throw error;
      type Row = { plan_lessons: { sort_order: number; plan_topics: { id: string; name: string; sort_order: number }[] } | null };
      const topics = (tags as unknown as Row[]).flatMap((t) => (t.plan_lessons?.plan_topics ?? []).map((p) => ({ ...p, lesson: t.plan_lessons!.sort_order })));
      const byTopic = new Map(topics.map((t) => [t.id, t]));
      const { data: sets, error: setsError } = await supabase
        .from("practice_sets")
        .select("*")
        .eq("is_teacher_curated", true)
        .or(`subject_id.eq.${subjectId},topic_id.in.(${topics.map((t) => t.id).join(",") || "none"})`);
      if (setsError) throw setsError;
      const rank = (s: PracticeSet) => {
        const t = s.topic_id ? byTopic.get(s.topic_id) : undefined;
        return t ? [t.lesson, t.sort_order] : [Infinity, 0];
      };
      return sets
        .map((set) => ({ set, name: (set.topic_id && byTopic.get(set.topic_id)?.name) || set.title || "ไม่มีชื่อ" }))
        .sort((a, b) => rank(a.set)[0]! - rank(b.set)[0]! || rank(a.set)[1]! - rank(b.set)[1]!);
    },
  });
}

// ---------------------------------------------------------------- student

/** The caller's scored practice sets (empty for parents). Keyed by set for the subject list. */
export function useMyPracticeScoreConfigs() {
  return useQuery({
    queryKey: [...KEY, "mine"],
    queryFn: async (): Promise<PracticeScoreMine[]> => {
      const { data, error } = await supabase.rpc("practice_score_mine", {});
      if (error) throw error;
      return data;
    },
  });
}

/** Starts a scored attempt, or resumes the open one. The server checks the window, the daily limit and draws the questions. */
export function useStartScoredAttempt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (configId: string): Promise<PracticeAttempt> => {
      const { data, error } = await supabase.rpc("practice_score_start", { p_config_id: configId });
      if (error) throw error;
      return data;
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: KEY });
      void qc.invalidateQueries({ queryKey: ["practice_attempts"] });
    },
  });
}

/** Open / closed, from the window alone. */
export function scoreWindow(c: { opens_at: string | null; closes_at: string | null }, now = Date.now()): "upcoming" | "open" | "closed" {
  if (c.opens_at && Date.parse(c.opens_at) > now) return "upcoming";
  if (c.closes_at && Date.parse(c.closes_at) <= now) return "closed";
  return "open";
}
