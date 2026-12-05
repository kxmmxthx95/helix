import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { PlanLesson, PlanSubject, PlanTopic } from "@/lib/database.types";
import { supabase } from "@/lib/supabase";

// ผังการเรียน — see migration 0088. Everything shares one query-key root so any write refreshes all views.

export type PlanSubjectSummary = PlanSubject & { lessonCount: number; topicCount: number; gradeLevelIds: string[] };

export function usePlanSubjects(departmentId: string | null) {
  return useQuery({
    queryKey: ["plan", "subjects", departmentId],
    enabled: !!departmentId,
    queryFn: async (): Promise<PlanSubjectSummary[]> => {
      const { data, error } = await supabase
        .from("plan_subjects")
        .select("*, plan_lessons(grade_level_id, plan_topics(count))")
        .eq("department_id", departmentId!)
        .order("name");
      if (error) throw error;
      const rows = data as unknown as (PlanSubject & {
        plan_lessons: { grade_level_id: string; plan_topics: { count: number }[] }[];
      })[];
      return rows.map(({ plan_lessons, ...s }) => ({
        ...s,
        lessonCount: plan_lessons.length,
        topicCount: plan_lessons.reduce((n, l) => n + (l.plan_topics[0]?.count ?? 0), 0),
        gradeLevelIds: [...new Set(plan_lessons.map((l) => l.grade_level_id))],
      }));
    },
  });
}

export type PlanTopicNode = PlanTopic;
export type PlanLessonTag = { linkId: string; subject: { id: string; code: string; name_th: string; learning_area_id?: string; suggested_grade_level_id?: string | null } };
export type PlanLessonNode = PlanLesson & { topics: PlanTopicNode[]; tags: PlanLessonTag[] };

/** Every lesson of one subject across all grades, topics nested, in display order. */
export function usePlanOutline(subjectId: string | null) {
  return useQuery({
    queryKey: ["plan", "outline", subjectId],
    enabled: !!subjectId,
    queryFn: async (): Promise<PlanLessonNode[]> => {
      const { data, error } = await supabase
        .from("plan_lessons")
        .select(
          "*, plan_lesson_subjects(id, subjects(id, code, name_th, learning_area_id, suggested_grade_level_id)), plan_topics(*)",
        )
        .eq("subject_id", subjectId!)
        .order("sort_order")
        .order("created_at");
      if (error) throw error;
      type RawLesson = PlanLesson & {
        plan_topics: PlanTopic[];
        plan_lesson_subjects: { id: string; subjects: PlanLessonTag["subject"] | null }[];
      };
      const rows = data as unknown as RawLesson[];
      return rows.map(({ plan_topics, plan_lesson_subjects, ...l }) => ({
        ...l,
        tags: plan_lesson_subjects.flatMap((t) => (t.subjects ? [{ linkId: t.id, subject: t.subjects }] : [])),
        topics: plan_topics.sort((a, b) => a.sort_order - b.sort_order || a.created_at.localeCompare(b.created_at)),
      }));
    },
  });
}

/** Lessons (with topics) explicitly linked to a catalog subject in the ผังการเรียน (plan_lesson_subjects). */
export function useSubjectLinkedLessons(subjectId: string | null) {
  return useQuery({
    queryKey: ["plan", "subject_linked", subjectId],
    enabled: !!subjectId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("plan_lesson_subjects")
        .select("lesson:plan_lessons(id, name, sort_order, plan_topics(id, name, sort_order))")
        .eq("subject_id", subjectId!);
      if (error) throw error;
      type Row = { lesson: { id: string; name: string; sort_order: number; plan_topics: { id: string; name: string; sort_order: number }[] } | null };
      return (data as unknown as Row[])
        .flatMap((r) => (r.lesson ? [r.lesson] : []))
        .sort((a, b) => a.sort_order - b.sort_order)
        .map((l) => ({ id: l.id, name: l.name, topics: [...l.plan_topics].sort((a, b) => a.sort_order - b.sort_order) }))
        .filter((l) => l.topics.length > 0);
    },
  });
}

/** subject id → ids of the ผังการเรียน lessons linked to it (plan_lesson_subjects); used to merge subjects that share a plan. */
export function usePlanLessonLinks(subjectIds: string[]) {
  const key = [...new Set(subjectIds)].sort();
  return useQuery({
    queryKey: ["plan", "lesson_links", key],
    enabled: key.length > 0,
    queryFn: async (): Promise<Map<string, Set<string>>> => {
      const { data, error } = await supabase.from("plan_lesson_subjects").select("subject_id, lesson_id").in("subject_id", key);
      if (error) throw error;
      const map = new Map<string, Set<string>>();
      for (const r of data) map.set(r.subject_id, (map.get(r.subject_id) ?? new Set()).add(r.lesson_id));
      return map;
    },
  });
}

