import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  AssignmentAttachment,
  GradeStatusCode,
  ScoreItem,
  ScoreItemKind,
  StudentGradeStatus,
  StudentItemScore,
  InterviewItem,
  StudentInterviewResult,
  StudentPassFailScore,
} from "@/lib/database.types";
import { supabase } from "@/lib/supabase";
import { storage } from "@/lib/storage";

// ------------------------------------------------------------------ score_items
// ระบบบันทึกคะแนน — คะแนนเก็บ+สอบ share one item mechanism (see migration
// 0030). teaching_assignments.split_exam_items decides whether the caller
// lets a teacher manage several kind='exam' items or keeps exactly one
// app-managed item — that's a UI-level rule, not enforced here.

// The API returns at most 1,000 rows. Continue after the last ID so concurrent
// writes cannot shift an offset and cause a score to be counted twice.
const PAGE_SIZE = 1000;
async function scorePages<T extends { id: string }>(
  read: (after?: string) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const rows: T[] = [];
  for (;;) {
    const { data, error } = await read(rows.at(-1)?.id);
    if (error) throw error;
    if (!data) throw new Error("โหลดข้อมูลคะแนนไม่สำเร็จ");
    rows.push(...data);
    if (data.length < PAGE_SIZE) return rows;
  }
}

export function useScoreItems(teachingAssignmentId: string | null) {
  return useQuery({
    queryKey: ["score_items", teachingAssignmentId],
    enabled: !!teachingAssignmentId,
    queryFn: async (): Promise<ScoreItem[]> => {
      const items = await scorePages<ScoreItem>((after) => {
        const query = supabase.from("score_items").select("*")
          .eq("teaching_assignment_id", teachingAssignmentId!).order("id").limit(PAGE_SIZE);
        return after ? query.gt("id", after) : query;
      });
      return items.sort((a, b) => a.created_at.localeCompare(b.created_at));
    },
  });
}

/**
 * Linked classes (plan_group_id) share score items via D1 triggers (migration 0011). Returns the linked
 * assignments (id, subject, room) and how many of this class's items no longer match the other classes (a class that
 * already had scores was skipped by a mirror), so the panel can say so.
 */
export function useScoreLink(assignmentId: string, planGroupId: string | null) {
  return useQuery({
    queryKey: ["score_link", assignmentId, planGroupId],
    enabled: !!planGroupId,
    queryFn: async () => {
      const { data: mates, error } = await supabase.from("teaching_assignments").select("id, subject_id, classroom_id").eq("plan_group_id", planGroupId!).neq("id", assignmentId);
      if (error) throw error;
      const ids = [assignmentId, ...mates.map((m) => m.id)];
      const { data: items, error: e2 } = await supabase.from("score_items").select("*").in("teaching_assignment_id", ids);
      if (e2) throw e2;
      const keyed = items.filter((i) => i.mirror_key);
      const diverged = new Set<string>();
      for (const k of new Set(keyed.map((i) => i.mirror_key))) {
        const group = keyed.filter((i) => i.mirror_key === k);
        const mine = group.find((i) => i.teaching_assignment_id === assignmentId);
        const [first] = group;
        const differs = group.length < ids.length || group.some((i) => i.label !== first!.label || i.max_score !== first!.max_score);
        if (mine && differs) diverged.add(mine.id);
      }
      return { mates, diverged: diverged.size };
    },
  });
}

// A worksheet can change automatic ร in this class and in linked classes.
function refreshScoreItems(qc: ReturnType<typeof useQueryClient>) {
  void qc.invalidateQueries({ queryKey: ["score_items"] });
  void qc.invalidateQueries({ queryKey: ["resolved_grade_status"] });
}

/**
 * Same insert either way — a draft with `description` set is a posted
 * Google Classroom–style assignment (see migration 0039); the plain
 * label+max_score draft the quick "เพิ่มรายการ" flow has always used still
 * works unchanged, just leaving those columns null.
 */
