import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ExamQuestion,
  ExamQuestionChoice,
  ExamQuestionDifficulty,
  PracticeAttempt,
  PracticeAttemptAnswer,
  PracticeSet,
} from "@/lib/database.types";
import { supabase } from "@/lib/supabase";

// แบบฝึกหัด — ungraded, retry-anytime practice against the exam_questions
// bank. Separate from สอบออนไลน์ (useExams.ts). See migration 0053.

// ------------------------------------------------------ topics (from ผังการเรียน)
// หัวข้อจากผังการเรียน (0088): only ฝ่ายวิชาการ edits it, on the ผังการเรียน page. See migrations 0173/0174.

/** The one teacher-curated set of a ผังการเรียน topic (0174), or null before the first add. */
export function useTopicPracticeSet(topicId: string | null) {
  return useQuery({
    queryKey: ["practice_sets", "by_topic", topicId],
    enabled: !!topicId,
    queryFn: async (): Promise<PracticeSet | null> => {
      const { data, error } = await supabase
        .from("practice_sets")
        .select("*")
        .eq("topic_id", topicId!)
        .eq("is_teacher_curated", true)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
  });
}

/** Teacher-curated set id + question count per ผังการเรียน topic (0174) — one query for a whole lesson card. Topics with no set are absent from the map. */
export function useTopicPracticeCounts(topicIds: string[]) {
  return useQuery({
    queryKey: ["practice_sets", "counts_by_topic", topicIds],
    enabled: topicIds.length > 0,
    queryFn: async (): Promise<Map<string, { setId: string; count: number }>> => {
      const { data, error } = await supabase
        .from("practice_sets")
        .select("id, topic_id, practice_set_questions(count)")
        .in("topic_id", topicIds)
        .eq("is_teacher_curated", true);
      if (error) throw error;
      type Row = { id: string; topic_id: string; practice_set_questions: { count: number }[] };
      return new Map((data as unknown as Row[]).map((r) => [r.topic_id, { setId: r.id, count: r.practice_set_questions[0]?.count ?? 0 }]));
    },
  });
}

/** Topics by id — resolves a practice_set's displayed name (its topic's name) and its ผังการเรียน subject (for grouping topic-only sets) without a per-set query. */
export type PracticeTopicInfo = { id: string; name: string; planSubjectId: string; planSubjectName: string; taggedSubjectIds: string[]; order: [number, number]; lessonId: string; lessonName: string };

export function usePracticeTopicsByIds(topicIds: string[]) {
  return useQuery({
    queryKey: ["plan", "topics_by_ids", topicIds],
    enabled: topicIds.length > 0,
    queryFn: async (): Promise<PracticeTopicInfo[]> => {
      const { data, error } = await supabase
        .from("plan_topics")
        .select("id,name,sort_order,plan_lessons(id,name,sort_order,subject_id,plan_subjects(name),plan_lesson_subjects(subject_id))")
        .in("id", topicIds);
      if (error) throw error;
      type Row = { id: string; name: string; sort_order: number; plan_lessons: { id: string; name: string; sort_order: number; subject_id: string; plan_subjects: { name: string } | null; plan_lesson_subjects: { subject_id: string }[] } | null };
      return (data as unknown as Row[]).map((t) => ({
        id: t.id,
        name: t.name,
        lessonId: t.plan_lessons?.id ?? "",
        lessonName: t.plan_lessons?.name ?? "",
        planSubjectId: t.plan_lessons?.subject_id ?? "",
        planSubjectName: t.plan_lessons?.plan_subjects?.name ?? "—",
        order: [t.plan_lessons?.sort_order ?? 0, t.sort_order],
        taggedSubjectIds: t.plan_lessons?.plan_lesson_subjects.map((x) => x.subject_id) ?? [],
      }));
    },
  });
}

/** Name + avatar lookup for practice_sets.created_by and the Classrooms homeroom teacher column — the practice bank is shared across every teacher of a subject (see useMyPracticeSets), so the set list needs to show who authored each one. */
export function useProfilesByIds(ids: string[]) {
  return useQuery({
    queryKey: ["profiles", "by_ids", ids],
    enabled: ids.length > 0,
    queryFn: async (): Promise<
      { id: string; first_name: string; last_name: string; avatar_path: string | null; updated_at: string }[]
    > => {
      const { data, error } = await supabase
        .from("profile_directory")
        .select("id, first_name, last_name, avatar_path, updated_at")
        .in("id", ids);
      if (error) throw error;
      return data;
    },
  });
}

/** Subjects the student is currently taught (via their current classroom's teaching_assignments) — same source the RLS policy reads, used to scope the available-sets list. */
export function useMySubjects(classroomId: string | null, academicYear: number | null) {
  return useQuery({
    queryKey: ["teaching_assignments", "subjects_for_classroom", classroomId, academicYear],
    enabled: !!classroomId && !!academicYear,
    queryFn: async (): Promise<string[]> => {
      const { data, error } = await supabase
        .from("teaching_assignments")
        .select("subject_id")
        .eq("classroom_id", classroomId!)
        .eq("academic_year", academicYear!);
      if (error) throw error;
      return [...new Set(data.map((r) => r.subject_id))];
    },
  });
}

/** subject_id -> รวมแผน group (plan_group_id) among the room's subjects; subjects without a link are absent. Linked subjects show as one แบบฝึกหัด card. */
export function useMySubjectLinks(classroomId: string | null, academicYear: number | null) {
  return useQuery({
    queryKey: ["teaching_assignments", "subject_links_for_classroom", classroomId, academicYear],
    enabled: !!classroomId && !!academicYear,
    queryFn: async (): Promise<Map<string, string>> => {
      const { data, error } = await supabase
        .from("teaching_assignments")
        .select("subject_id, plan_group_id")
        .eq("classroom_id", classroomId!)
        .eq("academic_year", academicYear!)
        .not("plan_group_id", "is", null);
      if (error) throw error;
      return new Map(data.map((r) => [r.subject_id, r.plan_group_id!]));
    },
  });
}

/** Full exam_questions rows (with choices and correct_answer/is_correct) for a set of ids — practice reveals the answer key immediately per question (grill decision), unlike the exam-taking flow's answer-safe views, so it reads the bank directly. RLS still gates this to can_read_practice_subject. */
export function useExamQuestionsByIds(ids: string[]) {
  return useQuery({
    queryKey: ["exam_questions", "by_ids", ids],
    enabled: ids.length > 0,
    queryFn: async (): Promise<(ExamQuestion & { choices: ExamQuestionChoice[] })[]> => {
      const { data, error } = await supabase.from("exam_questions").select("*, choices:exam_question_choices(*)").in("id", ids);
      if (error) throw error;
      type Row = ExamQuestion & { choices: ExamQuestionChoice[] };
      return (data as unknown as Row[]).map((row) => ({ ...row, choices: row.choices.sort((a, b) => a.position - b.position) }));
    },
  });
}

// -------------------------------------------------------------- teacher side

export function useMyPracticeSets(subjectIds: string[]) {
  return useQuery({
    queryKey: ["practice_sets", "by_subjects", subjectIds],
    enabled: subjectIds.length > 0,
    queryFn: async (): Promise<PracticeSet[]> => {
      const { data, error } = await supabase
        .from("practice_sets")
        .select("*")
        .in("subject_id", subjectIds)
        .eq("is_teacher_curated", true)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

export type PracticeSetQuestionRow = {
  question_id: string;
  position: number;
  points: number;
  prompt: string;
  difficulty: ExamQuestionDifficulty;
};

export function usePracticeSetQuestions(setId: string | null) {
  return useQuery({
    queryKey: ["practice_set_questions", setId],
    enabled: !!setId,
    queryFn: async (): Promise<PracticeSetQuestionRow[]> => {
      const { data, error } = await supabase
        .from("practice_set_questions")
        .select("question_id, position, question:exam_questions(prompt, points, difficulty)")
        .eq("set_id", setId!)
        .order("position", { ascending: true });
      if (error) throw error;
      type Row = {
        question_id: string;
        position: number;
        question: { prompt: string; points: number; difficulty: ExamQuestionDifficulty } | null;
      };
      return (data as unknown as Row[]).map((r) => ({
        question_id: r.question_id,
        position: r.position,
        prompt: r.question?.prompt ?? "—",
        points: r.question?.points ?? 0,
        difficulty: r.question?.difficulty ?? "medium",
      }));
    },
  });
}

/** Submitted-attempt count for one set — the sets table's "ทำแล้ว" column. Lighter than usePracticeSetProgress, which also joins per-question answers for the teacher progress drill-down. */
export function usePracticeAttemptCount(setId: string | null) {
  return useQuery({
    queryKey: ["practice_attempts", "count", setId],
    enabled: !!setId,
    queryFn: async (): Promise<number> => {
      const { count, error } = await supabase
        .from("practice_attempts")
        .select("*", { count: "exact", head: true })
        .eq("set_id", setId!)
        .eq("status", "submitted");
      if (error) throw error;
      return count ?? 0;
    },
  });
}

/** Creates an empty teacher-curated set against a topic (วิชา -> ชั้น -> บทเรียน -> หัวข้อ จากผังการเรียน — an optional title distinguishes multiple sets under the same topic; falls back to the topic's name when blank) — questions get added afterward in the set's own detail view, same two-step flow as exam_sessions (useCreateExamSession creates the shell, useSetSessionQuestions fills it in). */
export function useCreatePracticeSet() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (draft: { subject_id: string | null; created_by: string; topic_id: string; title?: string | null }) => {
      const { data: inserted, error } = await supabase
        .from("practice_sets")
        .insert({ ...draft, is_teacher_curated: true })
        .select()
        .single();
      if (error) throw error;
      return inserted as PracticeSet;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["practice_sets"] }),
  });
}

/** Replaces a set's full question list (delete then re-insert) — used to add/edit questions after the set already exists. */
export function useSetPracticeSetQuestions() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ setId, questionIds }: { setId: string; questionIds: string[] }) => {
      const { error: delError } = await supabase.from("practice_set_questions").delete().eq("set_id", setId);
      if (delError) throw delError;
      if (questionIds.length > 0) {
        const { error: insError } = await supabase.from("practice_set_questions").insert(
          questionIds.map((question_id, i) => ({ set_id: setId, question_id, position: i })),
        );
        if (insError) throw insError;
      }
    },
    onSettled: (_data, _err, vars) => {
      void qc.invalidateQueries({ queryKey: ["practice_set_questions", vars.setId] });
      void qc.invalidateQueries({ queryKey: ["practice_sets", "counts_by_topic"] }); // the lesson card's "N ข้อ"
    },
  });
}

