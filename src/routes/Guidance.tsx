import { useEffect, useState } from "react";
import { useAuth } from "@/auth/AuthProvider";
import { GuidanceResults } from "@/components/GuidanceResult";
import { useToast } from "@/components/Toast";
import { Button, EmptyState } from "@/components/ui";
import { useMyChildren } from "@/hooks/useAttendance";
import { useSubmitGuidance } from "@/hooks/useGuidance";
import { PAGE_SIZE, QUESTIONS, QUESTION_COUNT, SCALE } from "@/lib/guidance";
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
  const [page, setPage] = useState(() => Math.min(Math.floor(Math.max(0, answers.findIndex((a) => a === null)) / PAGE_SIZE), QUESTION_COUNT / PAGE_SIZE - 1));
  const last = page === QUESTION_COUNT / PAGE_SIZE - 1;
  const start = page * PAGE_SIZE;
  const pageDone = answers.slice(start, start + PAGE_SIZE).every((a) => a !== null);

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
    <div className="space-y-4 pb-[max(2rem,env(safe-area-inset-bottom))]">
      <div>
        <div className="flex justify-between text-xs text-muted-foreground"><span>หน้า {page + 1}/{QUESTION_COUNT / PAGE_SIZE}</span><span>ตอบแล้ว {answered}/{QUESTION_COUNT}</span></div>
        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full bg-primary transition-[width]" style={{ width: `${(answered / QUESTION_COUNT) * 100}%` }} /></div>
      </div>
      <p className="text-sm text-muted-foreground">เลือกว่าแต่ละข้อตรงกับตัวคุณแค่ไหน ไม่มีถูกผิด ตอบตามความรู้สึกแรก</p>
      <ol className="space-y-3">
        {QUESTIONS.slice(start, start + PAGE_SIZE).map((q, j) => {
          const k = start + j;
          return (
            <li key={k} className="rounded-2xl bg-card p-3 shadow-card">
              <p className="text-sm font-medium">{k + 1}. {q.text}</p>
              <div role="radiogroup" aria-label={`ข้อ ${k + 1}`} className="mt-2 grid grid-cols-5 gap-1.5">
                {SCALE.map((s) => (
                  <button
                    key={s.v}
                    type="button"
                    role="radio"
                    aria-checked={answers[k] === s.v}
                    onClick={() => setAnswers((a) => a.map((x, i) => (i === k ? s.v : x)))}
                    className={cn("tappable flex min-h-12 flex-col items-center justify-center rounded-xl border px-0.5 text-center text-[11px] leading-tight", answers[k] === s.v ? "border-primary bg-primary/15 font-semibold" : "border-border text-muted-foreground")}
                  >
                    <span className="text-base font-bold">{s.v}</span>
                    <span>{s.label}</span>
                  </button>
                ))}
              </div>
            </li>
          );
        })}
      </ol>
      <div className="flex gap-2">
        <Button variant="outline" className="flex-1" disabled={page === 0} onClick={() => setPage(page - 1)}>ย้อนกลับ</Button>
        {last ? (
          <Button className="flex-1" disabled={answered < QUESTION_COUNT || submit.isPending} onClick={send}>ดูผล</Button>
        ) : (
          <Button className="flex-1" disabled={!pageDone} onClick={() => { setPage(page + 1); window.scrollTo({ top: 0 }); }}>ถัดไป</Button>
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
