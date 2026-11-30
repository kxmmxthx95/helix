import type { TimetableVersion } from "@/lib/database.types";

/**
 * The timetable version in force for a department on a date: the latest ACTIVE one whose date has come (drafts are in force nowhere).
 * Same rule as the timetable_version_spans view in D1 (worker/d1/schema.sql).
 */
export function versionAt<T extends Pick<TimetableVersion, "department_id" | "status" | "effective_from">>(
  versions: T[],
  departmentId: string | null | undefined,
  date: string,
): T | undefined {
  let best: T | undefined;
  for (const v of versions) {
    if (v.department_id !== departmentId || v.status !== "active" || !v.effective_from || v.effective_from > date) continue;
    if (!best || (v.effective_from as string) > (best.effective_from as string)) best = v;
  }
  return best;
}

/** Keep the rows that belong to the version in force on `date` (or to `onlyVersion` when one is pinned, e.g. a draft being edited). */
export function inForce<R extends { version_id: string }>(
  rows: R[],
  versions: Pick<TimetableVersion, "id" | "department_id" | "status" | "effective_from">[],
  date: string,
  onlyVersion?: string,
): R[] {
  if (onlyVersion) return rows.filter((r) => r.version_id === onlyVersion);
  const dept = new Map(versions.map((v) => [v.id, v.department_id]));
  const current = new Map<string, string | undefined>();
  return rows.filter((r) => {
    const d = dept.get(r.version_id);
    if (!d) return false;
    if (!current.has(d)) current.set(d, versionAt(versions, d, date)?.id);
    return current.get(d) === r.version_id;
  });
}

/** The dates a version is in force: from its start until the next active version of the same department starts (exclusive). Null for a draft. */
export function spanOf(
  versions: Pick<TimetableVersion, "id" | "department_id" | "status" | "effective_from">[],
  versionId: string,
): { valid_from: string; valid_until: string | null } | null {
  const v = versions.find((x) => x.id === versionId);
  if (!v || v.status !== "active" || !v.effective_from) return null;
  const later = versions
    .filter((x) => x.department_id === v.department_id && x.status === "active" && x.effective_from && x.effective_from > (v.effective_from as string))
    .map((x) => x.effective_from as string)
    .sort()[0];
  return { valid_from: v.effective_from, valid_until: later ?? null };
}