/** Lessons (with topics) linked to any of the subjects, each tagged with the subjects it is linked to. */
export function useSubjectsLinkedLessons(subjectIds: string[]) {
  const key = [...new Set(subjectIds)].sort();
  return useQuery({
    queryKey: ["plan", "subjects_linked", key],
    enabled: key.length > 0,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("plan_lesson_subjects")
        .select("subject_id, lesson:plan_lessons(id, name, sort_order, plan_topics(id, name, sort_order))")
        .in("subject_id", key);
      if (error) throw error;
      type Lesson = { id: string; name: string; sort_order: number; plan_topics: { id: string; name: string; sort_order: number }[] };
      const byLesson = new Map<string, { id: string; name: string; sort_order: number; topics: Lesson["plan_topics"]; subjectIds: string[] }>();
      for (const r of data as unknown as { subject_id: string; lesson: Lesson | null }[]) {
        if (!r.lesson) continue;
        const l = byLesson.get(r.lesson.id) ?? { id: r.lesson.id, name: r.lesson.name, sort_order: r.lesson.sort_order, topics: [...r.lesson.plan_topics].sort((a, b) => a.sort_order - b.sort_order), subjectIds: [] };
        l.subjectIds.push(r.subject_id);
        byLesson.set(r.lesson.id, l);
      }
      return [...byLesson.values()].filter((l) => l.topics.length > 0).sort((a, b) => a.sort_order - b.sort_order);
    },
  });
}

function useWrite<V>(fn: (v: V) => PromiseLike<{ error: Error | null }>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: V) => {
      const { error } = await fn(v);
      if (error) {
        // 0173: practice_sets.topic_id is on delete restrict — a topic/lesson/subject with แบบฝึกหัด can't go.
        if ((error as { code?: string }).code === "23503" && error.message.includes("practice_sets"))
          throw new Error("ลบไม่ได้ มีแบบฝึกหัดผูกกับหัวข้อนี้อยู่");
        throw error;
      }
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["plan"] }),
  });
}

export const useCreatePlanSubject = () =>
  useWrite((v: { department_id: string; name: string }) => supabase.from("plan_subjects").insert(v));
export const useRenamePlanSubject = () =>
  useWrite((v: { id: string; name: string }) => supabase.from("plan_subjects").update({ name: v.name }).eq("id", v.id));
export const useStylePlanSubject = () =>
  useWrite((v: { id: string; color: string | null; icon: string | null }) =>
    supabase.from("plan_subjects").update({ color: v.color, icon: v.icon }).eq("id", v.id),
  );
export const useDeletePlanSubject = () =>
  useWrite((id: string) => supabase.from("plan_subjects").delete().eq("id", id));

export const useCreatePlanLesson = () =>
  useWrite((v: { subject_id: string; grade_level_id: string; name: string; sort_order: number }) =>
    supabase.from("plan_lessons").insert(v),
  );
export const useRenamePlanLesson = () =>
  useWrite((v: { id: string; name: string }) => supabase.from("plan_lessons").update({ name: v.name }).eq("id", v.id));
export const useDeletePlanLesson = () =>
  useWrite((id: string) => supabase.from("plan_lessons").delete().eq("id", id));

export const useCreatePlanTopic = () =>
  useWrite((v: { lesson_id: string; name: string; sort_order: number }) => supabase.from("plan_topics").insert(v));
export const useRenamePlanTopic = () =>
  useWrite((v: { id: string; name: string }) => supabase.from("plan_topics").update({ name: v.name }).eq("id", v.id));
export const useReorderPlanTopics = () =>
  useWrite(async (ids: string[]) => {
    const rs = await Promise.all(ids.map((id, i) => supabase.from("plan_topics").update({ sort_order: i }).eq("id", id)));
    return { error: rs.find((r) => r.error)?.error ?? null };
  });
export const useDeletePlanTopic = () =>
  useWrite((id: string) => supabase.from("plan_topics").delete().eq("id", id));

/** Copy a lesson (name + topics, in order) to other grades of the same subject; tags and linked files stay behind. */
export function useCopyPlanLesson() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: {
      subjectId: string;
      lessonName: string;
      topicNames: string[];
      targets: { gradeLevelId: string; sortOrder: number }[];
    }): Promise<{ done: string[]; failed: string[] }> => {
      const done: string[] = [];
      const failed: string[] = [];
      for (const t of v.targets) {
        const { data: lesson, error } = await supabase
          .from("plan_lessons")
          .insert({ subject_id: v.subjectId, grade_level_id: t.gradeLevelId, name: v.lessonName, sort_order: t.sortOrder })
          .select("id")
          .single();
        if (error) {
          failed.push(t.gradeLevelId);
          continue;
        }
        const { error: topicErr } = v.topicNames.length
          ? await supabase.from("plan_topics").insert(v.topicNames.map((name, i) => ({ lesson_id: lesson.id, name, sort_order: i })))
          : { error: null };
        if (topicErr) {
          // No transaction here: drop the half-copied lesson so the grade is left as it was.
          await supabase.from("plan_lessons").delete().eq("id", lesson.id);
          failed.push(t.gradeLevelId);
        } else done.push(t.gradeLevelId);
      }
      return { done, failed };
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["plan"] }),
  });
}

