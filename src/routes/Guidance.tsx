import { useEffect, useState } from "react";
import { useAuth } from "@/auth/AuthProvider";
import { GuidanceResults } from "@/components/GuidanceResult";
import { useToast } from "@/components/Toast";
import { ChevronBack, ChevronForward, DocumentTextIcon, ListIcon } from "@/components/icons";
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
  const [tab, setTab] = useState<"exam" | "overview">("exam");
  /** Jump to a question; on a phone this also leaves the overview tab. */
  const goto = (k: number) => {
    setIdx(k);
    setTab("exam");
  };

  async function send() {
    try {
      await submit.mutateAsync(answers as number[]);
      clear();
      onDone();
    } catch {
      toast("ส่งคำตอบไม่สำเร็จ คำตอบยังอยู่ในเครื่อง ลองกดส่งอีกครั้งเมื่อมีสัญญาณ", "error", { durationMs: 5000 });
    }
  }

  const left = QUESTION_COUNT - answered;
  const firstOpen = answers.findIndex((a) => a === null);

  const overview = (
    <Card className="space-y-4">
      <p className="text-sm font-semibold">ภาพรวม</p>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(2.5rem,1fr))] gap-2">
        {QUESTIONS.map((_, k) => (
          <button
            key={k}
            type="button"
            onClick={() => goto(k)}
            aria-label={`ข้อ ${k + 1}`}
            className={cn("h-10 rounded-lg border text-sm font-medium tabular-nums", answers[k] !== null ? "border-accent/40 bg-accent/10 text-accent" : "border-border bg-card text-muted-foreground", k === idx && "ring-2 ring-accent ring-offset-1")}
          >
            {k + 1}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <span>ขาว = ยังไม่ตอบ</span>
        <span className="text-accent">ฟ้า = ตอบแล้ว</span>
      </div>
      {left > 0 && <Button type="button" variant="outline" className="w-full" onClick={() => goto(firstOpen)}>ไปข้อที่ยังไม่ตอบ</Button>}
      <div className="space-y-1.5">
        <Button type="button" className="w-full" disabled={left > 0 || submit.isPending} onClick={send}>ส่งคำตอบ</Button>
        {left > 0 && <p className="text-center text-xs text-muted-foreground">เหลืออีก {left} ข้อ</p>}
      </div>
    </Card>
  );

  return (
    <div className="flex flex-1 flex-col space-y-3">
      <div className="space-y-1.5">
        <div className="flex justify-between text-xs text-muted-foreground"><span>ข้อ {idx + 1}/{QUESTION_COUNT}</span><span>ตอบแล้ว {answered}/{QUESTION_COUNT}</span></div>
        <div className="flex gap-0.5" role="group" aria-label="ความคืบหน้า">
          {QUESTIONS.map((_, k) => (
            <button key={k} type="button" onClick={() => goto(k)} aria-label={`ไปข้อ ${k + 1}`} aria-current={k === idx} className="flex h-6 min-w-0 flex-1 items-center">
              <span className={cn("w-full rounded-full transition-all", k === idx ? "h-2.5" : "h-1.5", answers[k] !== null ? "bg-accent" : "bg-muted", k === idx && answers[k] === null && "bg-accent/45")} />
            </button>
          ))}
        </div>
      </div>
      <div className="space-y-3 pb-4 pt-1 lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start lg:gap-4 lg:space-y-0">
        <div className={cn("space-y-3", tab !== "exam" && "hidden lg:block")}>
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
              <Button type="button" className="flex-[2]" disabled={left > 0 || submit.isPending} onClick={send}>ส่งคำตอบ</Button>
            ) : (
              <Button type="button" className="flex-[2]" disabled={answers[idx] === null} onClick={() => setIdx(idx + 1)}>
                ข้อถัดไป <ChevronForward className="h-4 w-4" />
              </Button>
            )}
          </div>
        </div>
        <div className={cn("lg:sticky lg:top-28", tab !== "overview" && "hidden lg:block")}>{overview}</div>
      </div>
      {/* Phone tab switch, same as the exam paper (ExamPaper.tsx). */}
      <nav aria-label="ส่วนของหน้า" className="pb-safe sticky bottom-2 z-10 mt-auto flex justify-center pt-2 lg:hidden">
        <div role="tablist" className="grid grid-cols-2 gap-0.5 rounded-xl border border-border bg-card/80 p-1 shadow-float backdrop-blur-md">
          {([["overview", "ภาพรวม", ListIcon], ["exam", "ข้อสอบ", DocumentTextIcon]] as const).map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => setTab(key)}
              className={cn("flex h-10 min-w-[8.5rem] items-center justify-center gap-2 rounded-lg px-5 text-sm font-semibold transition-colors motion-reduce:transition-none", tab === key ? "bg-foreground text-background" : "text-muted-foreground")}
            >
              <Icon className="h-[18px] w-[18px]" />
              {label}
              {key === "overview" && left > 0 && (
                <span className={cn("min-w-5 rounded-full px-1.5 text-center text-[11px] font-bold tabular-nums leading-5", tab === key ? "bg-background/20" : "bg-muted")} aria-label={`ยังไม่ตอบ ${left} ข้อ`}>{left}</span>
              )}
            </button>
          ))}
        </div>
      </nav>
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
      <div className={cn("mx-auto flex w-full flex-1 flex-col space-y-4", taking ? "max-w-4xl" : "max-w-xl")}>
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
