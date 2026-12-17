import { useState, type ReactNode } from "react";
import { useAuth } from "@/auth/AuthProvider";
import {
  BookIcon,
  BriefcaseIcon,
  ChevronDown,
  ChevronForward,
  FlaskIcon,
  FormulaIcon,
  GlobeIcon,
  LanguageIcon,
  PaletteIcon,
  PeopleIcon,
  SportIcon,
} from "@/components/icons";
import { Sheet } from "@/components/Sheet";
import { EmptyState, Skeleton } from "@/components/ui";
import { useMyScores } from "@/hooks/useAssignments";
import { itemTitle, type SubjectScore } from "@/lib/myScores";
import { useMyChildren } from "@/hooks/useAttendance";
import type { Student } from "@/lib/database.types";
import { cn } from "@/lib/utils";

/** Read-only scores per subject for a student (self) or a parent's children. Only published columns (publish_at <= now). */
export function MyScores() {
  const { profile, myStudent } = useAuth();
  const isParent = profile?.roles.includes("parent") ?? false;
  const { data: children = [], isLoading: childrenLoading } = useMyChildren(isParent ? (profile?.id ?? null) : null);
  const options = [...(myStudent ? [myStudent] : []), ...children];
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const current = options.find((s) => s.id === selectedId) ?? options[0] ?? null;

  // A parent's children arrive after the first render: without this the page flashed the empty state, then the child picker pushed the list down.
  if (childrenLoading) return <div className="mx-auto w-full max-w-xl"><ListSkeleton /></div>;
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

/** Same structure as the loaded page (heading, then rows with a tile and two lines) so the content lands where the placeholder was. */
function ListSkeleton() {
  return (
    <section role="status" aria-label="กำลังโหลด">
      <div className="h-[1.375rem] px-1 pt-0.5"> {/* the heading's height: 1rem line + 0.375rem padding */}
        <Skeleton className="h-3 w-24" />
      </div>
      <ul className="divide-y divide-border overflow-hidden rounded-2xl bg-card shadow-card">
        {[0, 1, 2, 3, 4].map((i) => (
          <li key={i} className="flex min-h-14 items-center gap-3 px-4 py-3">
            <Skeleton className="h-10 w-10 shrink-0 rounded-xl" />
            <div className="min-w-0 flex-1 space-y-1.5">
              <Skeleton className="h-3.5 w-36" />
              <Skeleton className="h-2.5 w-14" />
            </div>
            <Skeleton className="h-4 w-16" />
            <span className="h-4 w-4 shrink-0" aria-hidden />
          </li>
        ))}
      </ul>
    </section>
  );
}

function ScoreList({ student }: { student: Student }) {
  const { data: subjects, isLoading, isError } = useMyScores(student.id);

  if (isLoading) return <ListSkeleton />;
  if (isError || !subjects) return <EmptyState title="โหลดคะแนนไม่สำเร็จ" description="ลองเปิดหน้านี้อีกครั้ง" />;
  if (subjects.length === 0) return <EmptyState title="ยังไม่มีวิชา" description="ยังไม่พบวิชาของห้องเรียนนี้" />;
  // Subjects with a result come first; the ones still waiting on the teacher sit in a quieter list below instead of repeating "ยังไม่มีคะแนน" as full cards.
  const done = subjects.filter(hasResult);
  const waiting = subjects.filter((s) => !hasResult(s) && s.items.length > 0);
  const empty = subjects.filter((s) => !hasResult(s) && s.items.length === 0); // nothing to show yet: folded into one row
  const dup = new Set(subjects.filter((s, _, all) => all.some((o) => o !== s && o.code === s.code)).map((s) => s.code));
  const row = (s: SubjectScore) => <SubjectRow key={s.id} s={s} showTerm={dup.has(s.code)} />;
  return (
    <div className="space-y-6 pb-[max(2rem,env(safe-area-inset-bottom))]">
      {done.length > 0 && <Section title={`มีคะแนนแล้ว ${done.length}`}>{done.map(row)}</Section>}
      {(waiting.length > 0 || empty.length > 0) && (
        <Section title={`รอคะแนน ${waiting.length + empty.length}`}>
          {waiting.map(row)}
          {empty.length > 0 && (
            <li>
              <details className="group">
                <summary className={cn("flex min-h-14 cursor-pointer list-none items-center gap-3 px-4 py-3 text-sm text-muted-foreground transition-colors duration-150 active:bg-muted active:duration-0 [&::-webkit-details-marker]:hidden", ROW_FOCUS)}>
                  <span className="min-w-0 flex-1">{`${waiting.length > 0 ? "อีก " : ""}${empty.length} วิชายังไม่มีรายการคะแนน`}</span>
                  <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground/60 transition-transform duration-150 group-open:rotate-180" />
                </summary>
                <ul className="divide-y divide-border border-t border-border">{empty.map(row)}</ul>
              </details>
            </li>
          )}
        </Section>
      )}
    </div>
  );
}

// List rows highlight the instant the finger lands (active:duration-0) and fade on release, like a native list row; `touch-manipulation` drops the tap delay.
// No .tappable scale: a row shrinking inside its rounded list looks broken. Keyboard focus is an inset ring, which the
// list's rounded edge clips cleanly; a tap or click shows no ring.
const ROW_FOCUS = "touch-manipulation outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent";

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

// Thai subject codes start with the learning area's letter (ท ภาษาไทย, ค คณิต, ว วิทย์ ...). The tile shows that area's icon (the same icons as the
// subject pages) on a gradient from the same palette as the student home tiles, so colour and picture both tell the area at a glance.
const AREA_TILE: Record<string, { icon: typeof BookIcon; bg: string }> = {
  ท: { icon: BookIcon, bg: "linear-gradient(160deg,#ff7a7a,#ff3b30)" },
  ค: { icon: FormulaIcon, bg: "linear-gradient(160deg,#5ac8fa,#007aff)" },
  ว: { icon: FlaskIcon, bg: "linear-gradient(160deg,#6ee08a,#34c759)" },
  ส: { icon: GlobeIcon, bg: "linear-gradient(160deg,#ffb84d,#ff9500)" },
  พ: { icon: SportIcon, bg: "linear-gradient(160deg,#5de0b8,#30b0a0)" },
  ศ: { icon: PaletteIcon, bg: "linear-gradient(160deg,#d58bff,#af52de)" },
  ง: { icon: BriefcaseIcon, bg: "linear-gradient(160deg,#b08f6e,#8e6e53)" },
  อ: { icon: LanguageIcon, bg: "linear-gradient(160deg,#ff8aa8,#ff2d55)" },
  ต: { icon: LanguageIcon, bg: "linear-gradient(160deg,#a78bfa,#7c3aed)" },
};
const FALLBACK_TILE = { icon: PeopleIcon, bg: "linear-gradient(160deg,#a8a8b0,#6e6e78)" }; // กิจกรรมพัฒนาผู้เรียน (ก) and anything unknown

/** A passing grade reads green / blue; 0, ร and มส stay warning. Only complete subjects have a grade, so a partial total is never coloured as good or bad. */
function gradeTone(grade: string) {
  const n = Number(grade);
  if (Number.isNaN(n) || n < 1) return "bg-warning/15 text-warning";
  return n >= 3 ? "bg-success/15 text-success" : "bg-accent/15 text-accent";
}

const round = (n: number) => Math.round(n * 100) / 100;
type Item = SubjectScore["items"][number];

function SubjectRow({ s, showTerm }: { s: SubjectScore; showTerm: boolean }) {
  const dim = !hasResult(s); // still waiting on the teacher: the colour steps back
  const area = AREA_TILE[s.code[0] ?? ""] ?? FALLBACK_TILE;
  const [open, setOpen] = useState(false);
  const has = (id: string) => s.scores.has(id);
  const exams = s.items.filter((i) => i.kind === "exam");
  const practice = s.items.filter((i) => s.practiceIds.has(i.id));
  const collect = s.items.filter((i) => i.kind !== "exam" && !s.practiceIds.has(i.id));
  const row = (i: Item) => <ItemRow key={i.id} item={i} score={s.scores.get(i.id)} />;
  const body = (
    <>
      <span
        aria-hidden
        className={cn("grid h-10 w-10 shrink-0 place-items-center rounded-xl text-white shadow-sm", dim && "opacity-45")}
        style={{ background: area.bg }}
      >
        <area.icon className="h-5 w-5" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[15px] font-medium leading-snug">{s.name}</p>
        <p className="text-xs text-muted-foreground">{showTerm && s.term ? `${s.code} · เทอม ${s.term}` : s.code}</p>
      </div>
      <Total s={s} />
    </>
  );
  // Tapping a row opens its columns in a Sheet (drawer); a subject with nothing to list (pass/fail, no columns yet) is a plain row.
  if (s.items.length === 0) {
    return (
      <li className="flex min-h-14 items-center gap-3 px-4 py-3">
        {body}
        <span className="h-4 w-4 shrink-0" aria-hidden /> {/* the chevron's width, so every row's right edge lines up */}
      </li>
    );
  }
  return (
    <li>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        // Feedback on press-down, instantly: the row highlights like a native list row.
        className={cn("flex min-h-14 w-full items-center gap-3 px-4 py-3 text-left transition-colors duration-150 active:bg-muted active:duration-0", ROW_FOCUS)}
      >
        {body}
        <ChevronForward className="h-4 w-4 shrink-0 text-muted-foreground/60" />
      </button>
      <Sheet open={open} onOpenChange={setOpen} title={s.name} description={showTerm && s.term ? `${s.code} · เทอม ${s.term}` : s.code} headerEnd={<Total s={s} detail />}>
        <div className="space-y-3">
          {exams.length > 0 && (
            <Block title="สอบ" share={s.ratio?.exam ?? null} got={s.exam}>
              <ul className="divide-y divide-border">{sorted(exams, has).map(row)}</ul>
            </Block>
          )}
          {(collect.length > 0 || practice.length > 0) && (
            <Block title="คะแนนเก็บ" share={s.ratio?.collect ?? null} got={s.collect}>
              {collect.length > 0 && <ul className="divide-y divide-border">{sorted(collect, has).map(row)}</ul>}
              {practice.length > 0 && <PracticeGroup items={practice} scores={s.scores} row={row} />}
            </Block>
          )}
        </div>
      </Sheet>
    </li>
  );
}

/** x / 100 with the grade beside it once complete; before that the share of what is scored and how many columns are still open. */
function Total({ s, detail = false }: { s: SubjectScore; detail?: boolean }) {
  if (s.passFail) {
    return <p className="shrink-0 text-sm font-semibold">{s.passFail.passed ? "ผ่าน" : "ไม่ผ่าน"}</p>;
  }
  // Nothing scored yet: no "0 / 100" (it reads as a zero the student earned).
  if (s.scored === 0 && s.grade === null) {
    return <p className="shrink-0 text-xs text-muted-foreground">{s.items.length === 0 ? "ยังไม่มีรายการ" : `รอคะแนน ${s.items.length} ช่อง`}</p>;
  }
  return (
    <div className="shrink-0 space-y-0.5 text-right">
      <p className="text-lg font-semibold tabular-nums">
        {round(s.total)} <span className="text-xs font-normal text-muted-foreground">/ {s.max}</span>
      </p>
      {s.grade ? (
        // A failing grade (0, ร, มส) must not look like good news.
        <span className={cn("inline-block rounded-full px-2 py-0.5 text-xs font-semibold", gradeTone(s.grade))}>เกรด {s.grade}</span>
      ) : (
        s.missing > 0 && (
          <p className="text-xs text-muted-foreground">
            {detail && s.scoredPct !== null && `จากที่ตรวจแล้ว ${s.scoredPct}% · `}ยังไม่ครบ {s.missing} ช่อง
          </p>
        )
      )}
      {s.interviews.map((i) => (
        <p key={i.id} className={cn("text-xs font-medium", i.passed === null ? "text-muted-foreground" : i.passed ? "text-success" : "text-destructive")}>
          {i.label} {i.passed === null ? "ยังไม่สอบ" : i.passed ? "ผ่าน" : "ไม่ผ่าน"}
        </p>
      ))}
    </div>
  );
}

type Row = (i: Item) => ReactNode;

/** Scored columns first, empty ones muted below. */
function sorted(items: Item[], has: (id: string) => boolean) {
  return [...items].sort((a, b) => Number(has(b.id)) - Number(has(a.id)));
}

/** A column of the total: its name (with its share of the 100 when the class has a ratio), the points earned in it, then its rows. */
function Block({ title, share, got, children }: { title: string; share: number | null; got: { score: number; max: number }; children: ReactNode }) {
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 pt-1 text-xs font-medium text-muted-foreground">
        <p>{share === null ? title : `${title} ${share}%`}</p>
        <p className="tabular-nums">
          {round(got.score)} / {got.max}
        </p>
      </div>
      {children}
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

function ItemRow({ item, score }: { item: Item; score: { score: number; feedback: string | null } | undefined }) {
  return (
    <li className="py-1.5 text-sm">
      <div className="flex items-baseline justify-between gap-3">
        <span className={cn("min-w-0", !score && "text-muted-foreground")}>{itemTitle(item.label)}</span>
        <span className={cn("shrink-0 tabular-nums", !score && "text-xs text-muted-foreground")}>
          {score ? `${score.score}/${item.max_score}` : `รอคะแนน (เต็ม ${item.max_score})`}
        </span>
      </div>
      {score?.feedback && <p className="text-xs text-muted-foreground">{score.feedback}</p>}
    </li>
  );
}
