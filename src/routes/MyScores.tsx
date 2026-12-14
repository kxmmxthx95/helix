import { useState, type ReactNode } from "react";
import { useAuth } from "@/auth/AuthProvider";
import { ChevronForward } from "@/components/icons";
import { Sheet } from "@/components/Sheet";
import { Card, EmptyState, Skeleton } from "@/components/ui";
import { useMyScores } from "@/hooks/useAssignments";
import type { SubjectScore } from "@/lib/myScores";
import { useMyChildren } from "@/hooks/useAttendance";
import type { Student } from "@/lib/database.types";
import { cn } from "@/lib/utils";

/** Read-only scores per subject for a student (self) or a parent's children. Only published columns (publish_at <= now). */
export function MyScores() {
  const { profile, myStudent } = useAuth();
  const isParent = profile?.roles.includes("parent") ?? false;
  const { data: children = [] } = useMyChildren(isParent ? (profile?.id ?? null) : null);
  const options = [...(myStudent ? [myStudent] : []), ...children];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const current = options.find((s) => s.id === selectedId) ?? options[0] ?? null;

  if (options.length === 0) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <EmptyState title="ไม่มีข้อมูล" description="เมนูนี้สำหรับนักเรียนและผู้ปกครองเท่านั้น" />
      </div>
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-xl flex-1 flex-col space-y-4">
      {options.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {options.map((s) => (
            <button
              key={s.id}
              type="button"
              onClick={() => setSelectedId(s.id)}
              className={cn(
                "tappable rounded-full px-3 py-1.5 text-xs font-medium",
                current?.id === s.id ? "bg-foreground/10 text-foreground" : "text-muted-foreground hover:bg-muted",
              )}
            >
              {s.first_name} {s.last_name}
            </button>
          ))}
        </div>
      )}
      {current && <ScoreList student={current} />}
    </div>
  );
}

function ScoreList({ student }: { student: Student }) {
  const { data: subjects, isLoading, isError } = useMyScores(student.id);

  if (isLoading) {
    return (
      <div className="space-y-2" role="status" aria-label="กำลังโหลด">
        {[0, 1].map((i) => (
          <Card key={i} className="space-y-2">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-full" />
          </Card>
        ))}
      </div>
    );
  }
  if (isError || !subjects) return <EmptyState title="โหลดคะแนนไม่สำเร็จ" description="ลองเปิดหน้านี้อีกครั้ง" />;
  if (subjects.length === 0) return <EmptyState title="ยังไม่มีวิชา" description="ยังไม่พบวิชาของห้องเรียนนี้" />;
  // Subjects with a result come first; the ones still waiting on the teacher sit in a quieter list below instead of repeating "ยังไม่มีคะแนน" as full cards.
  const done = subjects.filter(hasResult);
  const waiting = subjects.filter((s) => !hasResult(s));
  return (
    <div className="space-y-6">
      {done.length > 0 && (
        <Section title={`มีคะแนนแล้ว · ${done.length}`}>
          {done.map((s) => (
            <SubjectRow key={s.id} s={s} />
          ))}
        </Section>
      )}
      {waiting.length > 0 && (
        <Section title={`รอคะแนน · ${waiting.length}`}>
          {waiting.map((s) => (
            <SubjectRow key={s.id} s={s} />
          ))}
        </Section>
      )}
    </div>
  );
}

const hasResult = (s: SubjectScore) => s.passFail !== null || s.scored > 0 || s.grade !== null;