export function useCreateScoreItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (draft: {
      teaching_assignment_id: string;
      kind: ScoreItemKind;
      label: string;
      max_score: number;
      description?: string | null;
      due_date?: string | null;
      publish_at?: string;
      requires_submission?: boolean;
    }) => {
      const { data, error } = await supabase.from("score_items").insert(draft).select("id").single();
      if (error) throw error;
      return data;
    },
    onSettled: () => refreshScoreItems(qc),
  });
}

export function useUpdateScoreItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({
      id,
      ...draft
    }: {
      id: string;
      label: string;
      max_score: number;
      description?: string | null;
      due_date?: string | null;
      publish_at?: string;
      requires_submission?: boolean;
    }) => {
      const { error } = await supabase.from("score_items").update(draft).eq("id", id);
      if (error) throw error;
    },
    onSettled: () => refreshScoreItems(qc),
  });
}

// -------------------------------------------------------------- assignment_attachments

export function useAssignmentAttachments(scoreItemId: string | null) {
  return useQuery({
    queryKey: ["assignment_attachments", scoreItemId],
    enabled: !!scoreItemId,
    queryFn: async (): Promise<AssignmentAttachment[]> => {
      const { data, error } = await supabase
        .from("assignment_attachments")
        .select("*")
        .eq("score_item_id", scoreItemId!)
        .order("uploaded_at");
      if (error) throw error;
      return data;
    },
  });
}

const ASSIGNMENT_ATTACHMENTS_BUCKET = "assignment-attachments";

export function useAddAssignmentAttachment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ scoreItemId, file }: { scoreItemId: string; file: File }) => {
      const ext = file.name.includes(".") ? file.name.split(".").pop() : undefined;
      const path = `${scoreItemId}/${crypto.randomUUID()}${ext ? `.${ext}` : ""}`;
      const { error: upErr } = await storage.from(ASSIGNMENT_ATTACHMENTS_BUCKET).upload(path, file);
      if (upErr) throw upErr;
      const { error } = await supabase
        .from("assignment_attachments")
        .insert({ score_item_id: scoreItemId, storage_path: path, file_name: file.name });
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["assignment_attachments"] }),
  });
}

export function useDeleteAssignmentAttachment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (attachment: AssignmentAttachment) => {
      const { error } = await supabase.from("assignment_attachments").delete().eq("id", attachment.id);
      if (error) throw error;
      // linked classes list the same stored file on their own items (the row delete above removes those too): drop the file only when nothing lists it any more
      const { data: left } = await supabase.from("assignment_attachments").select("id").eq("storage_path", attachment.storage_path).limit(1);
      if (!left?.length) await storage.from(ASSIGNMENT_ATTACHMENTS_BUCKET).remove([attachment.storage_path]);
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["assignment_attachments"] }),
  });
}

/** Private bucket — no public URL, sign one on demand (same pattern as Leave.tsx's openAttachment). */
export async function signedAssignmentAttachmentUrl(path: string): Promise<string> {
  const { data, error } = await storage.from(ASSIGNMENT_ATTACHMENTS_BUCKET).createSignedUrl(path, 60);
  if (error) throw error;
  return data.signedUrl;
}

export function useDeleteScoreItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("score_items").delete().eq("id", id);
      if (error) throw error;
    },
    onSettled: () => {
      refreshScoreItems(qc);
      void qc.invalidateQueries({ queryKey: ["student_item_scores"] });
    },
  });
}

// ------------------------------------------------------------ student_item_scores

export function useStudentItemScores(teachingAssignmentId: string | null) {
  return useQuery({
    queryKey: ["student_item_scores", teachingAssignmentId],
    enabled: !!teachingAssignmentId,
    queryFn: async (): Promise<StudentItemScore[]> => {
      const rows = await scorePages<StudentItemScore & { score_item: unknown }>((after) => {
        const query = supabase
          .from("student_item_scores")
          .select("*, score_item:score_items!inner(teaching_assignment_id)")
          .eq("score_item.teaching_assignment_id", teachingAssignmentId!)
          .order("id")
          .limit(PAGE_SIZE);
        return after ? query.gt("id", after) : query;
      });
      return rows.map(({ score_item: _score_item, ...row }) => row);
    },
  });
}