/** ฝึก draws this many random questions per try when the teacher has not set a value (practice_draw_count NULL). */
export const DEFAULT_DRAW = 10;
/** Stored when the teacher picks "ทั้งหมด" — any value >= the set's question count means every question, and the column has CHECK > 0 so NULL can't mean it any more. */
export const DRAW_ALL = 999;

/** ฝึก draw size of one or many sets (the page-wide button passes every set of the subject). Takes effect on the next try; an open one keeps its order. */
export function useSetPracticeDrawCount() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ setIds, count }: { setIds: string[]; count: number }) => {
      if (setIds.length === 0) return;
      const { error } = await supabase.from("practice_sets").update({ practice_draw_count: count }).in("id", setIds);
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["practice_sets"] }),
  });
}

export function useDeletePracticeSet() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("practice_sets").delete().eq("id", id);
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["practice_sets"] }),
  });
}

/** Every attempt on a set, joined down to per-question correctness — the teacher progress view drills to "which question do students miss most". */
export function usePracticeSetProgress(setId: string | null) {
  return useQuery({
    queryKey: ["practice_attempts", "progress", setId],
    enabled: !!setId,
    queryFn: async (): Promise<{
      attempts: PracticeAttempt[];
      perQuestion: Map<string, { correct: number; incorrect: number }>;
    }> => {
      const { data: attempts, error: aError } = await supabase
        .from("practice_attempts")
        .select("*")
        .eq("set_id", setId!)
        .eq("status", "submitted");
      if (aError) throw aError;

      const attemptIds = attempts.map((a) => a.id);
      const perQuestion = new Map<string, { correct: number; incorrect: number }>();
      if (attemptIds.length > 0) {
        const { data: answers, error: ansError } = await supabase
          .from("practice_attempt_answers")
          .select("question_id, is_correct")
          .in("attempt_id", attemptIds);
        if (ansError) throw ansError;
        for (const a of answers) {
          const bucket = perQuestion.get(a.question_id) ?? { correct: 0, incorrect: 0 };
          if (a.is_correct) bucket.correct++;
          else if (a.is_correct === false) bucket.incorrect++;
          perQuestion.set(a.question_id, bucket);
        }
      }
      return { attempts, perQuestion };
    },
  });
}

