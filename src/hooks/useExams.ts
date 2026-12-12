import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { countLeaves } from "@/lib/examLeaves";
import type {
  ExamAttempt,
  ExamAttemptAnswer,
  ExamAttemptEventType,
  ExamQuestionChoiceForAttempt,
  ExamQuestionForAttempt,
  ExamReviewKeyRow,
  PracticeCheckResult,
  ExamClaimStatus,
  ExamCodeState,
  ExamSecurityEvent,
  ExamSession,
  ExamSessionSet,
  ExamTopicSet,
} from "@/lib/database.types";
import { supabase } from "@/lib/supabase";
import { avatarUrl, studentAvatarUrl } from "@/hooks/useAvatar";

// สอบออนไลน์ — sessions (an "opening" of hand-picked bank questions against
// the teacher's own classroom(s)) + student attempts. See migration 0047.

/** Latest enrollment row for one student — same "most recent wins" rule as useAssignments.ts's currentClassroomFor, exported here since the exam list needs it too. */
export function useMyCurrentClassroom(studentId: string | null) {
  return useQuery({
    queryKey: ["student_classroom_enrollments", "current", studentId],
    enabled: !!studentId,
    queryFn: async (): Promise<{ classroomId: string; academicYear: number } | null> => {
      const { data, error } = await supabase
        .from("student_classroom_enrollments")
        .select("classroom_id, academic_year, created_at")
        .eq("student_id", studentId!)
        .order("created_at", { ascending: false })
        .limit(1);
      if (error) throw error;
      const row = data[0] as { classroom_id: string; academic_year: number } | undefined;
      return row ? { classroomId: row.classroom_id, academicYear: row.academic_year } : null;
    },
  });
}

// ------------------------------------------------------------------- sessions

export function useMyExamSessions(teacherId: string | null) {
  return useQuery({
    queryKey: ["exam_sessions", "by_teacher", teacherId],
    enabled: !!teacherId,
    queryFn: async (): Promise<ExamSession[]> => {
      const { data, error } = await supabase
        .from("exam_sessions")
        .select("*")
        .eq("teacher_id", teacherId!)
        .order("opens_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

/** Every session RLS lets the caller see: a head's department (can_write_exam_session), everything for org-wide roles. */
export function useAllExamSessions(enabled: boolean) {
  return useQuery({
    queryKey: ["exam_sessions", "all"],
    enabled,
    queryFn: async (): Promise<ExamSession[]> => {
      const { data, error } = await supabase.from("exam_sessions").select("*").order("opens_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

/** Topic sets by id (any owner RLS allows) — resolves each room's classroom for sessions the caller doesn't own. */
export function useTopicSetsByIds(ids: string[]) {
  const key = [...ids].sort();
  return useQuery({
    queryKey: ["exam_topic_sets", "by_ids", key],
    enabled: key.length > 0,
    queryFn: async (): Promise<ExamTopicSet[]> => {
      const { data, error } = await supabase.from("exam_topic_sets").select("*").in("id", key);
      if (error) throw error;
      return data;
    },
  });
}

/** session id → the sets (subjects) each room covers. */
export function useSessionSets(sessionIds: string[]) {
  const key = [...sessionIds].sort();
  return useQuery({
    queryKey: ["exam_sessions", "sets", key],
    enabled: key.length > 0,
    queryFn: async (): Promise<Map<string, ExamSessionSet[]>> => {
      const { data, error } = await supabase.from("exam_session_sets").select("*").in("session_id", key);
      if (error) throw error;
      const map = new Map<string, ExamSessionSet[]>();
      for (const r of data) map.set(r.session_id, [...(map.get(r.session_id) ?? []), r]);
      return map;
    },
  });
}

export function useExamSession(id: string | null) {
  return useQuery({
    queryKey: ["exam_sessions", id],
    enabled: !!id,
    queryFn: async (): Promise<ExamSession> => {
      const { data, error } = await supabase.from("exam_sessions").select("*").eq("id", id!).single();
      if (error) throw error;
      return data;
    },
  });
}

export type ExamSessionQuestionRow = { question_id: string; position: number; points: number; prompt: string };

/** Question count per session, for list badges. Invalidated with the per-session query (same key prefix). */
/** Rows per session over every page: PostgREST returns at most 1000 rows per request, and a silent cut-off made later rooms count as empty. */
export async function countBySession(page: (from: number, to: number) => PromiseLike<{ data: { session_id: string }[] | null; error: Error | null }>) {
  const PAGE = 1000;
  const map = new Map<string, number>();
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw error;
    for (const r of data ?? []) map.set(r.session_id, (map.get(r.session_id) ?? 0) + 1);
    if ((data?.length ?? 0) < PAGE) return map;
  }
}

export function useSessionQuestionCounts(sessionIds: string[]) {
  const key = [...new Set(sessionIds)].sort();
  return useQuery({
    queryKey: ["exam_session_questions", "counts", key],
    enabled: key.length > 0,
    queryFn: () => countBySession((from, to) => supabase.from("exam_session_questions").select("session_id").in("session_id", key).order("session_id").order("question_id").range(from, to)),
  });
}

export function useExamSessionQuestions(sessionId: string | null) {
  return useQuery({
    queryKey: ["exam_session_questions", sessionId],
    enabled: !!sessionId,
    queryFn: async (): Promise<ExamSessionQuestionRow[]> => {
      const { data, error } = await supabase
        .from("exam_session_questions")
        .select("question_id, position, points, question:exam_questions(prompt)")
        .eq("session_id", sessionId!)
        .order("position", { ascending: true });
      if (error) throw error;
      type Row = { question_id: string; position: number; points: number; question: { prompt: string } | null };
      return (data as unknown as Row[]).map((r) => ({
        question_id: r.question_id,
        position: r.position,
        points: r.points,
        prompt: r.question?.prompt ?? "—",
      }));
    },
  });
}

export function useExamSessionTargets(sessionId: string | null) {
  return useQuery({
    queryKey: ["exam_session_targets", sessionId],
    enabled: !!sessionId,
    queryFn: async (): Promise<string[]> => {
      const { data, error } = await supabase
        .from("exam_session_targets")
        .select("teaching_assignment_id")
        .eq("session_id", sessionId!);
      if (error) throw error;
      return data.map((r) => r.teaching_assignment_id);
    },
  });
}

/** Creates a session plus its targets + question set in one call. */
export function useCreateExamSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (draft: {
      subject_id: string;
      teacher_id: string;
      title: string;
      exam_type: string;
      round: number | null;
      duration_minutes: number | null;
      max_attempts: number;
      shuffle_questions: boolean;
      shuffle_choices: boolean;
      sync_to_gradebook: boolean;
      topic_set_id: string;
      /** Sets (and their subjects) the room covers, primary included; defaults to the primary set alone. */
      sets?: { topic_set_id: string; subject_id: string }[];
      teaching_assignment_ids: string[];
      questions: { question_id: string; points: number }[];
    }) => {
      const { teaching_assignment_ids, questions, sets, ...session } = draft;
      // New rooms start off; the teacher switches them on from the ห้องสอบ table.
      const { data: inserted, error } = await supabase.from("exam_sessions").insert({ ...session, is_enabled: false }).select().single();
      if (error) throw error;

      // Child inserts are separate calls: if one fails, drop the shell so a retry cannot leave a second (orphan) room behind.
      try {
        // before targets: the target trigger checks them against the listed sets
        const { error: setsError } = await supabase
          .from("exam_session_sets")
          .insert((sets ?? [{ topic_set_id: draft.topic_set_id, subject_id: draft.subject_id }]).map((x) => ({ session_id: inserted.id, ...x })));
        if (setsError) throw setsError;

        if (teaching_assignment_ids.length > 0) {
          const { error: targetsError } = await supabase
            .from("exam_session_targets")
            .insert(teaching_assignment_ids.map((teaching_assignment_id) => ({ session_id: inserted.id, teaching_assignment_id })));
          if (targetsError) throw targetsError;
        }
        if (questions.length > 0) {
          const { error: questionsError } = await supabase.from("exam_session_questions").insert(
            questions.map((q, i) => ({ session_id: inserted.id, question_id: q.question_id, position: i, points: q.points })),
          );
          if (questionsError) throw questionsError;
        }
      } catch (e) {
        await supabase.from("exam_sessions").delete().eq("id", inserted.id);
        throw e;
      }
      return inserted as ExamSession;
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["exam_sessions"] });
      void qc.invalidateQueries({ queryKey: ["exam_topic_sets", "in_use"] });
    },
  });
}

export function useUpdateExamSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...patch }: { id: string } & Partial<
      Pick<
        ExamSession,
        "title" | "exam_type" | "round" | "opens_at" | "closes_at" | "room_id" | "is_enabled" | "duration_minutes" | "max_attempts" | "shuffle_questions" | "shuffle_choices" | "sync_to_gradebook" | "review_released" | "strict_mode"
      >
    >) => {
      const { error } = await supabase.from("exam_sessions").update(patch).eq("id", id);
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["exam_sessions"] }),
  });
}

