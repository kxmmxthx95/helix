import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SportsAthlete, SportsColor, SportsColorMember, SportsDay, SportsEvent } from "@/lib/database.types";
import { studentAvatarUrl } from "@/hooks/useAvatar";
import { gradeShortLabel } from "@/lib/gradeLevels";
import { latestPerStudent, thaiSportsError, type ShrinkPlan, type SportsStudent } from "@/lib/sportsDay";
import { supabase } from "@/lib/supabase";

// กีฬาสี (worker migration 0004). The hard rules are DB triggers; these hooks only move rows.

const PAGE = 1000;
const CHUNK = 200;

/** The API caps a response at 1000 rows; page until a short page comes back. `build` must order by a unique key. */
async function fetchAll<T>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build(from, from + PAGE - 1);
    if (error) throw error;
    const rows = data as T[];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}
const chunks = <T,>(xs: T[]) => Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) => xs.slice(i * CHUNK, (i + 1) * CHUNK));
const fail = (error: unknown) => {
  const message = error instanceof Error ? error.message : ((error as { message?: string })?.message ?? "บันทึกไม่สำเร็จ");
  throw new Error(thaiSportsError(message));
};

export function useSportsDays(departmentId: string | null) {
  return useQuery({
    queryKey: ["sports", "days", departmentId],
    enabled: !!departmentId,
    queryFn: async (): Promise<SportsDay[]> => {
      const { data, error } = await supabase.from("sports_days").select("*").eq("department_id", departmentId!).order("academic_year", { ascending: false }).order("created_at", { ascending: false });
      if (error) throw error;
      return data as SportsDay[];
    },
  });
}

export type SportsEventRow = SportsEvent & { gradeLevelIds: string[] };

export type SportsDayData = { colors: SportsColor[]; members: SportsColorMember[]; events: SportsEventRow[]; athletes: SportsAthlete[] };

export function useSportsDayData(dayId: string | null) {
  return useQuery({
    queryKey: ["sports", "data", dayId],
    enabled: !!dayId,
    queryFn: async (): Promise<SportsDayData> => {
      const [colors, members, events, athletes] = await Promise.all([
        supabase.from("sports_colors").select("*").eq("sports_day_id", dayId!).order("created_at").order("id"),
        fetchAll<SportsColorMember>((a, b) => supabase.from("sports_color_members").select("*").eq("sports_day_id", dayId!).order("student_id").range(a, b)),
        supabase.from("sports_events").select("*, grade_levels:sports_event_grade_levels(grade_level_id)").eq("sports_day_id", dayId!).order("name").order("id"),
        fetchAll<SportsAthlete>((a, b) => supabase.from("sports_athletes").select("*, event:sports_events!inner(sports_day_id)").eq("event.sports_day_id", dayId!).order("id").range(a, b)),
      ]);
      if (colors.error) throw colors.error;
      if (events.error) throw events.error;
      return {
        colors: colors.data as SportsColor[],
        members,
        events: (events.data as unknown as (SportsEvent & { grade_levels: { grade_level_id: string }[] })[]).map(({ grade_levels, ...e }) => ({ ...e, gradeLevelIds: grade_levels.map((g) => g.grade_level_id) })),
        athletes,
      };
    },
  });
}

type EnrollmentRow = {
  student_id: string;
  created_at: string;
  classroom: { id: string; name: string; grade_level_id: string; grade_level: { code: string; sort_order: number } };
  student: { student_code: string; prefix: string | null; first_name: string; last_name: string; avatar_path: string | null; updated_at: string };
};
/** `room` is the label teachers know (ม.4/1); `roomOrder` sorts rooms by grade, then room number. */
export type SportsRosterStudent = SportsStudent & { code: string; name: string; avatar: string | null; room: string; gradeCode: string; roomOrder: [number, string] };