/** One cell of the grid — upserts on (score_item_id, student_id). */
export function useSaveStudentItemScore() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (draft: {
      score_item_id: string;
      student_id: string;
      score: number;
      feedback?: string | null;
    }) => {
      const { error } = await supabase
        .from("student_item_scores")
        .upsert(draft, { onConflict: "score_item_id,student_id" });
      if (error) throw error;
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["student_item_scores"] });
      void qc.invalidateQueries({ queryKey: ["resolved_grade_status"] });
    },
  });
}

// ------------------------------------------------------------ student_grade_status
// ร/มส override — presence of a row means the grade column shows the status
// code instead of the computed 0-4 grade. Doesn't touch item scores.

export function useGradeStatuses(teachingAssignmentId: string | null) {
  return useQuery({
    queryKey: ["student_grade_status", teachingAssignmentId],
    enabled: !!teachingAssignmentId,
    queryFn: async (): Promise<StudentGradeStatus[]> => {
      const { data, error } = await supabase
        .from("student_grade_status")
        .select("*")
        .eq("teaching_assignment_id", teachingAssignmentId!);
      if (error) throw error;
      return data;
    },
  });
}

/** Clearing a manual grade lets the server resolve attendance and missing work again. */
export function useSetGradeStatus() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ teaching_assignment_id, student_id, status }: {
      teaching_assignment_id: string;
      student_id: string;
      status: GradeStatusCode | null;
    }) => {
      const table = supabase.from("student_grade_status");
      const { error } = status === null
        ? await table.delete().eq("teaching_assignment_id", teaching_assignment_id).eq("student_id", student_id)
        : await table.upsert({ teaching_assignment_id, student_id, status }, { onConflict: "teaching_assignment_id,student_id" });
      if (error) throw error;
    },
    onSettled: async (_data, _error, { teaching_assignment_id }) => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: ["student_grade_status", teaching_assignment_id] }),
        qc.invalidateQueries({ queryKey: ["resolved_grade_status", teaching_assignment_id] }),
      ]);
    },
  });
}

/** Manual override when set, else auto-computed from attendance/submissions (see migration 0042). */
export function useResolvedGradeStatuses(teachingAssignmentId: string | null) {
  return useQuery({
    queryKey: ["resolved_grade_status", teachingAssignmentId],
    // The publication deadline may have passed while the gradebook was closed.
    staleTime: 0,
    enabled: !!teachingAssignmentId,
    queryFn: async (): Promise<{ student_id: string; status: GradeStatusCode; is_manual: boolean }[]> => {
      const { data, error } = await supabase
        .from("resolved_grade_status")
        .select("student_id, status, is_manual")
        .eq("teaching_assignment_id", teachingAssignmentId!);
      if (error) throw error;
      return data;
    },
  });
}

// --------------------------------------------------------- student_pass_fail_scores
// The entire grade for a grading_method='pass_fail' assignment.

export function usePassFailScores(teachingAssignmentId: string | null) {
  return useQuery({
    queryKey: ["student_pass_fail_scores", teachingAssignmentId],
    enabled: !!teachingAssignmentId,
    queryFn: async (): Promise<StudentPassFailScore[]> => {
      const { data, error } = await supabase
        .from("student_pass_fail_scores")
        .select("*")
        .eq("teaching_assignment_id", teachingAssignmentId!);
      if (error) throw error;
      return data;
    },
  });
}

export function useSetPassFailScore() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (draft: {
      teaching_assignment_id: string;
      student_id: string;
      passed: boolean;
      feedback?: string | null;
    }) => {
      const { error } = await supabase
        .from("student_pass_fail_scores")
        .upsert(draft, { onConflict: "teaching_assignment_id,student_id" });
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["student_pass_fail_scores"] }),
  });
}