// --------------------------------------------------------------- student side

/** Teacher-curated sets open to the student's currently-enrolled subjects (any classroom studying it — no per-set targets, see migration 0053). */
export function useAvailablePracticeSets(subjectIds: string[]) {
  return useQuery({
    queryKey: ["practice_sets", "available", subjectIds],
    enabled: subjectIds.length > 0,
    queryFn: async (): Promise<PracticeSet[]> => {
      // subject_id null = topic-only set (0174); RLS narrows those to the student's grade.
      const { data, error } = await supabase
        .from("practice_sets")
        .select("*")
        .or(`subject_id.in.(${subjectIds.join(",")}),subject_id.is.null`)
        .eq("is_teacher_curated", true)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

/** The student's own attempts on one set, most recent first — for a "history" list and to compute retry count. */
export function useMyPracticeAttempts(setId: string | null, studentId: string | null) {
  return useQuery({
    queryKey: ["practice_attempts", "mine", setId, studentId],
    enabled: !!setId && !!studentId,
    queryFn: async (): Promise<PracticeAttempt[]> => {
      const { data, error } = await supabase
        .from("practice_attempts")
        .select("*")
        .eq("set_id", setId!)
        .eq("student_id", studentId!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

/** Which of these sets the student has finished at least once (any mode) — drives the "ฝึกแล้ว" state on the topic map. */
export function useMyTriedSetIds(setIds: string[], studentId: string | null) {
  return useQuery({
    queryKey: ["practice_attempts", "tried", studentId, setIds],
    enabled: !!studentId && setIds.length > 0,
    queryFn: async (): Promise<Set<string>> => {
      const { data, error } = await supabase
        .from("practice_attempts")
        .select("set_id")
        .eq("student_id", studentId!)
        .eq("status", "submitted")
        .in("set_id", setIds);
      if (error) throw error;
      return new Set(data.map((r) => r.set_id));
    },
  });
}

/** Starts a fresh ฝึก attempt with a new random draw. Leaving the page abandons the old try (left in_progress, never resumed) — ฝึก always restarts; only เก็บคะแนน resumes, through practice_score_start. */
export function useStartPracticeAttempt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      setId,
      studentId,
      questionIds,
      drawCount,
    }: {
      setId: string;
      studentId: string;
      questionIds: string[];
      /** Draw this many of the set's questions at random (the room's score config); omit for all. */
      drawCount?: number;
    }): Promise<PracticeAttempt> => {
      const order = [...questionIds].sort(() => Math.random() - 0.5).slice(0, drawCount ?? questionIds.length);
      const { data: inserted, error } = await supabase
        .from("practice_attempts")
        .insert({ set_id: setId, student_id: studentId, question_order: order })
        .select()
        .single();
      if (error) throw error;
      return inserted;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["practice_attempts"] }),
  });
}

export function usePracticeAttemptAnswers(attemptId: string | null) {
  return useQuery({
    queryKey: ["practice_attempt_answers", attemptId],
    enabled: !!attemptId,
    queryFn: async (): Promise<Map<string, PracticeAttemptAnswer>> => {
      const { data, error } = await supabase.from("practice_attempt_answers").select("*").eq("attempt_id", attemptId!);
      if (error) throw error;
      return new Map(data.map((a) => [a.question_id, a]));
    },
  });
}

/** Saves + grades one answer server-side (save_practice_answer RPC) and returns it with is_correct/points_awarded filled in — instant per-question feedback, no separate submit-to-see-answer step. */
export function useSavePracticeAnswer() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (answer: {
      attempt_id: string;
      question_id: string;
      choice_id: string | null;
      short_answer: string | null;
    }): Promise<PracticeAttemptAnswer> => {
      const { data, error } = await supabase.rpc("save_practice_answer", {
        p_attempt_id: answer.attempt_id,
        p_question_id: answer.question_id,
        p_choice_id: answer.choice_id,
        p_short_answer: answer.short_answer,
      });
      if (error) throw error;
      return data as unknown as PracticeAttemptAnswer;
    },
    onSuccess: (row) => {
      qc.setQueryData(["practice_attempt_answers", row.attempt_id], (prev: Map<string, PracticeAttemptAnswer> | undefined) => {
        const next = new Map(prev ?? []);
        next.set(row.question_id, row);
        return next;
      });
    },
    onSettled: (_data, _err, vars) => void qc.invalidateQueries({ queryKey: ["practice_attempt_answers", vars.attempt_id] }),
  });
}

export function useSubmitPracticeAttempt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (attemptId: string) => {
      const { error } = await supabase.rpc("submit_practice_attempt", { p_attempt_id: attemptId });
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["practice_attempts"] }),
  });
}

/** Contact-level profile fields only (no national id / birth date / address / LINE) — for the homeroom teacher drawer. */
export type TeacherContact = {
  id: string;
  prefix: string | null;
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  teacher_code: string | null;
  department_id: string | null;
  learning_area_id: string | null;
  avatar_path: string | null;
  updated_at: string;
};

export function useTeacherContact(id: string | null) {
  return useQuery({
    queryKey: ["profiles", "teacher_contact", id],
    enabled: !!id,
    queryFn: async (): Promise<TeacherContact> => {
      const { data, error } = await supabase
        .from("profile_directory")
        .select("id, prefix, first_name, last_name, email, phone, teacher_code, department_id, learning_area_id, avatar_path, updated_at")
        .eq("id", id!)
        .single();
      if (error) throw error;
      return data;
    },
  });
}