/** One inset-grouped list: a single rounded surface, hairline dividers between rows. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="px-1 pb-1.5 text-xs font-medium text-muted-foreground">{title}</h2>
      <ul className="divide-y divide-border overflow-hidden rounded-2xl bg-card text-card-foreground shadow-card">{children}</ul>
    </section>
  );
}

const round = (n: number) => Math.round(n * 100) / 100;
type Item = SubjectScore["items"][number];

function SubjectRow({ s }: { s: SubjectScore }) {
  const [open, setOpen] = useState(false);
  const has = (id: string) => s.scores.has(id);
  const exams = s.items.filter((i) => i.kind === "exam");
  const practice = s.items.filter((i) => s.practiceIds.has(i.id));
  const collect = s.items.filter((i) => i.kind !== "exam" && !s.practiceIds.has(i.id));
  const row = (i: Item) => <ItemRow key={i.id} item={i} score={s.scores.get(i.id)} subject={s} />;
  const body = (
    <>
      <div className="min-w-0 flex-1">
        <p className="text-[15px] font-medium leading-snug">{s.name}</p>
        <p className="text-xs text-muted-foreground">{s.code}</p>
      </div>
      <Total s={s} />
    </>
  );
  // Tapping a row opens its columns in a Sheet (drawer); a subject with nothing to list (pass/fail, no columns yet) is a plain row.
  if (s.items.length === 0) return <li className="flex min-h-14 items-center gap-3 px-4 py-3">{body}</li>;
  return (
    <li>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        // Feedback on press-down, instantly: the row highlights like a native list row.
        className="tappable flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left transition-colors duration-100 active:bg-muted"
      >
        {body}
        <ChevronForward className="h-4 w-4 shrink-0 text-muted-foreground/60" />
      </button>
      <Sheet open={open} onOpenChange={setOpen} title={s.name} description={s.code} headerEnd={<Total s={s} />}>
        <div className="space-y-2">
          <Group title="สอบ" items={exams} has={has} row={row} />
          <Group title="คะแนนเก็บ" items={collect} has={has} row={row} />
          {practice.length > 0 && <PracticeGroup items={practice} scores={s.scores} row={row} />}
        </div>
      </Sheet>
    </li>
  );
}

/** x / 100 with the grade beside it once complete; before that the share of what is scored and how many columns are still open. */
function Total({ s }: { s: SubjectScore }) {
  if (s.passFail) {
    return <p className="shrink-0 text-sm font-semibold">{s.passFail.passed ? "ผ่าน" : "ไม่ผ่าน"}</p>;
  }
  // Nothing scored yet: no "0 / 100" (it reads as a zero the student earned).
  if (s.scored === 0 && s.grade === null) {
    return <p className="shrink-0 text-xs text-muted-foreground">{s.items.length === 0 ? "ยังไม่มีรายการ" : `รอคะแนน ${s.items.length} ช่อง`}</p>;
  }
  return (
    <div className="shrink-0 text-right">
      <p className="flex items-baseline justify-end gap-2">
        {s.grade && <span className="rounded-full bg-accent/15 px-2 py-0.5 text-xs font-semibold text-accent">เกรด {s.grade}</span>}
        <span className="text-lg font-semibold tabular-nums">
          {round(s.total)} <span className="text-xs font-normal text-muted-foreground">/ {s.max}</span>
        </span>
      </p>
      {s.missing > 0 && (
        <p className="text-[11px] text-muted-foreground">
          {s.scoredPct !== null && `จากที่ตรวจแล้ว ${s.scoredPct}% · `}ยังไม่ครบ {s.missing} ช่อง
        </p>
      )}
    </div>
  );
}

type Row = (i: Item) => ReactNode;

/** Scored columns first, empty ones muted below. */
function sorted(items: Item[], has: (id: string) => boolean) {
  return [...items].sort((a, b) => Number(has(b.id)) - Number(has(a.id)));
}

function Group({ title, items, has, row }: { title: string; items: Item[]; has: (id: string) => boolean; row: Row }) {
  if (items.length === 0) return null;
  return (
    <div>
      <p className="pt-1 text-[11px] font-medium text-muted-foreground">{title}</p>
      <ul className="divide-y divide-border">{sorted(items, has).map(row)}</ul>
    </div>
  );
}

function PracticeGroup({
  items,
  scores,
  row,
}: {
  items: Item[];
  scores: Map<string, { score: number; feedback: string | null }>;
  row: Row;
}) {
  const done = items.filter((i) => scores.has(i.id));
  const got = done.reduce((n, i) => n + scores.get(i.id)!.score, 0);
  const max = done.reduce((n, i) => n + i.max_score, 0);
  return (
    <details className="group">
      <summary className="tappable flex cursor-pointer list-none items-baseline justify-between gap-2 py-1.5 text-sm transition-transform duration-150 active:scale-[0.98]">
        <span>
          แบบฝึกหัด{" "}
          <span className="text-xs text-muted-foreground">
            (ทำแล้ว {done.length} จาก {items.length} หัวข้อ)
          </span>
        </span>
        <span className={cn("shrink-0 tabular-nums", done.length === 0 && "text-muted-foreground")}>
          {done.length === 0 ? "รอคะแนน" : `${round(got)}/${max}`}
        </span>
      </summary>
      <ul className="divide-y divide-border pl-3">{sorted(items, (id) => scores.has(id)).map(row)}</ul>
    </details>
  );
}

function ItemRow({
  item,
  score,
  subject,
}: {
  item: Item;
  score: { score: number; feedback: string | null } | undefined;
  subject: { name: string; code: string };
}) {
  // The subject is already the card heading — drop "<code> <name>" from the label, and any dangling " · ".
  const label = item.label
    .replace("แบบฝึกหัด: ", "")
    .replace(`${subject.code} ${subject.name}`, "")
    .replace(/^\s*·\s*|\s*·\s*$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return (
    <li className="py-1.5 text-sm">
      <div className="flex items-baseline justify-between gap-3">
        <span className={cn("min-w-0", !score && "text-muted-foreground")}>{label || item.label}</span>
        <span className={cn("shrink-0 tabular-nums", !score && "text-xs text-muted-foreground")}>
          {score ? `${score.score}/${item.max_score}` : `รอคะแนน (เต็ม ${item.max_score})`}
        </span>
      </div>
      {score?.feedback && <p className="text-xs text-muted-foreground">{score.feedback}</p>}
    </li>
  );
}