/** Studying students of a department with their room that academic year (a student with two enrollment rows counts once, the latest). */
export function useSportsStudents(departmentId: string | null, academicYear: number | null) {
  return useQuery({
    queryKey: ["sports", "students", departmentId, academicYear],
    enabled: !!departmentId && academicYear != null,
    staleTime: 60_000,
    queryFn: async (): Promise<SportsRosterStudent[]> => {
      const rows = await fetchAll<EnrollmentRow>((a, b) =>
        supabase
          .from("student_classroom_enrollments")
          .select("student_id, created_at, classroom:classrooms(id, name, grade_level_id, grade_level:grade_levels(code, sort_order)), student:students!inner(student_code, prefix, first_name, last_name, avatar_path, updated_at)")
          .eq("academic_year", academicYear!)
          .eq("student.department_id", departmentId!)
          .eq("student.status", "studying")
          .order("student_id")
          .order("created_at")
          .range(a, b),
      );
      return latestPerStudent(rows)
        .map((r): SportsRosterStudent => ({
          id: r.student_id,
          prefix: r.student.prefix,
          classroomId: r.classroom.id,
          gradeLevelId: r.classroom.grade_level_id,
          code: r.student.student_code,
          name: `${r.student.prefix ?? ""}${r.student.first_name} ${r.student.last_name}`.trim(),
          avatar: studentAvatarUrl(r.student),
          room: `${gradeShortLabel(r.classroom.grade_level.code)}/${r.classroom.name}`,
          gradeCode: r.classroom.grade_level.code,
          roomOrder: [r.classroom.grade_level.sort_order, r.classroom.name],
        }))
        .sort((a, b) => compareRooms(a, b) || a.code.localeCompare(b.code, "th", { numeric: true }));
    },
  });
}

export const compareRooms = (a: Pick<SportsRosterStudent, "roomOrder">, b: Pick<SportsRosterStudent, "roomOrder">) =>
  a.roomOrder[0] - b.roomOrder[0] || a.roomOrder[1].localeCompare(b.roomOrder[1], "th", { numeric: true });

function useSportsMutation<V, R = void>(fn: (v: V) => Promise<R>) {
  const qc = useQueryClient();
  return useMutation({ mutationFn: fn, onSettled: () => void qc.invalidateQueries({ queryKey: ["sports"] }) });
}

/** New day; with `copyColorsFrom` the color names/hex of that day are copied (never the students). */
export const useCreateSportsDay = () =>
  useSportsMutation(async (v: { departmentId: string; academicYear: number; name: string; eventDate: string | null; copyColorsFrom?: string }) => {
    const { data, error } = await supabase.from("sports_days").insert({ department_id: v.departmentId, academic_year: v.academicYear, name: v.name.trim(), event_date: v.eventDate }).select("id").single();
    if (error) return fail(error);
    const id = data.id as string;
    if (v.copyColorsFrom) {
      const { data: src, error: e1 } = await supabase.from("sports_colors").select("name, hex").eq("sports_day_id", v.copyColorsFrom).order("created_at").order("id");
      if (e1) return fail(e1);
      if (src.length) {
        const { error: e2 } = await supabase.from("sports_colors").insert((src as { name: string; hex: string }[]).map((c) => ({ sports_day_id: id, name: c.name, hex: c.hex })));
        if (e2) return fail(e2);
      }
    }
    return id;
  });

export const useDeleteSportsDay = () =>
  useSportsMutation(async (id: string) => {
    const { error } = await supabase.from("sports_days").delete().eq("id", id);
    if (error) fail(error);
  });

export const useSaveSportsColor = () =>
  useSportsMutation(async (v: { id?: string; dayId: string; name: string; hex: string }) => {
    const row = { name: v.name.trim(), hex: v.hex };
    const { error } = v.id ? await supabase.from("sports_colors").update(row).eq("id", v.id) : await supabase.from("sports_colors").insert({ ...row, sports_day_id: v.dayId });
    if (error) fail((error as { code?: string }).code === "23505" ? new Error("มีสีชื่อนี้อยู่แล้ว") : error);
  });

export const useDeleteSportsColor = () =>
  useSportsMutation(async (id: string) => {
    const { error } = await supabase.from("sports_colors").delete().eq("id", id);
    if (error) fail((error as { code?: string }).code === "23503" ? new Error("ลบไม่ได้ — ยังมีนักเรียนอยู่ในสีนี้ ย้ายออกก่อน") : error);
  });

