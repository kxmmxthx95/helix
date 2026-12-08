import { useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "@/auth/AuthProvider";
import { Card, EmptyState, Field, PageSpinner, Select } from "@/components/ui";
import { usePlanOutline, usePlanSubjects } from "@/hooks/usePlan";

/** Entry list for teaching documents: pick a plan subject, then open the document of any lesson or topic. */
export function TeachingDocs() {
  const { profile } = useAuth();
  const { data: subjects = [], isLoading } = usePlanSubjects(profile?.department_id ?? null);
  const [subjectId, setSubjectId] = useState("");
  const subject = subjects.find((s) => s.id === subjectId) ?? subjects[0] ?? null;
  const { data: lessons = [], isLoading: loading } = usePlanOutline(subject?.id ?? null);
  if (isLoading) return <PageSpinner />;
  if (!subject) return <EmptyState title="ยังไม่มีวิชาในผังการเรียน" />;
  return (
    <div className="space-y-4">
      <Field label="วิชา"><Select value={subject.id} onChange={(e) => setSubjectId(e.target.value)} className="max-w-sm">{subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
      {loading ? <PageSpinner inline /> : lessons.length === 0 ? <EmptyState title="วิชานี้ยังไม่มีบทเรียน" /> : (
        <div className="space-y-3">
          {lessons.map((l, i) => (
            <Card key={l.id} className="p-3">
              <Link to={`/teaching-docs/${l.id}`} className="font-semibold text-accent hover:underline">{i + 1}. {l.name}</Link>
              <ul className="mt-1 space-y-0.5 pl-5 text-[13px]">
                {l.topics.map((t, k) => <li key={t.id}><Link to={`/teaching-docs/${l.id}?topic=${t.id}`} className="hover:underline">{i + 1}.{k + 1} {t.name}</Link></li>)}
              </ul>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
