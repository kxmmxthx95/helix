import type { AcademicTerm, TeachingAssignment } from "@/lib/database.types";

export * from "./planGrid";

/** Term dates for the assignment: its term, or the whole year (min start .. max end) when term is null. */
export function termRange(terms: AcademicTerm[], a: TeachingAssignment, departmentId: string | null) {
  const rows = terms.filter(
    (t) =>
      t.department_id === departmentId &&
      t.academic_year === a.academic_year &&
      t.start_date &&
      t.end_date &&
      (a.term === null ? t.term_type !== "summer" : t.term_type === (a.term === 1 ? "term1" : "term2")),
  );
  if (rows.length === 0) return null;
  return {
    start: rows.map((t) => t.start_date as string).sort()[0] as string,
    end: rows.map((t) => t.end_date as string).sort().reverse()[0] as string,
  };
}
