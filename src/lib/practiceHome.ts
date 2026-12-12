import type { PracticeScoreMine, PracticeSet, Subject } from "@/lib/database.types";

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

/** The columns of a set the page uses; the worker sends only these. */
export type PracticeHomeSet = Pick<PracticeSet, "id" | "subject_id" | "topic_id" | "title" | "practice_draw_count">;

export type PracticeHome = {
  classroom: { classroomId: string; academicYear: number } | null;
  subjects: PracticeSubject[];
  /** subject_id -> รวมแผน group (plan_group_id) among the room's subjects */
  links: Map<string, string>;
  sets: PracticeHomeSet[];
  topics: PracticeTopicInfo[];
  /** topic_id -> its teacher-curated set and question count */
  qCounts: Map<string, { setId: string; count: number }>;
  /** sets the student has submitted at least once, in any mode */
  tried: Set<string>;
  /** the student's เก็บคะแนน configs (practice_score_mine), and the lessons / topics their room hides */
  score: PracticeScoreMine[];
  hiddenLessons: Set<string>;
  hiddenTopics: Set<string>;
};

/** What practice_home (worker/src/rpc/practice-home.ts) returns; its comment says how the visibility is decided. */
type HomeRpc = {
  classroom: PracticeHome["classroom"];
  subjects: PracticeSubject[];
  links: { subject_id: string; plan_group_id: string }[];
  sets: (PracticeHomeSet & { question_count: number })[];
  topics: { id: string; name: string; sort_order: number; lesson_id: string }[];
  lessons: { id: string; name: string; sort_order: number; subject_id: string; tagged_subject_ids: string[] }[];
  tried: string[];
  score: PracticeScoreMine[];
  hiddenLessons: string[];
  hiddenTopics: string[];
};

/**
 * Everything the student แบบฝึกหัด page shows, from ONE request (one D1 call): the room with its subjects, the sets the room studies with their
 * topic and question count, the sets already submitted, the student's เก็บคะแนน configs and what their room hides. For a student pass their own id;
 * a parent passes the chosen child's (and gets no scores or hidden lists, as before). The page still keeps only the chosen child's subjects' sets.
 */
export async function fetchPracticeHome(client: HomeClient, studentId: string): Promise<PracticeHome> {
  const { data, error } = await client.rpc("practice_home", { p_student_id: studentId });
  if (error) throw new Error(error.message);
  const h = data as HomeRpc;
  const lessons = new Map(h.lessons.map((l) => [l.id, l]));
  const qCounts = new Map<string, { setId: string; count: number }>();
  for (const { id, topic_id, question_count } of h.sets) if (topic_id) qCounts.set(topic_id, { setId: id, count: question_count });
  return {
    classroom: h.classroom,
    subjects: h.subjects,
    links: new Map(h.links.map((l) => [l.subject_id, l.plan_group_id])),
    sets: h.sets.map(({ question_count: _count, ...set }) => set),
    topics: h.topics.map((t) => {
      const l = lessons.get(t.lesson_id)!;
      // a student cannot read plan_subjects (teachers only), so its name has always been "—" here
      return { id: t.id, name: t.name, lessonId: l.id, lessonName: l.name, planSubjectId: l.subject_id, planSubjectName: "—", order: [l.sort_order, t.sort_order], taggedSubjectIds: l.tagged_subject_ids };
    }),
    qCounts,
    tried: new Set(h.tried),
    score: h.score,
    hiddenLessons: new Set(h.hiddenLessons),
    hiddenTopics: new Set(h.hiddenTopics),
  };
}
