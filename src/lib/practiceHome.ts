import type { PracticeSet, Subject } from "@/lib/database.types";

// Queries behind the student แบบฝึกหัด page (PracticeHome). Kept apart from usePractice.ts (which needs the app's client) so a worker test can run them
// through the real client against the API engine.

/** `batch` takes un-awaited select builders and answers them all from one request (supabase.ts selectBatch; db.batch in tests). */
export type HomeClient = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the select strings below are the contract; results are cast to the row types written next to them
  from: (table: string) => any;
  batch: (queries: PromiseLike<unknown>[]) => Promise<{ data: unknown; error: { message: string } | null }[]>;
};

/** Topics by id — resolves a practice_set's displayed name (its topic's name) and its ผังการเรียน subject (for grouping topic-only sets) without a per-set query. */
export type PracticeTopicInfo = { id: string; name: string; planSubjectId: string; planSubjectName: string; taggedSubjectIds: string[]; order: [number, number]; lessonId: string; lessonName: string };

/** A plan_topics row with its lesson, as both the by-id lookup and the student home's sets query select it. */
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

/** The subject columns the page uses (card, banner, cover URL, grouping): about half the bytes of `subjects(*)` in the room response. */
export type PracticeSubject = Pick<Subject, "id" | "code" | "name_th" | "learning_area_id" | "cover_path" | "cover_focus_x" | "cover_focus_y" | "updated_at">;
const SUBJECT_COLUMNS = "id, code, name_th, learning_area_id, cover_path, cover_focus_x, cover_focus_y, updated_at";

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

/**
 * Everything the student แบบฝึกหัด page shows, from ONE request (one D1 call):
 *  - the room: newest enrollment -> its classroom -> this year's teaching assignments -> their subjects;
 *  - every teacher-curated set the caller may read, with its topic (+ lesson) and question count embedded. RLS does the narrowing the old
 *    `subject_id in (...) or is null` filter did; a parent with several children still gets their other children's sets, so the page filters by
 *    the chosen child's subjects;
 *  - the sets the student has submitted.
 * Each query still runs under its own table's row-level security.
 */
export async function fetchPracticeHome(client: HomeClient, studentId: string): Promise<PracticeHome> {
  const [room, sets, tried] = await client.batch([
    client.from("student_classroom_enrollments")
      .select(`classroom_id, academic_year, classrooms(teaching_assignments(academic_year, subject_id, plan_group_id, subjects(${SUBJECT_COLUMNS})))`)
      .eq("student_id", studentId)
      .order("created_at", { ascending: false })
      .limit(1),
    client.from("practice_sets")
      .select(`*, practice_set_questions(count), topic:plan_topics(${TOPIC_COLUMNS})`)
      .eq("is_teacher_curated", true)
      .order("created_at", { ascending: false }),
    client.from("practice_attempts").select("set_id").eq("student_id", studentId).eq("status", "submitted"),
  ]);
  for (const r of [room!, sets!, tried!]) if (r.error) throw new Error(r.error.message);

  type RoomRow = { classroom_id: string; academic_year: number; classrooms: { teaching_assignments: { academic_year: number; subject_id: string; plan_group_id: string | null; subjects: PracticeSubject | null }[] } | null };
  const row = (room!.data as RoomRow[])[0];
  const mine = (row?.classrooms?.teaching_assignments ?? []).filter((a) => a.academic_year === row!.academic_year);

  type SetRow = PracticeSet & { practice_set_questions: { count: number }[]; topic: TopicRow | null };
  const outSets: PracticeSet[] = [];
  const topics = new Map<string, PracticeTopicInfo>();
  const qCounts = new Map<string, { setId: string; count: number }>();
  for (const { practice_set_questions, topic, ...set } of sets!.data as SetRow[]) {
    outSets.push(set as PracticeSet);
    if (topic) topics.set(topic.id, toTopicInfo(topic));
    if (set.topic_id) qCounts.set(set.topic_id, { setId: set.id, count: practice_set_questions[0]?.count ?? 0 });
  }

  return {
    classroom: row ? { classroomId: row.classroom_id, academicYear: row.academic_year } : null,
    subjects: [...new Map(mine.flatMap((a) => (a.subjects ? [[a.subject_id, a.subjects] as const] : []))).values()],
    links: new Map(mine.flatMap((a) => (a.plan_group_id ? [[a.subject_id, a.plan_group_id] as const] : []))),
    sets: outSets,
    topics: [...topics.values()],
    qCounts,
    tried: new Set((tried!.data as { set_id: string }[]).map((r) => r.set_id)),
  };
}