/** Replaces a session's full question set (delete then re-insert) — used to add/edit questions after the session already exists. */
export function useSetSessionQuestions() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      sessionId,
      questions,
    }: {
      sessionId: string;
      questions: { question_id: string; points: number }[];
    }) => {
      const { error: deleteError } = await supabase.from("exam_session_questions").delete().eq("session_id", sessionId);
      if (deleteError) throw deleteError;
      if (questions.length > 0) {
        const { error: insertError } = await supabase.from("exam_session_questions").insert(
          questions.map((q, i) => ({ session_id: sessionId, question_id: q.question_id, position: i, points: q.points })),
        );
        if (insertError) throw insertError;
      }
    },
    onSettled: (_data, _err, vars) => void qc.invalidateQueries({ queryKey: ["exam_session_questions", vars.sessionId] }),
  });
}

/** Appends one bank question to a room, keeping the points set on the question. `practice` targets แนวข้อสอบ instead (no points). */
export function useAddSessionQuestion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ sessionId, questionId, practice }: { sessionId: string; questionId: string; practice?: boolean }) => {
      if (practice) {
        const { count, error: cError } = await supabase.from("exam_session_practice_questions").select("question_id", { count: "exact", head: true }).eq("session_id", sessionId);
        if (cError) throw cError;
        const { error } = await supabase.from("exam_session_practice_questions").insert({ session_id: sessionId, question_id: questionId, position: count ?? 0 });
        if (error) throw error;
        return;
      }
      const [{ data: q, error: qError }, { count, error: cError }] = await Promise.all([
        supabase.from("exam_questions").select("points").eq("id", questionId).single(),
        supabase.from("exam_session_questions").select("question_id", { count: "exact", head: true }).eq("session_id", sessionId),
      ]);
      if (qError) throw qError;
      if (cError) throw cError;
      const { error } = await supabase
        .from("exam_session_questions")
        .insert({ session_id: sessionId, question_id: questionId, position: count ?? 0, points: q.points });
      if (error) throw error;
    },
    onSettled: (_d, _e, vars) => void qc.invalidateQueries({ queryKey: [vars.practice ? "exam_session_practice_questions" : "exam_session_questions", vars.sessionId] }),
  });
}

