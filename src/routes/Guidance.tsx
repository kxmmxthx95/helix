import { useEffect, useState } from "react";
import { useAuth } from "@/auth/AuthProvider";
import { GuidanceResults } from "@/components/GuidanceResult";
import { useToast } from "@/components/Toast";
import { ChevronBack, ChevronForward } from "@/components/icons";
import { Button, Card, EmptyState } from "@/components/ui";
import { useMyChildren } from "@/hooks/useAttendance";
import { useSubmitGuidance } from "@/hooks/useGuidance";
import { QUESTIONS, QUESTION_COUNT, SCALE } from "@/lib/guidance";
import { cn } from "@/lib/utils";

const DRAFT_KEY = (studentId: string) => `helix-guidance-draft:${studentId}`;
type Draft = (number | null)[];
const blank = (): Draft => Array(QUESTION_COUNT).fill(null);

/** Draft survives closing the app / losing the connection; it is cleared only after the server accepted the answers. */
function useDraft(studentId: string) {
  const [answers, setAnswers] = useState<Draft>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(DRAFT_KEY(studentId)) ?? "null");
      return Array.isArray(v) && v.length === QUESTION_COUNT && v.every((x) => x === null || (Number.isInteger(x) && x >= 1 && x <= 5)) ? v : blank();
    } catch {
      return blank();
    }
  });
  useEffect(() => localStorage.setItem(DRAFT_KEY(studentId), JSON.stringify(answers)), [studentId, answers]);
  return { answers, setAnswers, clear: () => { localStorage.removeItem(DRAFT_KEY(studentId)); setAnswers(blank()); } };
}

function Quiz({ studentId, onDone }: { studentId: string; onDone: () => void }) {
  const toast = useToast();
  const submit = useSubmitGuidance();
  const { answers, setAnswers, clear } = useDraft(studentId);
  const answered = answers.filter((a) => a !== null).length;
  const [idx, setIdx] = useState(() => Math.max(0, answers.findIndex((a) => a === null)));
  const last = idx === QUESTION_COUNT - 1;
  const q = QUESTIONS[idx]!;

  async function send() {
    try {
      await submit.mutateAsync(answers as number[]);
      clear();
      onDone();
    } catch {
      toast("ส่งคำตอบไม่สำเร็จ คำตอบยังอยู่ในเครื่อง ลองกดส่งอีกครั้งเมื่อมีสัญญาณ", "error", { durationMs: 5000 });
    }
  }

  return (
    <div className="space-y-3 pb-[max(2rem,env(safe-area-inset-bottom))]">
      <div className="flex justify-between text-xs text-muted-foreground"><span>ข้อ {idx + 1}/{QUESTION_COUNT}</span><span>ตอบแล้ว {answered}/{QUESTION_COUNT}</span></div>
      {/* Overview: jump to any question; filled = answered. */}
      <div className="flex flex-wrap gap-1.5">
        {QUESTIONS.map((_, k) => (
          <button
            key={k}
            type="button"
            aria-label={`ข้อ ${k + 1}${answers[k] !== null ? " ตอบแล้ว" : ""}`}
            aria-current={k === idx}
            onClick={() => setIdx(k)}
            className={cn("tappable flex size-8 items-center justify-center rounded-lg border text-xs tabular-nums", k === idx ? "border-foreground font-bold" : "border-border", answers[k] !== null ? "bg-primary/15" : "text-muted-foreground")}
          >
            {k + 1}
          </button>
        ))}
      </div>
      <Card className="space-y-5 p-5">
        <div className="flex items-start gap-3">
          <span aria-hidden className="font-heading text-4xl font-semibold leading-[1.1] tabular-nums text-accent/25">{String(idx + 1).padStart(2, "0")}</span>
          <p className="min-w-0 flex-1 pt-0.5 text-[17px] font-semibold leading-snug">{q.text}</p>
        </div>
        <div role="radiogroup" aria-label={`ข้อ ${idx + 1}`} className="space-y-2.5">
          {SCALE.map((s) => {
            const selected = answers[idx] === s.v;
            return (
              <label key={s.v} className={cn("flex cursor-pointer items-center gap-3 rounded-2xl border border-border bg-card p-3 text-[15px] transition-colors active:scale-[0.99] has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-accent", selected && "border-accent bg-accent/5")}>
                <input type="radio" className="sr-only" name={`g${idx}`} checked={selected} onChange={() => setAnswers((a) => a.map((x, i) => (i === idx ? s.v : x)))} />
                <span aria-hidden className={cn("flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-muted text-[13px] font-semibold text-muted-foreground", selected && "border-accent bg-accent text-accent-foreground")}>{s.v}</span>
                <span className="min-w-0 flex-1">{s.label}</span>
              </label>
            );
          })}
        </div>
      </Card>
      <div className="flex gap-2">
        <Button type="button" variant="outline" className="flex-1 border-border" disabled={idx === 0} onClick={() => setIdx(idx - 1)}>
          <ChevronBack className="h-4 w-4" /> ข้อก่อนหน้า
        </Button>
        {last ? (
          <Button type="button" className="flex-[2]" disabled={answered < QUESTION_COUNT || submit.isPending} onClick={send}>ส่งคำตอบ</Button>
        ) : (
          <Button type="button" className="flex-[2]" disabled={answers[idx] === null} onClick={() => setIdx(idx + 1)}>
            ข้อถัดไป <ChevronForward className="h-4 w-4" />
          </Button>
        )}
      </div>
    </div>
  );
}

/** Students take the career-interest inventory here and see their results; parents see their children's results. */
export function Guidance() {
  const { profile, myStudent } = useAuth();
  const isParent = profile?.roles.includes("parent") ?? false;
  const { data: children = [] } = useMyChildren(isParent ? (profile?.id ?? null) : null);
  const [taking, setTaking] = useState(false);
  const [childId, setChildId] = useState<string | null>(null);

  if (myStudent) {
    return (
      <div className="mx-auto w-full max-w-xl space-y-4">
        {taking ? <Quiz studentId={myStudent.id} onDone={() => setTaking(false)} /> : (
          <>
            <Button className="w-full" onClick={() => setTaking(true)}>ทำแบบทดสอบความสนใจอาชีพ (48 ข้อ · ราว 10 นาที)</Button>
            <GuidanceResults studentId={myStudent.id} emptyHint="ทำแบบทดสอบเพื่อดูว่าคุณสนใจอาชีพกลุ่มไหน" />
          </>
        )}
      </div>
    );
  }
  const child = children.find((c) => c.id === childId) ?? children[0];
  if (!child) return <div className="flex flex-1 items-center justify-center"><EmptyState title="ไม่มีข้อมูล" description="เมนูนี้สำหรับนักเรียนและผู้ปกครองเท่านั้น" /></div>;
  return (
    <div className="mx-auto w-full max-w-xl space-y-4">
      {children.length > 1 && (
        <div className="flex flex-wrap gap-2">
          {children.map((s) => (
            <button key={s.id} type="button" onClick={() => setChildId(s.id)} className={cn("tappable rounded-full px-3 py-1.5 text-xs font-medium", child.id === s.id ? "bg-foreground/10 text-foreground" : "text-muted-foreground hover:bg-muted")}>
              {s.first_name} {s.last_name}
            </button>
          ))}
        </div>
      )}
      <GuidanceResults studentId={child.id} />
    </div>
  );
}
