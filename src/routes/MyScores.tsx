import { useState, type ReactNode } from "react";
import type { MyAssignment } from "@/hooks/useAssignments";
import { useAuth } from "@/auth/AuthProvider";
import { Card, EmptyState, Skeleton } from "@/components/ui";
import { useMyItemScores, useMyScoreItems } from "@/hooks/useAssignments";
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
  const { data: items = [], isLoading } = useMyScoreItems(student.id);
  const { data: scores } = useMyItemScores(student.id);

  if (isLoading || !scores) {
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
  if (items.length === 0) return <EmptyState title="ยังไม่มีคะแนน" description="ยังไม่มีรายการคะแนนที่เผยแพร่" />;

  const bySubject = new Map<string, { name: string; code: string; items: typeof items }>();
  for (const it of items) {
    const key = it.subjectId ?? it.subjectCode;
    const g = bySubject.get(key) ?? { name: it.subjectName, code: it.subjectCode, items: [] };
    g.items.push(it);
    bySubject.set(key, g);
  }

  return (
    <div className="space-y-3">
      {[...bySubject.entries()].map(([key, g]) => {
        // Unscored columns stay out of both sums; the header says how many are checked.
        const has = (id: string) => scores.has(id);
        const scored = g.items.filter((i) => scores.has(i.id));
        const got = scored.reduce((n, i) => n + scores.get(i.id)!.score, 0);
        const max = scored.reduce((n, i) => n + i.max_score, 0);
        const exams = g.items.filter((i) => i.kind === "exam");
        const collect = g.items.filter((i) => i.kind !== "exam" && !isPractice(i));
        const practice = g.items.filter(isPractice);
        const row = (i: MyAssignment) => <ItemRow key={i.id} item={i} score={scores.get(i.id)} subject={g} />;
        return (
          <Card key={key} className="space-y-2">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold">{g.name}</h2>
                <p className="text-[11px] text-muted-foreground">
                  {g.code} · ตรวจแล้ว {scored.length} จาก {g.items.length} ช่อง
                </p>
              </div>
              {scored.length === 0 ? (
                <p className="shrink-0 text-xs text-muted-foreground">ยังไม่มีคะแนน</p>
              ) : (
                <p className="shrink-0 text-sm font-semibold tabular-nums">
                  {round(got)} / {max}
                </p>
              )}
            </div>
            <Group title="สอบ" items={exams} has={has} row={row} />
            <Group title="คะแนนเก็บ" items={collect} has={has} row={row} />
            {practice.length > 0 && <PracticeGroup items={practice} scores={scores} row={row} />}
          </Card>
        );
      })}
    </div>
  );
}

// Same convention as ScoreRecording: practice columns are created labelled "แบบฝึกหัด: <set>" (worker practice-score.ts).
const isPractice = (i: MyAssignment) => i.kind === "collect" && i.label.startsWith("แบบฝึกหัด: ");
const round = (n: number) => Math.round(n * 100) / 100;

type Row = (i: MyAssignment) => ReactNode;

/** Scored columns first, empty ones muted below. */
function sorted(items: MyAssignment[], has: (id: string) => boolean) {
  return [...items].sort((a, b) => Number(has(b.id)) - Number(has(a.id)));
}

function Group({ title, items, has, row }: { title: string; items: MyAssignment[]; has: (id: string) => boolean; row: Row }) {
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
  items: MyAssignment[];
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
  item: MyAssignment;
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