/** Takes one question out of a room (the bank question itself stays). */
export function useRemoveSessionQuestion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ sessionId, questionId, practice }: { sessionId: string; questionId: string; practice?: boolean }) => {
      const { error } = await supabase.from(practice ? "exam_session_practice_questions" : "exam_session_questions").delete().eq("session_id", sessionId).eq("question_id", questionId);
      if (error) throw error;
    },
    onSettled: (_d, _e, vars) => void qc.invalidateQueries({ queryKey: [vars.practice ? "exam_session_practice_questions" : "exam_session_questions", vars.sessionId] }),
  });
}

/** แนวข้อสอบ of one room, in order (points is always 0 so it fits the real-question row shape). */
export function usePracticeQuestions(sessionId: string | null) {
  return useQuery({
    queryKey: ["exam_session_practice_questions", sessionId],
    enabled: !!sessionId,
    queryFn: async (): Promise<ExamSessionQuestionRow[]> => {
      const { data, error } = await supabase
        .from("exam_session_practice_questions")
        .select("question_id, position")
        .eq("session_id", sessionId!)
        .order("position", { ascending: true });
      if (error) throw error;
      return data.map((r) => ({ question_id: r.question_id, position: r.position, points: 0, prompt: "" }));
    },
  });
}

/** Practice question counts per room, for the student card button. */
export function usePracticeCounts(sessionIds: string[]) {
  return useQuery({
    queryKey: ["exam_session_practice_counts", ...sessionIds],
    enabled: sessionIds.length > 0,
    queryFn: () => countBySession((from, to) => supabase.from("exam_session_practice_questions").select("session_id").in("session_id", sessionIds).order("session_id").order("question_id").range(from, to)),
  });
}

/** Server-side practice check — returns right/wrong plus the key; nothing is stored. */
/** The answer key of one submitted attempt — only exists while the session has review_released on (migration 0216). */
export function useExamReviewKey(attemptId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ["exam_review_key", attemptId],
    enabled: !!attemptId && enabled,
    queryFn: async (): Promise<Map<string, ExamReviewKeyRow>> => {
      const { data, error } = await supabase.rpc("exam_review_key", { p_attempt: attemptId! });
      if (error) throw error;
      return new Map(data.map((r) => [r.question_id, r]));
    },
  });
}

export function usePracticeCheck() {
  return useMutation({
    mutationFn: async (a: { sessionId: string; questionId: string; choiceId: string | null; text: string | null }): Promise<PracticeCheckResult> => {
      const { data, error } = await supabase.rpc("practice_check", { p_session: a.sessionId, p_question: a.questionId, p_choice: a.choiceId, p_text: a.text });
      if (error) throw error;
      return data as PracticeCheckResult;
    },
  });
}

export function useDeleteExamSession() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("exam_sessions").delete().eq("id", id);
      if (error) throw error;
    },
    // The set is unlocked again (see useTopicSetsInUse), so "สร้างห้องสอบ" comes back.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["exam_sessions"] });
      void qc.invalidateQueries({ queryKey: ["exam_topic_sets", "in_use"] });
    },
  });
}

// --------------------------------------------------------- student: available exams

/** Students only ever get scheduled rooms (opens_at/closes_at set). */
/** subject_ids: every subject the room covers (merged rooms show under each). */
export type AvailableExam = ExamSession & { opens_at: string; closes_at: string; /** Submitted attempts only — an unfinished one must stay resumable. */ my_attempts: number; /** The teacher entered a score for this student (migration 0231). */ has_manual_score: boolean; subject_ids: string[] };

/** Sessions targeting the student's current classroom, whole window (not just currently-open) — the UI splits into upcoming/open/closed by opens_at/closes_at itself. */
export function useAvailableExams(studentId: string | null, classroomId: string | null, academicYear: number | null) {
  return useQuery({
    queryKey: ["exam_sessions", "available", studentId, classroomId, academicYear],
    enabled: !!studentId && !!classroomId && !!academicYear,
    queryFn: async (): Promise<AvailableExam[]> => {
      const { data: targets, error: targetsError } = await supabase
        .from("exam_session_targets")
        .select("session_id, teaching_assignment:teaching_assignments!inner(classroom_id, academic_year)")
        .eq("teaching_assignment.classroom_id", classroomId!)
        .eq("teaching_assignment.academic_year", academicYear!);
      if (targetsError) throw targetsError;
      const sessionIds = [...new Set((targets as unknown as { session_id: string }[]).map((t) => t.session_id))];
      if (sessionIds.length === 0) return [];

      const [{ data: sessions, error: sessionsError }, { data: attempts, error: attemptsError }, { data: sets, error: setsError }, { data: grants, error: grantsError }] = await Promise.all([
        supabase.from("exam_sessions").select("*").in("id", sessionIds).not("opens_at", "is", null).not("closes_at", "is", null).order("opens_at", { ascending: false }),
        supabase.from("exam_attempts").select("session_id, is_manual").eq("student_id", studentId!).eq("status", "submitted").in("session_id", sessionIds),
        supabase.from("exam_session_sets").select("session_id, subject_id").in("session_id", sessionIds),
        supabase.from("exam_attempt_grants").select("session_id, extra").eq("student_id", studentId!).in("session_id", sessionIds),
      ]);
      if (grantsError) throw grantsError;
      if (sessionsError) throw sessionsError;
      if (attemptsError) throw attemptsError;
      if (setsError) throw setsError;
      const subjectIdsOf = new Map<string, string[]>();
      for (const r of sets) subjectIdsOf.set(r.session_id, [...(subjectIdsOf.get(r.session_id) ?? []), r.subject_id]);

      const attemptCounts = new Map<string, number>();
      const manualOf = new Set<string>();
      for (const a of attempts) {
        if (a.is_manual) manualOf.add(a.session_id);
        else attemptCounts.set(a.session_id, (attemptCounts.get(a.session_id) ?? 0) + 1);
      }
      const extraOf = new Map(grants.map((g) => [g.session_id, g.extra]));
      // Teacher-granted retakes fold into max_attempts so every "attempts left" check stays as is.
      return sessions.map((s) => ({ ...s, max_attempts: s.max_attempts + (extraOf.get(s.id) ?? 0), my_attempts: attemptCounts.get(s.id) ?? 0, has_manual_score: manualOf.has(s.id), subject_ids: [...new Set(subjectIdsOf.get(s.id) ?? [s.subject_id])] }) as AvailableExam);
    },
  });
}