// -------------------------------------------------------------- score ratio
// teaching_assignments.score_collect_pct/score_exam_pct override — falls
// back to department_settings when unset (see migration 0030 comment: a
// teaching_assignment has no resolvable single curriculum_subjects row to
// sit between the two, since a classroom can mix cohorts/tracks — 0017).

export function useSaveAssignmentScorePct() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (draft: {
      id: string;
      score_collect_pct: number | null;
      score_exam_pct: number | null;
      split_exam_items: boolean;
    }) => {
      const { id, ...patch } = draft;
      const { error } = await supabase.from("teaching_assignments").update(patch).eq("id", id);
      if (error) throw error;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["teaching_assignments"] }),
  });
}

export function resolveScorePct(
  assignment: { score_collect_pct: number | null; score_exam_pct: number | null },
  department: { score_collect_pct: number | null; score_exam_pct: number | null } | null | undefined,
): { collectPct: number; examPct: number } | null {
  if (assignment.score_collect_pct !== null && assignment.score_exam_pct !== null) {
    return { collectPct: assignment.score_collect_pct, examPct: assignment.score_exam_pct };
  }
  if (department?.score_collect_pct != null && department.score_exam_pct != null) {
    return { collectPct: department.score_collect_pct, examPct: department.score_exam_pct };
  }
  return null;
}

// -------------------------------------------------------------- grade computation
// 0-4 band table is app-code-only (grill decision carried over from
// migration 0004) — เกณฑ์ สพฐ. มาตรฐาน.

const GRADE_BANDS: { min: number; grade: number }[] = [
  { min: 80, grade: 4 },
  { min: 75, grade: 3.5 },
  { min: 70, grade: 3 },
  { min: 65, grade: 2.5 },
  { min: 60, grade: 2 },
  { min: 55, grade: 1.5 },
  { min: 50, grade: 1 },
  { min: 0, grade: 0 },
];

export const scoreToGrade = (total: number): number =>
  GRADE_BANDS.find((b) => total >= b.min)?.grade ?? 0;

export type ItemTotals = { score: number; max: number };

