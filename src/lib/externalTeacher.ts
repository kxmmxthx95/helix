import type { TeachingAssignment } from "@/lib/database.types";

/** Key prefix of a ครูพิเศษ (external teacher), so it can sit beside profile ids in pickers, maps and sets. */
export const EXT = "ext:";

/** Who teaches an assignment as one comparable key: a profile id, EXT + external id, or null (a teacherless activity). */
export const whoKey = (a: Pick<TeachingAssignment, "teacher_id" | "external_teacher_id">) =>
  a.teacher_id ?? (a.external_teacher_id ? EXT + a.external_teacher_id : null);