// ------------------------------------------------------------------- attempts

/** When an attempt's score last reached the gradebook: a manual one at its last edit, a graded one when submitted. */
export const attemptScoreTime = (a: ExamAttempt) => new Date(a.is_manual ? a.updated_at : (a.submitted_at ?? a.created_at)).getTime();

/** Teacher-entered score for one student (closes a round still in progress). Resolves to where the score landed. */
/** Saves one scanned answer sheet (save_exam_scan, migration 0235): the server grades it from the answer key. Resolves to 'synced' | 'off' | 'not_synced'. */
export function useSaveExamScan() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { sessionId: string; studentId: string; answers: { question_id: string; choice_id: string | null }[]; extra: number }) => {
      const { data, error } = await supabase.rpc("save_exam_scan", { p_session_id: v.sessionId, p_student_id: v.studentId, p_answers: v.answers, p_extra: v.extra });
      if (error) {
        if (error.code === "PGRST202" || error.code === "42883") throw new Error("ระบบยังไม่พร้อมบันทึกผลสแกน (ฐานข้อมูลยังไม่ได้อัปเดต)"); // migration 0235 not applied yet
        throw error;
      }
      return data;
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["exam_attempts"] });
      void qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).includes("score") });
    },
  });
}

export function useSetManualScore() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { sessionId: string; studentId: string; score: number; note: string }) => {
      const { data, error } = await supabase.rpc("set_exam_attempt_manual_score", { p_session_id: v.sessionId, p_student_id: v.studentId, p_score: v.score, p_note: v.note });
      if (error) throw error;
      return data;
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["exam_attempts"] });
      void qc.invalidateQueries({ predicate: (q) => String(q.queryKey[0]).includes("score") });
    },
  });
}

/** The student's own attempts on one session, most recent first. */
export function useMyAttempts(sessionId: string | null, studentId: string | null) {
  return useQuery({
    queryKey: ["exam_attempts", "mine", sessionId, studentId],
    enabled: !!sessionId && !!studentId,
    queryFn: async (): Promise<ExamAttempt[]> => {
      const { data, error } = await supabase
        .from("exam_attempts")
        .select("*")
        .eq("session_id", sessionId!)
        .eq("student_id", studentId!)
        .order("attempt_no", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

/** Starts a fresh attempt, or resumes the existing in_progress one if a refresh/drop already created it — never double-inserts (unique session_id+student_id+attempt_no plus this read-first check). */
export function useStartOrResumeAttempt() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      sessionId,
      studentId,
      questionIds,
      shuffle,
    }: {
      sessionId: string;
      studentId: string;
      questionIds: string[];
      shuffle: boolean;
    }): Promise<ExamAttempt> => {
      const { data: existing, error: existingError } = await supabase
        .from("exam_attempts")
        .select("*")
        .eq("session_id", sessionId)
        .eq("student_id", studentId)
        .eq("status", "in_progress")
        .maybeSingle();
      if (existingError) throw existingError;
      if (existing) return existing;

      const { count, error: countError } = await supabase
        .from("exam_attempts")
        .select("id", { count: "exact", head: true })
        .eq("session_id", sessionId)
        .eq("student_id", studentId)
        .eq("is_manual", false); // a teacher-entered score has attempt_no 0 and is not a real attempt
      if (countError) throw countError;

      const order = shuffle ? [...questionIds].sort(() => Math.random() - 0.5) : questionIds;
      const { data: inserted, error } = await supabase
        .from("exam_attempts")
        .insert({ session_id: sessionId, student_id: studentId, attempt_no: (count ?? 0) + 1, question_order: order })
        .select()
        .single();
      if (error) throw error;
      return inserted;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["exam_attempts"] }),
  });
}

/** clockOffsetMs: server time minus device time, measured when the paper was fetched (0 when unknown). */
type AttemptPaper = { questions: ExamQuestionForAttempt[]; choicesByQuestion: Map<string, ExamQuestionChoiceForAttempt[]>; clockOffsetMs: number };

function groupChoices(choices: ExamQuestionChoiceForAttempt[]): Map<string, ExamQuestionChoiceForAttempt[]> {
  const out = new Map<string, ExamQuestionChoiceForAttempt[]>();
  for (const c of choices) out.set(c.question_id, [...(out.get(c.question_id) ?? []), c]);
  return out;
}

/** Answer-safe reads through the *_for_attempt views (RLS checks every row: slow with many students at once). Used for review and as the fallback of useAttemptPaper. */
async function fetchPaperFromViews(questionIds: string[]): Promise<AttemptPaper> {
  const [{ data: questions, error: qError }, { data: choices, error: cError }] = await Promise.all([
    supabase.from("exam_questions_for_attempt").select("*").in("id", questionIds),
    supabase.from("exam_question_choices_for_attempt").select("*").in("question_id", questionIds).order("position"),
  ]);
  if (qError) throw qError;
  if (cError) throw cError;
  return { questions: questions as unknown as ExamQuestionForAttempt[], choicesByQuestion: groupChoices(choices as unknown as ExamQuestionChoiceForAttempt[]), clockOffsetMs: 0 };
}

