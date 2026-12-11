import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, PracticeSet, Subject } from "@/lib/database.types";

// Queries behind the student แบบฝึกหัด page (PracticeHome). Kept apart from usePractice.ts (which needs the app's client) so a worker test can run them
// through the real client against the API engine.

type Client = Pick<SupabaseClient<Database>, "from">;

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

/**
 * The student's current room in ONE request: newest enrollment -> its classroom -> this year's teaching assignments -> their subjects.
 * Replaces four chained queries (classroom, subjects taught, subject links, subject rows) so the page's data no longer waterfalls.
 */
export async function fetchPracticeRoom(client: Client, studentId: string): Promise<{ classroom: { classroomId: string; academicYear: number } | null; subjects: Subject[]; links: Map<string, string> }> {
  const { data, error } = await client
    .from("student_classroom_enrollments")
    .select("classroom_id, academic_year, classrooms(teaching_assignments(academic_year, subject_id, plan_group_id, subjects(*)))")
    .eq("student_id", studentId)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) throw error;
  type Row = { classroom_id: string; academic_year: number; classrooms: { teaching_assignments: { academic_year: number; subject_id: string; plan_group_id: string | null; subjects: Subject | null }[] } | null };
  const row = (data as unknown as Row[])[0];
  if (!row) return { classroom: null, subjects: [], links: new Map() };
  const mine = (row.classrooms?.teaching_assignments ?? []).filter((a) => a.academic_year === row.academic_year);
  return {
    classroom: { classroomId: row.classroom_id, academicYear: row.academic_year },
    subjects: [...new Map(mine.flatMap((a) => (a.subjects ? [[a.subject_id, a.subjects] as const] : []))).values()],
    links: new Map(mine.flatMap((a) => (a.plan_group_id ? [[a.subject_id, a.plan_group_id] as const] : []))),
  };
}

/**
 * Every teacher-curated set the caller may read, with each set's topic (+ lesson) and question count embedded: one request instead of sets ->
 * topics -> counts. RLS does the narrowing the old `subject_id in (...) or is null` filter did; a parent with several children still gets
 * their other children's sets, so the page filters by the chosen child's subjects.
 */
export async function fetchPracticeHomeSets(client: Client): Promise<{ sets: PracticeSet[]; topics: PracticeTopicInfo[]; qCounts: Map<string, { setId: string; count: number }> }> {
  const { data, error } = await client
    .from("practice_sets")
    .select(`*, practice_set_questions(count), topic:plan_topics(${TOPIC_COLUMNS})`)
    .eq("is_teacher_curated", true)
    .order("created_at", { ascending: false });
  if (error) throw error;
  type Row = PracticeSet & { practice_set_questions: { count: number }[]; topic: TopicRow | null };
  const sets: PracticeSet[] = [];
  const topics = new Map<string, PracticeTopicInfo>();
  const qCounts = new Map<string, { setId: string; count: number }>();
  for (const { practice_set_questions, topic, ...set } of data as unknown as Row[]) {
    sets.push(set as PracticeSet);
    if (topic) topics.set(topic.id, toTopicInfo(topic));
    if (set.topic_id) qCounts.set(set.topic_id, { setId: set.id, count: practice_set_questions[0]?.count ?? 0 });
  }
  return { sets, topics: [...topics.values()], qCounts };
}
