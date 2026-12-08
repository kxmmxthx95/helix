import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/lib/supabase";
import type { PracticeAttempt, PracticeScoreConfigRow, PracticeScoreMine, PracticeScoreOverviewRow, PracticeScorePreset, PracticeScoreStudent, PracticeSet } from "@/lib/database.types";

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

/** Who tried one scored set (gradebook sheet); students with no try are absent. */
export function usePracticeScoreStudents(configId: string | null) {
  return useQuery({
    queryKey: [...KEY, "students", configId],
    enabled: !!configId,
    queryFn: async (): Promise<PracticeScoreStudent[]> => {
      const { data, error } = await supabase.rpc("practice_score_students", { p_config_id: configId! });
      if (error) throw error;
      return data;
    },
  });
}

/** The caller's own scored sets (open or closed ≤ 7 days) with room submit counts, for the teacher home. */
export function usePracticeScoreOverview(academicYear: number, term: number | null) {
  return useQuery({
    queryKey: [...KEY, "overview", academicYear, term],
    queryFn: async (): Promise<PracticeScoreOverviewRow[]> => {
      const { data, error } = await supabase.rpc("practice_score_overview", { p_academic_year: academicYear, p_term: term });
      if (error) throw error;
      return data;
    },
  });
}

/** The caller's own saved presets for the "ตั้งเก็บคะแนน" form. */
export function usePracticeScorePresets() {
  return useQuery({
    queryKey: [...KEY, "presets"],
    queryFn: async (): Promise<PracticeScorePreset[]> => {
      const { data, error } = await supabase.rpc("practice_score_preset_list", {});
      if (error) throw error;
      return data;
    },
  });
}

export type PracticeScorePresetDraft = Omit<PracticeScorePreset, "id">;

export function useSavePracticeScorePreset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (d: PracticeScorePresetDraft): Promise<string> => {
      const { data, error } = await supabase.rpc("practice_score_preset_save", {
        p_name: d.name, p_question_count: d.question_count, p_max_score: d.max_score, p_attempts_per_day: d.attempts_per_day, p_pass_pct: d.pass_pct, p_duration_minutes: d.duration_minutes, p_opens_at: d.opens_at, p_closes_at: d.closes_at,
      });
      if (error) throw error;
      return data;
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: [...KEY, "presets"] }),
  });
}

export function useDeletePracticeScorePreset() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.rpc("practice_score_preset_delete", { p_id: id });
      if (error) throw error;
    },
    onSuccess: () => void qc.invalidateQueries({ queryKey: [...KEY, "presets"] }),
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
  durationMinutes: number | null;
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
        p_duration_minutes: d.durationMinutes,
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

/** Lesson ids hidden from the students of a room (gradebook tab switches). */
export function useHiddenLessons(assignmentId: string | null) {
  return useQuery({
    queryKey: [...KEY, "hidden", assignmentId],
    enabled: !!assignmentId,
    queryFn: async (): Promise<Set<string>> => {
      const { data, error } = await supabase.rpc("practice_lesson_hidden_list", { p_assignment_id: assignmentId! });
      if (error) throw error;
      return new Set(data.map((r) => r.lesson_id));
    },
  });
}

export function useSetLessonHidden(assignmentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ lessonId, hidden }: { lessonId: string; hidden: boolean }) => {
      const { error } = await supabase.rpc("practice_lesson_set_hidden", { p_assignment_id: assignmentId, p_lesson_id: lessonId, p_hidden: hidden });
      if (error) throw error;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: [...KEY, "hidden"] }),
  });
}

/** Lesson ids the teachers hid from the signed-in student's room. */
export function useMyHiddenLessons() {
  return useQuery({
    queryKey: [...KEY, "hidden", "mine"],
    queryFn: async (): Promise<Set<string>> => {
      const { data, error } = await supabase.rpc("practice_lesson_hidden_mine");
      if (error) throw error;
      return new Set(data.map((r) => r.lesson_id));
    },
  });
}