/** Answer-safe reads while an attempt is in progress — no correct_answer/is_correct in the payload (see exam_questions_for_attempt/exam_question_choices_for_attempt views, migration 0047). */
export function useAttemptQuestions(questionIds: string[]) {
  return useQuery({
    queryKey: ["exam_questions_for_attempt", ...questionIds],
    enabled: questionIds.length > 0,
    queryFn: () => fetchPaperFromViews(questionIds),
  });
}

/**
 * The paper of the attempt being taken, in one answer-safe call (exam_attempt_paper, migration 0234): one access
 * check instead of one per question and choice row. It never changes while the attempt is open, so it is fetched
 * once and not again on tab focus. Falls back to the views while the function is not deployed yet.
 */
export function useAttemptPaper(attemptId: string | null, questionIds: string[]) {
  return useQuery({
    queryKey: ["exam_attempt_paper", attemptId],
    enabled: !!attemptId && questionIds.length > 0,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    queryFn: async (): Promise<AttemptPaper> => {
      const sent = Date.now();
      const { data, error } = await supabase.rpc("exam_attempt_paper", { p_attempt_id: attemptId! });
      const received = Date.now();
      if (error) {
        if (error.code === "PGRST202" || error.code === "42883") return fetchPaperFromViews(questionIds); // function not deployed yet
        throw error;
      }
      // A phone whose clock runs slow would keep the exam open past the server's deadline (and then lose the last answers): take the
      // server's time, read halfway through the round trip.
      const server = Date.parse(data.now ?? "");
      return { questions: data.questions, choicesByQuestion: groupChoices(data.choices), clockOffsetMs: Number.isNaN(server) ? 0 : server - (sent + received) / 2 };
    },
  });
}

export function useAttemptAnswers(attemptId: string | null) {
  return useQuery({
    queryKey: ["exam_attempt_answers", attemptId],
    enabled: !!attemptId,
    refetchOnWindowFocus: false, // during an attempt the device's own copy wins anyway; a refetch on every return from another app is load for nothing
    queryFn: async (): Promise<Map<string, ExamAttemptAnswer>> => {
      const { data, error } = await supabase.from("exam_attempt_answers").select("*").eq("attempt_id", attemptId!);
      if (error) throw error;
      return new Map(data.map((a) => [a.question_id, a]));
    },
  });
}

export type AnswerDraft = { question_id: string; choice_id: string | null; short_answer: string | null };

/** Batch-syncs the answers kept on the device (save_exam_answers, migration 0223); the final submit sends the full set again. */
export function useSaveAnswers() {
  return useMutation({
    mutationFn: async ({ attemptId, answers }: { attemptId: string; answers: AnswerDraft[] }) => {
      const { error } = await supabase.rpc("save_exam_answers", { p_attempt_id: attemptId, p_answers: answers });
      if (error) throw error;
    },
  });
}

/** Teacher: +1 attempt for the given students (server skips anyone not eligible). Resolves to how many were granted. */
export function useGrantRetake() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ sessionId, studentIds }: { sessionId: string; studentIds: string[] }): Promise<number> => {
      const { data, error } = await supabase.rpc("grant_exam_retake", { p_session_id: sessionId, p_student_ids: studentIds });
      if (error) throw error;
      return data;
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["exam_attempt_grants"] });
      void qc.invalidateQueries({ queryKey: ["exam_sessions", "available"] });
    },
  });
}

export function useSessionGrants(sessionId: string | null) {
  return useQuery({
    queryKey: ["exam_attempt_grants", sessionId],
    enabled: !!sessionId,
    queryFn: async (): Promise<Map<string, number>> => {
      const { data, error } = await supabase.from("exam_attempt_grants").select("student_id, extra").eq("session_id", sessionId!);
      if (error) throw error;
      return new Map(data.map((g) => [g.student_id, g.extra]));
    },
  });
}

export function useLogAttemptEvent() {
  return useMutation({
    mutationFn: async ({ attemptId, eventType }: { attemptId: string; eventType: ExamAttemptEventType }) => {
      const { error } = await supabase.from("exam_attempt_events").insert({ attempt_id: attemptId, event_type: eventType });
      if (error) throw error;
    },
  });
}

/** The server refused because the attempt's time (plus a minute of grace) is up. */
export const isExamTimeUp = (e: unknown) => /หมดเวลาสอบแล้ว/.test((e as Error | null)?.message ?? "");

/** Grades server-side (submit_exam_attempt RPC) — the client never computes or trusts its own score. */
export function useSubmitAttempt() {
  const qc = useQueryClient();
  return useMutation({
    // At the deadline a whole room submits in the same second; a failed one retries by itself (spread out) instead of waiting for a tap.
    retry: (n, e) => n < 3 && !isExamTimeUp(e), // time up is final: the server closes the attempt with the answers it already has
    retryDelay: (n) => 2000 * 2 ** n + Math.random() * 3000,
    mutationFn: async ({ attemptId, answers }: { attemptId: string; answers: AnswerDraft[] }) => {
      const { error } = await supabase.rpc("submit_exam_attempt", { p_attempt_id: attemptId, p_answers: answers });
      if (error) throw error;
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["exam_attempts"] });
      void qc.invalidateQueries({ queryKey: ["exam_attempt_answers"] });
    },
  });
}

// ------------------------------------------------------- gradebook: exams of one assignment