/** Put students into colors (studentId -> colorId): new ones are inserted, existing ones moved. */
export const useAssignColors = () =>
  useSportsMutation(async (v: { dayId: string; assign: Map<string, string>; existing: Set<string> }) => {
    const fresh = [...v.assign].filter(([s]) => !v.existing.has(s));
    for (const part of chunks(fresh)) {
      const { error } = await supabase.from("sports_color_members").insert(part.map(([student_id, color_id]) => ({ sports_day_id: v.dayId, student_id, color_id })));
      if (error) fail(error);
    }
    const byColor = new Map<string, string[]>();
    for (const [s, c] of v.assign) if (v.existing.has(s)) byColor.set(c, [...(byColor.get(c) ?? []), s]);
    for (const [color_id, ids] of byColor) {
      for (const part of chunks(ids)) {
        const { error } = await supabase.from("sports_color_members").update({ color_id }).eq("sports_day_id", v.dayId).in("student_id", part);
        if (error) fail(error);
      }
    }
  });

export const useRemoveFromColors = () =>
  useSportsMutation(async (v: { dayId: string; studentIds: string[] }) => {
    for (const part of chunks(v.studentIds)) {
      const { error } = await supabase.from("sports_color_members").delete().eq("sports_day_id", v.dayId).in("student_id", part);
      if (error) fail(error);
    }
  });

export type SportsEventDraft = Pick<SportsEvent, "name" | "gender" | "kind" | "team_size" | "quota"> & { gradeLevelIds: string[] };

/** `plan` (from planEventShrink) is carried out first, so the event's new, smaller shape never meets an athlete that no longer fits. Not atomic: a failure midway leaves a state that is valid under the old shape. */
export const useSaveSportsEvent = () =>
  useSportsMutation(async (v: { id?: string; dayId: string; draft: SportsEventDraft; plan?: ShrinkPlan }) => {
    const { gradeLevelIds, ...row } = v.draft;
    const body = { ...row, name: row.name.trim() };
    let id = v.id;
    for (const m of v.plan?.moves ?? []) {
      const { error } = await supabase.from("sports_athletes").update({ team_no: m.to }).eq("id", m.id);
      if (error) return fail(error);
    }
    for (const part of chunks((v.plan?.removes ?? []).map((r) => r.id))) {
      const { error } = await supabase.from("sports_athletes").delete().in("id", part);
      if (error) return fail(error);
    }
    if (id) {
      const { error } = await supabase.from("sports_events").update(body).eq("id", id);
      if (error) return fail(error);
      const { error: e2 } = await supabase.from("sports_event_grade_levels").delete().eq("event_id", id);
      if (e2) return fail(e2);
    } else {
      const { data, error } = await supabase.from("sports_events").insert({ ...body, sports_day_id: v.dayId }).select("id").single();
      if (error) return fail(error);
      id = data.id as string;
    }
    if (gradeLevelIds.length) {
      const { error } = await supabase.from("sports_event_grade_levels").insert(gradeLevelIds.map((grade_level_id) => ({ event_id: id!, grade_level_id })));
      if (error) fail(error);
    }
  });

export const useDeleteSportsEvent = () =>
  useSportsMutation(async (id: string) => {
    const { error } = await supabase.from("sports_events").delete().eq("id", id);
    if (error) fail(error);
  });

export const useAddAthlete = () =>
  useSportsMutation(async (v: { eventId: string; studentId: string; teamNo: number }) => {
    const { error } = await supabase.from("sports_athletes").insert({ event_id: v.eventId, student_id: v.studentId, team_no: v.teamNo });
    if (error) fail(error);
  });

/** Changes the team of an athlete already entered (the database checks the team's room and the quota). */
export const useMoveAthlete = () =>
  useSportsMutation(async (v: { id: string; teamNo: number }) => {
    const { error } = await supabase.from("sports_athletes").update({ team_no: v.teamNo }).eq("id", v.id);
    if (error) fail(error);
  });

export const useRemoveAthlete = () =>
  useSportsMutation(async (id: string) => {
    const { error } = await supabase.from("sports_athletes").delete().eq("id", id);
    if (error) fail(error);
  });