/** Sets (or, with null, clears) the practice budget of an assignment; the server refuses a budget that would pass the collect share. */
export function useSetPracticeBudget(assignmentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (budget: number | null) => {
      const { error } = await supabase.rpc("practice_budget_set", { p_assignment_id: assignmentId, p_budget: budget });
      if (error) throw error;
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["teaching_assignments"] });
      refreshGradebook(qc);
    },
  });
}

/** Topic ids hidden from the students of a room (gradebook tab switches). */
export function useHiddenTopics(assignmentId: string | null) {
  return useQuery({
    queryKey: [...KEY, "hidden_topics", assignmentId],
    enabled: !!assignmentId,
    queryFn: async (): Promise<Set<string>> => {
      const { data, error } = await supabase.rpc("practice_topic_hidden_list", { p_assignment_id: assignmentId! });
      if (error) throw error;
      return new Set(data.map((r) => r.topic_id));
    },
  });
}

export function useSetTopicHidden(assignmentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ topicId, hidden }: { topicId: string; hidden: boolean }) => {
      const { error } = await supabase.rpc("practice_topic_set_hidden", { p_assignment_id: assignmentId, p_topic_id: topicId, p_hidden: hidden });
      if (error) throw error;
    },
    onSettled: () => qc.invalidateQueries({ queryKey: [...KEY, "hidden_topics"] }),
  });
}

/** Topic ids the teachers hid from the signed-in student's room. */
export function useMyHiddenTopics() {
  return useQuery({
    queryKey: [...KEY, "hidden_topics", "mine"],
    queryFn: async (): Promise<Set<string>> => {
      const { data, error } = await supabase.rpc("practice_topic_hidden_mine");
      if (error) throw error;
      return new Set(data.map((r) => r.topic_id));
    },
  });
}

export type PlanPracticeTopic = { id: string; name: string; set: PracticeSet | null; pool: number };
export type PlanPracticeLesson = { id: string; name: string; gradeLevelId: string; topics: PlanPracticeTopic[] };

/** The teaching content of a subject — lessons tagged with it (ผังการเรียน), their topics in order, and each topic's practice set with its pool size. */
export function useSubjectPlanPractice(subjectId: string | null) {
  return useQuery({
    queryKey: [...KEY, "plan", subjectId],
    enabled: !!subjectId,
    queryFn: async (): Promise<PlanPracticeLesson[]> => {
      const { data: tags, error } = await supabase
        .from("plan_lesson_subjects")
        .select("plan_lessons(id, name, sort_order, grade_level_id, plan_topics(id, name, sort_order))")
        .eq("subject_id", subjectId!);
      if (error) throw error;
      type Lesson = { id: string; name: string; sort_order: number; grade_level_id: string; plan_topics: { id: string; name: string; sort_order: number }[] };
      const lessons = (tags as unknown as { plan_lessons: Lesson | null }[]).flatMap((t) => (t.plan_lessons ? [t.plan_lessons] : []));
      const topicIds = lessons.flatMap((l) => l.plan_topics.map((t) => t.id));
      const sets = new Map<string, { set: PracticeSet; pool: number }>();
      if (topicIds.length > 0) {
        const { data, error: setsError } = await supabase
          .from("practice_sets")
          .select("*, practice_set_questions(count)")
          .in("topic_id", topicIds)
          .eq("is_teacher_curated", true);
        if (setsError) throw setsError;
        for (const r of data as unknown as (PracticeSet & { practice_set_questions: { count: number }[] })[]) {
          const { practice_set_questions, ...set } = r;
          sets.set(r.topic_id!, { set, pool: practice_set_questions[0]?.count ?? 0 });
        }
      }
      return lessons
        .sort((a, b) => a.sort_order - b.sort_order)
        .map((l) => ({
          id: l.id,
          name: l.name,
          gradeLevelId: l.grade_level_id,
          topics: [...l.plan_topics]
            .sort((a, b) => a.sort_order - b.sort_order)
            .map((t) => ({ id: t.id, name: t.name, set: sets.get(t.id)?.set ?? null, pool: sets.get(t.id)?.pool ?? 0 })),
        }));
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