/** Online exam sessions run for one subject × room (via its topic sets), with their attempts and full marks — read by the score-recording "การสอบ" tab. */
export function useAssignmentExams(assignmentId: string | null) {
  return useQuery({
    queryKey: ["exam_sessions", "by_assignment", assignmentId],
    enabled: !!assignmentId,
    queryFn: async () => {
      const { data: sets, error: e1 } = await supabase.from("exam_topic_sets").select("id").eq("teaching_assignment_id", assignmentId!);
      if (e1) throw e1;
      const setIds = sets.map((t) => t.id);
      if (setIds.length === 0) return { sessions: [] as ExamSession[], attempts: [] as ExamAttempt[], maxBySession: new Map<string, number>() };
      const { data: links, error: e2 } = await supabase.from("exam_session_sets").select("session_id").in("topic_set_id", setIds);
      if (e2) throw e2;
      const ids = [...new Set(links.map((l) => l.session_id))];
      if (ids.length === 0) return { sessions: [] as ExamSession[], attempts: [] as ExamAttempt[], maxBySession: new Map<string, number>() };
      const [sessions, attempts, questions] = await Promise.all([
        supabase.from("exam_sessions").select("*").in("id", ids).order("created_at", { ascending: false }),
        supabase.from("exam_attempts").select("*").in("session_id", ids),
        supabase.from("exam_session_questions").select("session_id, points").in("session_id", ids),
      ]);
      if (sessions.error) throw sessions.error;
      if (attempts.error) throw attempts.error;
      if (questions.error) throw questions.error;
      const maxBySession = new Map<string, number>();
      for (const q of questions.data) maxBySession.set(q.session_id, (maxBySession.get(q.session_id) ?? 0) + Number(q.points));
      return { sessions: sessions.data as ExamSession[], attempts: attempts.data as ExamAttempt[], maxBySession };
    },
  });
}

// ------------------------------------------------------------- teacher: grading view

/** Every attempt on one session, for the teacher's results list. */
export function useSessionAttempts(sessionId: string | null) {
  return useQuery({
    queryKey: ["exam_attempts", "by_session", sessionId],
    enabled: !!sessionId,
    queryFn: async (): Promise<ExamAttempt[]> => {
      const { data, error } = await supabase
        .from("exam_attempts")
        .select("*")
        .eq("session_id", sessionId!)
        .order("submitted_at", { ascending: false, nullsFirst: false });
      if (error) throw error;
      return data;
    },
  });
}

export function useAttemptEvents(attemptId: string | null) {
  return useQuery({
    queryKey: ["exam_attempt_events", attemptId],
    enabled: !!attemptId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("exam_attempt_events")
        .select("*")
        .eq("attempt_id", attemptId!)
        .order("at", { ascending: true });
      if (error) throw error;
      return data;
    },
  });
}

/** Teacher: how many times each student left the exam page in this room (blur / hidden events of their attempts, one switch counted once). */
export function useSessionLeaveCounts(attempts: { id: string; student_id: string }[], enabled: boolean) {
  const ids = attempts.map((a) => a.id).sort();
  return useQuery({
    queryKey: ["exam_attempt_events", "leaves", ids],
    enabled: enabled && ids.length > 0,
    queryFn: async (): Promise<Map<string, number>> => {
      const { data, error } = await supabase.from("exam_attempt_events").select("attempt_id, at").in("attempt_id", ids);
      if (error) throw error;
      const timesByAttempt = new Map<string, string[]>();
      for (const e of data) timesByAttempt.set(e.attempt_id, [...(timesByAttempt.get(e.attempt_id) ?? []), e.at]);
      const out = new Map<string, number>();
      for (const a of attempts) out.set(a.student_id, (out.get(a.student_id) ?? 0) + countLeaves(timesByAttempt.get(a.id) ?? []));
      return out;
    },
  });
}

// ------------------------------------------------------- anti-impersonation (migration 0132)

/** Student: checks the exam code server-side (5 wrong tries lock it until the teacher unlocks). */
export function useVerifyExamCode() {
  return useMutation({
    mutationFn: async ({ sessionId, code }: { sessionId: string; code: string }) => {
      const { data, error } = await supabase.rpc("verify_exam_code", { p_session_id: sessionId, p_code: code });
      if (error) throw error;
      return data;
    },
  });
}

/**
 * Open + heartbeat for one attempt: only 'ok' means this browser session may answer. Polls about every 60s while
 * ok (the server treats a holder as gone after 3 minutes, migration 0132, so there are still 3 pings of margin),
 * every 15s otherwise so a teacher approval lands quickly. Each wait gets random jitter so hundreds of students who
 * started together do not hit the database in the same second. A failed poll keeps the last status.
 */
export function useClaimAttempt(attemptId: string | null) {
  return useQuery({
    queryKey: ["exam_claim", attemptId],
    enabled: !!attemptId,
    gcTime: 0,
    refetchInterval: (q) => (q.state.data === "ok" ? 60_000 : 15_000) + Math.random() * 10_000,
    refetchIntervalInBackground: true, // a hidden tab must keep the heartbeat or the lock goes stale
    queryFn: async (): Promise<ExamClaimStatus> => {
      const { data, error } = await supabase.rpc("claim_exam_attempt", { p_attempt_id: attemptId! });
      if (error) throw error;
      return data;
    },
  });
}

/** Teacher: the exam code (RLS: only the session's teacher/manager can read it). */
export function useExamCode(sessionId: string | null) {
  return useQuery({
    queryKey: ["exam_session_codes", sessionId],
    enabled: !!sessionId,
    queryFn: async (): Promise<string | null> => {
      const { data, error } = await supabase.from("exam_session_codes").select("code").eq("session_id", sessionId!).maybeSingle();
      if (error) throw error;
      return data?.code ?? null;
    },
  });
}