export function sumItemScores(
  items: ScoreItem[],
  scores: StudentItemScore[],
  studentId: string,
  kind: ScoreItemKind,
): ItemTotals {
  const kindItems = items.filter((i) => i.kind === kind);
  const itemIds = new Set(kindItems.map((i) => i.id));
  const max = kindItems.reduce((sum, i) => sum + i.max_score, 0);
  const score = scores
    .filter((s) => s.student_id === studentId && itemIds.has(s.score_item_id))
    .reduce((sum, s) => sum + s.score, 0);
  return { score, max };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * The column as the grade sees it, weighted by the kind's ratio (e.g. 70/30) so the two columns always add up to 100
 * whatever the items' max scores sum to. Collect: the student's share of the summed item max. Exam: the mean share per round.
 * Without a ratio (none set on the class or the department) it is the plain sum.
 */
export function weightedItemScores(
  items: ScoreItem[],
  scores: StudentItemScore[],
  studentId: string,
  kind: ScoreItemKind,
  pct: number | null,
): ItemTotals {
  const raw = sumItemScores(items, scores, studentId, kind);
  if (pct === null) return raw;
  if (kind === "exam") {
    // Every exam round weighs the same: mean of score/max over the rounds, whatever each round's max is.
    const rounds = items.filter((i) => i.kind === "exam" && i.max_score > 0);
    const share = rounds.reduce((n, i) => n + (scores.find((x) => x.student_id === studentId && x.score_item_id === i.id)?.score ?? 0) / i.max_score, 0);
    return { score: rounds.length ? round2((share / rounds.length) * pct) : 0, max: pct };
  }
  return { score: raw.max > 0 ? round2((raw.score / raw.max) * pct) : 0, max: pct };
}

/** แบบฝึกหัด as the collect column sees it: `budget` points, filled by the average share over the shown topics. `all` = every practice item (so ใบงาน are the rest), `shown` = the ones that count. */
export type PracticeBudget = { budget: number; all: ReadonlySet<string>; shown: ReadonlySet<string> };

/**
 * The collect column. Without a practice budget it is `weightedItemScores`. With one, the practice items collapse into a single virtual item worth `budget`
 * (score = budget x the mean of score/max over the shown topics, an untried topic counting 0), the other collect items keep their own max, and the sum is
 * scaled into the collect share exactly as before. No shown topic = practice contributes nothing.
 */
export function weightedCollectScores(
  items: ScoreItem[],
  scores: StudentItemScore[],
  studentId: string,
  pct: number | null,
  practice: PracticeBudget | null,
): ItemTotals {
  if (!practice) return weightedItemScores(items, scores, studentId, "collect", pct);
  const rest = sumItemScores(items.filter((i) => !practice.all.has(i.id)), scores, studentId, "collect");
  const shown = items.filter((i) => i.kind === "collect" && practice.shown.has(i.id));
  const share = shown.length === 0 ? 0 : shown.reduce((n, i) => n + (scores.find((x) => x.student_id === studentId && x.score_item_id === i.id)?.score ?? 0) / i.max_score, 0) / shown.length;
  const budget = shown.length === 0 ? 0 : practice.budget;
  const score = rest.score + budget * share;
  const max = rest.max + budget;
  if (pct === null) return { score: round2(score), max: round2(max) };
  return { score: max > 0 ? round2((score / max) * pct) : 0, max: pct };
}

// --------------------------------------------------------- interview items (สอบสัมภาษณ์)
// A teacher creates named items (e.g. "ท่องศัพท์") per assignment, each with a pass/fail per student. Once an item's publish_at has passed,
// a student without a PASSED result for it gets ร in resolved_grade_status. Re-testing overwrites the result.

export function useInterviewItems(teachingAssignmentId: string | null) {
  return useQuery({
    queryKey: ["interview_items", teachingAssignmentId],
    enabled: !!teachingAssignmentId,
    queryFn: async (): Promise<InterviewItem[]> => {
      const { data, error } = await supabase
        .from("interview_items")
        .select("*")
        .eq("teaching_assignment_id", teachingAssignmentId!)
        .order("created_at");
      if (error) throw error;
      return data;
    },
  });
}

export function useCreateInterviewItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (draft: { teaching_assignment_id: string; label: string; publish_at?: string }) => {
      const { data, error } = await supabase.from("interview_items").insert(draft).select("id").single();
      if (error) throw error;
      return data;
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["interview_items"] });
      void qc.invalidateQueries({ queryKey: ["resolved_grade_status"] });
    },
  });
}

export function useUpdateInterviewItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, ...patch }: { id: string; label?: string; publish_at?: string }) => {
      const { error } = await supabase.from("interview_items").update(patch).eq("id", id);
      if (error) throw error;
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["interview_items"] });
      void qc.invalidateQueries({ queryKey: ["resolved_grade_status"] });
    },
  });
}

export function useDeleteInterviewItem() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from("interview_items").delete().eq("id", id);
      if (error) throw error;
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["interview_items"] });
      void qc.invalidateQueries({ queryKey: ["student_interview_results"] });
      void qc.invalidateQueries({ queryKey: ["resolved_grade_status"] });
    },
  });
}

export function useInterviewResults(interviewItemIds: string[]) {
  return useQuery({
    queryKey: ["student_interview_results", interviewItemIds.join(",")],
    enabled: interviewItemIds.length > 0,
    queryFn: async (): Promise<StudentInterviewResult[]> => {
      const { data, error } = await supabase.from("student_interview_results").select("*").in("interview_item_id", interviewItemIds);
      if (error) throw error;
      return data;
    },
  });
}

type InterviewResultDraft = { interview_item_id: string; student_id: string; passed: boolean };

export function useSetInterviewResult() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (draft: InterviewResultDraft | InterviewResultDraft[]) => {
      const { error } = await supabase
        .from("student_interview_results")
        .upsert(draft, { onConflict: "interview_item_id,student_id" });
      if (error) throw error;
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["student_interview_results"] });
      void qc.invalidateQueries({ queryKey: ["resolved_grade_status"] });
    },
  });
}
