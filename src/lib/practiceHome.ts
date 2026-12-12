import type { PracticeSet, Subject } from "@/lib/database.types";

// The data call behind the student แบบฝึกหัด page (PracticeHome). Kept apart from usePractice.ts (which needs the app's client) so a worker test can run it
// through the real client against the worker.

/** The page's one call: the worker's practice_home function. */
export type HomeClient = {
  rpc: (name: string, args: Record<string, unknown>) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
};

/** Topics by id — resolves a practice_set's displayed name (its topic's name) and its ผังการเรียน subject (for grouping topic-only sets) without a per-set query. */
export type PracticeTopicInfo = { id: string; name: string; planSubjectId: string; planSubjectName: string; taggedSubjectIds: string[]; order: [number, number]; lessonId: string; lessonName: string };

/** A plan_topics row with its lesson, as the by-id lookup selects it. */
export type TopicRow = { id: string; name: string; sort_order: number; plan_lessons: { id: string; name: string; sort_order: number; subject_id: string; plan_subjects: { name: string } | null; plan_lesson_subjects: { subject_id: string }[] } | null };
export const TOPIC_COLUMNS = "id,name,sort_order,plan_lessons(id,name,sort_order,subject_id,plan_subjects(name),plan_lesson_subjects(subject_id))";
export const toTopicInfo = (t: TopicRow): PracticeTopicInfo => ({
  id: t.id,
  name: t.name,
  lessonId: t.plan_lessons?.id ?? "",
  lessonName: t.plan_lessons?.name ?? "",
  planSubjectId: t.plan_lessons?.subject_id ?? "",
  planSubjectName: t.plan_lessons?.plan_subjects?.name ?? "—",
  order: [t.plan_lessons?.sort_order ?? 0, t.sort_order],
  taggedSubjectIds: t.plan_lessons?.plan_lesson_subjects.map((x) => x.subject_id) ?? [],
});

/** The subject columns the page uses (card, banner, cover URL, grouping). */
export type PracticeSubject = Pick<Subject, "id" | "code" | "name_th" | "learning_area_id" | "cover_path" | "cover_focus_x" | "cover_focus_y" | "updated_at">;

export type PracticeHome = {
  classroom: { classroomId: string; academicYear: number } | null;
  subjects: PracticeSubject[];
  /** subject_id -> รวมแผน group (plan_group_id) among the room's subjects */
  links: Map<string, string>;
  sets: PracticeSet[];
  topics: PracticeTopicInfo[];
  /** topic_id -> its teacher-curated set and question count */
  qCounts: Map<string, { setId: string; count: number }>;
  /** sets the student has submitted at least once, in any mode */
  tried: Set<string>;
};

/** What practice_home (worker/src/rpc/practice-home.ts) returns; its comment says how the visibility is decided. */
type HomeRpc = {
  classroom: { classroomId: string; academicYear: number } | null;
  subjects: PracticeSubject[];
  links: { subject_id: string; plan_group_id: string }[];
  sets: (PracticeSet & { question_count: number; topic: { id: string; name: string; sort_order: number; lesson: { id: string; name: string; sort_order: number; subject_id: string; tagged_subject_ids: string[] } } | null })[];
  tried: string[];
};

/**
 * Everything the student แบบฝึกหัด page shows, from ONE request (one D1 call): the room with its subjects, the sets the room studies with their
 * topic and question count, and the sets already submitted. For a student pass their own id; a parent passes the chosen child's.
 * The page still keeps only the chosen child's subjects' sets (and topic-only sets), as before.
 */
export async function fetchPracticeHome(client: HomeClient, studentId: string): Promise<PracticeHome> {
  const { data, error } = await client.rpc("practice_home", { p_student_id: studentId });
  if (error) throw new Error(error.message);
  const h = data as HomeRpc;
  const sets: PracticeSet[] = [];
  const topics: PracticeTopicInfo[] = [];
  const qCounts = new Map<string, { setId: string; count: number }>();
  for (const { question_count, topic, ...set } of h.sets) {
    sets.push(set as PracticeSet);
    if (topic) {
      // a student cannot read plan_subjects (teachers only), so its name has always been "—" here
      topics.push({ id: topic.id, name: topic.name, lessonId: topic.lesson.id, lessonName: topic.lesson.name, planSubjectId: topic.lesson.subject_id, planSubjectName: "—", order: [topic.lesson.sort_order, topic.sort_order], taggedSubjectIds: topic.lesson.tagged_subject_ids });
    }
    if (set.topic_id) qCounts.set(set.topic_id, { setId: set.id, count: question_count });
  }
  return { classroom: h.classroom, subjects: h.subjects, links: new Map(h.links.map((l) => [l.subject_id, l.plan_group_id])), sets, topics, qCounts, tried: new Set(h.tried) };
}