export function useApproveTakeover() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (attemptId: string) => {
      const { error } = await supabase.rpc("approve_exam_takeover", { p_attempt_id: attemptId });
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["exam_attempts"] }),
  });
}

export function useLockedCodeStudents(sessionId: string | null) {
  return useQuery({
    queryKey: ["exam_code_state", sessionId],
    enabled: !!sessionId,
    queryFn: async (): Promise<ExamCodeState[]> => {
      const { data, error } = await supabase.from("exam_code_state").select("*").eq("session_id", sessionId!).eq("locked", true);
      if (error) throw error;
      return data;
    },
  });
}

export function useUnlockExamCode() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ sessionId, studentId }: { sessionId: string; studentId: string }) => {
      const { error } = await supabase.rpc("unlock_exam_code", { p_session_id: sessionId, p_student_id: studentId });
      if (error) throw error;
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["exam_code_state"] });
      void qc.invalidateQueries({ queryKey: ["exam_security_events"] });
    },
  });
}

export function useSecurityEvents(sessionId: string | null) {
  return useQuery({
    queryKey: ["exam_security_events", sessionId],
    enabled: !!sessionId,
    queryFn: async (): Promise<ExamSecurityEvent[]> => {
      const { data, error } = await supabase
        .from("exam_security_events")
        .select("*")
        .eq("session_id", sessionId!)
        .order("at", { ascending: false })
        .limit(100);
      if (error) throw error;
      return data;
    },
  });
}

/** student_id -> display name for the teacher's security panel (the attempts table still shows raw ids elsewhere). */
export function useStudentNames(ids: string[]) {
  const key = [...new Set(ids)].sort();
  return useQuery({
    queryKey: ["student_names", ...key],
    enabled: key.length > 0,
    queryFn: async (): Promise<Map<string, string>> => {
      const { data, error } = await supabase.from("students").select("id, student_code, prefix, first_name, last_name").in("id", key);
      if (error) throw error;
      return new Map(data.map((s) => [s.id, `${s.student_code} ${s.prefix ?? ""}${s.first_name} ${s.last_name}`.trim()]));
    },
  });
}

/** Photo URL per student: own photo first, then the linked login profile's photo. */
export function useStudentAvatars(ids: string[]) {
  const key = [...new Set(ids)].sort();
  return useQuery({
    queryKey: ["student_avatars", key],
    enabled: key.length > 0,
    queryFn: async (): Promise<Map<string, string>> => {
      const { data, error } = await supabase
        .from("students")
        .select("id, avatar_path, updated_at, profile:profiles!profile_id(avatar_path, updated_at)")
        .in("id", key);
      if (error) throw error;
      type Row = {
        id: string;
        avatar_path: string | null;
        updated_at: string;
        profile: { avatar_path: string | null; updated_at: string } | null;
      };
      const map = new Map<string, string>();
      for (const r of data as unknown as Row[]) {
        const url = studentAvatarUrl(r) ?? (r.profile ? avatarUrl(r.profile) : null);
        if (url) map.set(r.id, url);
      }
      return map;
    },
  });
}

/** Students placed in the given classroom+year pairs. Placement = latest enrollment row per student and year (migration 0013). */
export function useSessionRoster(targets: { classroom_id: string; academic_year: number }[]) {
  const key = targets.map((t) => `${t.classroom_id}:${t.academic_year}`).sort();
  return useQuery({
    queryKey: ["session_roster", key],
    enabled: key.length > 0,
    queryFn: async (): Promise<{ student_id: string; classroom_id: string }[]> => {
      const years = [...new Set(targets.map((t) => t.academic_year))];
      const classIds = [...new Set(targets.map((t) => t.classroom_id))];
      const { data: candidates, error: cError } = await supabase
        .from("student_classroom_enrollments")
        .select("student_id")
        .in("classroom_id", classIds)
        .in("academic_year", years);
      if (cError) throw cError;
      const ids = [...new Set(candidates.map((r) => r.student_id))];
      if (ids.length === 0) return [];
      const { data: rows, error } = await supabase
        .from("student_classroom_enrollments")
        .select("student_id, classroom_id, academic_year")
        .in("student_id", ids)
        .in("academic_year", years)
        .order("created_at", { ascending: false });
      if (error) throw error;
      const latest = new Map<string, { student_id: string; classroom_id: string; academic_year: number }>();
      for (const r of rows) {
        const k = `${r.student_id}:${r.academic_year}`;
        if (!latest.has(k)) latest.set(k, r);
      }
      const wanted = new Set(key);
      const placed = [...latest.values()].filter((r) => wanted.has(`${r.classroom_id}:${r.academic_year}`));
      // Only students still studying (transferred/graduated/dropped are not on the roster).
      const { data: studying, error: sError } = await supabase
        .from("students")
        .select("id")
        .in("id", [...new Set(placed.map((r) => r.student_id))])
        .eq("status", "studying");
      if (sError) throw sError;
      const ok = new Set(studying.map((x) => x.id));
      return placed.filter((r) => ok.has(r.student_id)).map((r) => ({ student_id: r.student_id, classroom_id: r.classroom_id }));
    },
  });
}

// ------------------------------------------------ ชุดหัวข้อการสอบ (migration 0183)

export type ExamTopicLabel = { topic_id: string; topic: string; lesson: string };