// ------------------------------------------------------------------- import

export type PlanImportEntry = { subject: string; gradeLevelId: string; lesson: string; topic: string | null };
export type PlanImportOutcome = { subjects: number; lessons: number; topics: number };

/**
 * CSV import: finds or creates each วิชา / บทเรียน, then adds the หัวข้อ — existing ones (same name)
 * are left alone, new ones are appended after what is already there, in file order.
 */
export function useImportPlan(departmentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (entries: PlanImportEntry[]): Promise<PlanImportOutcome> => {
      const out: PlanImportOutcome = { subjects: 0, lessons: 0, topics: 0 };
      if (entries.length === 0) return out;

      const { data: subjectRows, error: se } = await supabase
        .from("plan_subjects")
        .select("id, name")
        .eq("department_id", departmentId);
      if (se) throw se;
      const subjectId = new Map(subjectRows.map((s) => [s.name, s.id]));
      const newSubjects = [...new Set(entries.map((e) => e.subject))].filter((n) => !subjectId.has(n));
      if (newSubjects.length > 0) {
        const { data, error } = await supabase
          .from("plan_subjects")
          .insert(newSubjects.map((name) => ({ department_id: departmentId, name })))
          .select("id, name");
        if (error) throw error;
        for (const s of data) subjectId.set(s.name, s.id);
        out.subjects = data.length;
      }

      const { data: lessonRows, error: le } = await supabase
        .from("plan_lessons")
        .select("id, subject_id, grade_level_id, name")
        .in("subject_id", [...subjectId.values()]);
      if (le) throw le;
      const lessonKey = (sid: string, gid: string, name: string) => `${sid}|${gid}|${name}`;
      const scopeKey = (sid: string, gid: string) => `${sid}|${gid}`;
      const lessonId = new Map(lessonRows.map((l) => [lessonKey(l.subject_id, l.grade_level_id, l.name), l.id]));
      const scopeCount = new Map<string, number>();
      for (const l of lessonRows) {
        const k = scopeKey(l.subject_id, l.grade_level_id);
        scopeCount.set(k, (scopeCount.get(k) ?? 0) + 1);
      }
      const newLessons: { subject_id: string; grade_level_id: string; name: string; sort_order: number }[] = [];
      for (const e of entries) {
        const sid = subjectId.get(e.subject)!;
        const k = lessonKey(sid, e.gradeLevelId, e.lesson);
        if (lessonId.has(k) || newLessons.some((l) => lessonKey(l.subject_id, l.grade_level_id, l.name) === k)) continue;
        const sk = scopeKey(sid, e.gradeLevelId);
        const n = scopeCount.get(sk) ?? 0;
        scopeCount.set(sk, n + 1);
        newLessons.push({ subject_id: sid, grade_level_id: e.gradeLevelId, name: e.lesson, sort_order: n });
      }
      if (newLessons.length > 0) {
        const { data, error } = await supabase.from("plan_lessons").insert(newLessons).select("id, subject_id, grade_level_id, name");
        if (error) throw error;
        for (const l of data) lessonId.set(lessonKey(l.subject_id, l.grade_level_id, l.name), l.id);
        out.lessons = data.length;
      }

      const wanted = entries.filter((e) => e.topic);
      if (wanted.length > 0) {
        const { data: topicRows, error: te } = await supabase
          .from("plan_topics")
          .select("lesson_id, name")
          .in("lesson_id", [...lessonId.values()]);
        if (te) throw te;
        const topicKey = (lid: string, name: string) => `${lid}|${name}`;
        const have = new Set(topicRows.map((t) => topicKey(t.lesson_id, t.name)));
        const topicCount = new Map<string, number>();
        for (const t of topicRows) topicCount.set(t.lesson_id, (topicCount.get(t.lesson_id) ?? 0) + 1);
        const newTopics: { lesson_id: string; name: string; sort_order: number }[] = [];
        for (const e of wanted) {
          const lid = lessonId.get(lessonKey(subjectId.get(e.subject)!, e.gradeLevelId, e.lesson))!;
          const k = topicKey(lid, e.topic!);
          if (have.has(k)) continue;
          have.add(k);
          const n = topicCount.get(lid) ?? 0;
          topicCount.set(lid, n + 1);
          newTopics.push({ lesson_id: lid, name: e.topic!, sort_order: n });
        }
        if (newTopics.length > 0) {
          const { error } = await supabase.from("plan_topics").insert(newTopics);
          if (error) throw error;
        }
        out.topics = newTopics.length;
      }
      return out;
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["plan"] }),
  });
}

export const useTagPlanLesson = () =>
  useWrite((v: { lesson_id: string; subject_id: string }) => supabase.from("plan_lesson_subjects").insert(v));
export const useUntagPlanLesson = () =>
  useWrite((linkId: string) => supabase.from("plan_lesson_subjects").delete().eq("id", linkId));