/** The teacher's own topic sets, newest first. */
export function useMyTopicSets(teacherId: string | null) {
  return useQuery({
    queryKey: ["exam_topic_sets", "mine", teacherId],
    enabled: !!teacherId,
    queryFn: async (): Promise<ExamTopicSet[]> => {
      const { data, error } = await supabase
        .from("exam_topic_sets")
        .select("*")
        .eq("teacher_id", teacherId!)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

/** Topics (with their lesson name) of each of the given sets. */
export function useTopicSetsTopics(setIds: string[]) {
  const key = [...setIds].sort();
  return useQuery({
    queryKey: ["exam_topic_set_topics", key],
    enabled: key.length > 0,
    queryFn: async (): Promise<Map<string, ExamTopicLabel[]>> => {
      const { data, error } = await supabase
        .from("exam_topic_set_topics")
        .select("set_id, topic_id, topic:plan_topics(name, sort_order, lesson:plan_lessons(name, sort_order))")
        .in("set_id", key);
      if (error) throw error;
      type Row = {
        set_id: string;
        topic_id: string;
        topic: { name: string; sort_order: number; lesson: { name: string; sort_order: number } | null } | null;
      };
      const map = new Map<string, ExamTopicLabel[]>();
      for (const r of data as unknown as Row[]) {
        const list = map.get(r.set_id) ?? [];
        list.push({ topic_id: r.topic_id, topic: r.topic?.name ?? "—", lesson: r.topic?.lesson?.name ?? "—" });
        map.set(r.set_id, list);
      }
      return map;
    },
  });
}

/** Ids (of the given sets) that at least one exam session already uses — those are locked. */
export function useTopicSetsInUse(setIds: string[]) {
  const key = [...setIds].sort();
  return useQuery({
    queryKey: ["exam_topic_sets", "in_use", key],
    enabled: key.length > 0,
    queryFn: async (): Promise<Set<string>> => {
      const { data, error } = await supabase.from("exam_session_sets").select("topic_set_id").in("topic_set_id", key);
      if (error) throw error;
      return new Set(data.map((r) => r.topic_set_id));
    },
  });
}

/** Creates the set of one teaching assignment (subject × room). Heads' sets are born approved (server-side). */
export function useCreateTopicSet() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (row: { teacher_id: string; subject_id: string; teaching_assignment_id: string; exam_type: string; round: number | null }) => {
      const { data, error } = await supabase.from("exam_topic_sets").insert(row).select().single();
      if (error) throw error;
      return data as ExamTopicSet;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["exam_topic_sets"] }),
  });
}

/** Replaces a set's topics, touching only the diff. */
export function useSetTopicSetTopics() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ setId, current, next }: { setId: string; current: string[]; next: string[] }) => {
      const removed = current.filter((id) => !next.includes(id));
      const added = next.filter((id) => !current.includes(id));
      if (removed.length > 0) {
        const { error } = await supabase.from("exam_topic_set_topics").delete().eq("set_id", setId).in("topic_id", removed);
        if (error) throw error;
      }
      if (added.length > 0) {
        const { error } = await supabase.from("exam_topic_set_topics").insert(added.map((topic_id) => ({ set_id: setId, topic_id })));
        if (error) throw error;
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["exam_topic_set_topics"] });
      void qc.invalidateQueries({ queryKey: ["exam_topic_sets"] });
    },
  });
}

/** "ไม่มีสอบ" for one exam: a new no_exam set, pending for approval (heads: approved at once) — migration 0192. */
export function useSubmitNoExamSet() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ assignmentId, examType, round }: { assignmentId: string; examType: string; round: number | null }) => {
      const { error } = await supabase.rpc("submit_no_exam_set", { p_assignment: assignmentId, p_exam_type: examType, p_round: round });
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["exam_topic_sets"] }),
  });
}

export function useDeleteTopicSet() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("exam_topic_sets").delete().eq("id", id);
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["exam_topic_sets"] }),
  });
}

export function useSubmitTopicSet() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.rpc("submit_exam_topic_set", { p_id: id });
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["exam_topic_sets"] }),
  });
}

/** Sets the caller can see in the queue, own included (heads' own are born approved; decide_exam_topic_set refuses self-decisions) — pending, approved and rejected; RLS limits it to their department. */
export function useTopicSetQueue(enabled: boolean, ownId: string | null) {
  return useQuery({
    queryKey: ["exam_topic_sets", "queue", ownId],
    enabled: enabled && !!ownId,
    queryFn: async (): Promise<ExamTopicSet[]> => {
      const { data, error } = await supabase
        .from("exam_topic_sets")
        .select("*")
        .neq("approval_status", "draft")
        .order("updated_at", { ascending: false });
      if (error) throw error;
      return data;
    },
  });
}

/** assignment id → classroom id, to label queue cards with their room. */
export function useAssignmentClassrooms(ids: string[]) {
  return useQuery({
    queryKey: ["teaching_assignments", "classrooms", ids],
    enabled: ids.length > 0,
    queryFn: async (): Promise<Map<string, string>> => {
      const { data, error } = await supabase.from("teaching_assignments").select("id, classroom_id").in("id", ids);
      if (error) throw error;
      return new Map(data.map((a) => [a.id, a.classroom_id]));
    },
  });
}

export function useDecideTopicSet() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, approve, note }: { id: string; approve: boolean; note?: string }) => {
      const { error } = await supabase.rpc("decide_exam_topic_set", { p_id: id, p_approve: approve, p_note: note ?? null });
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["exam_topic_sets"] }),
  });
}

export function useRevokeTopicSetApproval() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.rpc("revoke_exam_topic_set_approval", { p_id: id });
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["exam_topic_sets"] }),
  });
}

/** topic_ids of one set — the question picker only offers bank questions inside them. */
export function useTopicSetTopicIds(setId: string | null) {
  const { data } = useTopicSetsTopics(setId ? [setId] : []);
  return setId ? (data?.get(setId)?.map((t) => t.topic_id) ?? []) : [];
}
