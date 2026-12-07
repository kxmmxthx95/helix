import { createContext, useContext, useState } from "react";
import { QuestionPromptView } from "@/components/editor/LazyQuestionPromptView";
import { CartIcon, PrintIcon, TrashIcon, X } from "@/components/icons";
import { PrintQuestionSheet } from "@/components/PrintQuestionSheet";
import { Sheet } from "@/components/Sheet";
import { Button } from "@/components/ui";
import { useSubjectsByIds, type ExamQuestionWithChoices } from "@/hooks/useExamBank";
import { DIFFICULTY_BADGE_CLASS, DIFFICULTY_LABEL, QUESTION_TYPE_LABEL } from "@/lib/examDifficulty";
import { cn } from "@/lib/utils";

type Basket = { items: ExamQuestionWithChoices[]; has: (id: string) => boolean; toggle: (q: ExamQuestionWithChoices) => void };
const Ctx = createContext<Basket | null>(null);

/** ตะกร้าโจทย์ — teacher picks questions across sets/topics (kept in add order), then prints them as one sheet. Client state only; lives as long as the teacher's Practice page. */
export function usePracticeBasket() {
  const b = useContext(Ctx);
  if (!b) throw new Error("usePracticeBasket outside PracticeBasketProvider");
  return b;
}

export function PracticeBasketProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ExamQuestionWithChoices[]>([]);
  const [open, setOpen] = useState(false);
  const [printing, setPrinting] = useState(false);
  const has = (id: string) => items.some((q) => q.id === id);
  const toggle = (q: ExamQuestionWithChoices) => setItems((cur) => (cur.some((x) => x.id === q.id) ? cur.filter((x) => x.id !== q.id) : [...cur, q]));
  const subjectIds = [...new Set(items.map((q) => q.subject_id))];
  const onlyId = subjectIds.length === 1 ? subjectIds[0] : null;
  const { data: subjects } = useSubjectsByIds(onlyId ? [onlyId] : []);
  const subject = onlyId ? subjects?.[0] : undefined;
  const points = items.reduce((n, q) => n + q.points, 0);

  return (
    <Ctx.Provider value={{ items, has, toggle }}>
      {children}
      {items.length > 0 && (
        <div role="region" aria-label="ตะกร้าโจทย์" className="fixed bottom-4 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-2xl bg-raised p-2 pl-4 shadow-float">
          <CartIcon className="h-4 w-4" />
          <span className="text-sm font-medium">ตะกร้า {items.length} ข้อ</span>
          <Button size="sm" variant="outline" onClick={() => setOpen(true)}>ดูรายการ</Button>
          <Button size="sm" onClick={() => setPrinting(true)}>พิมพ์</Button>
        </div>
      )}
      <Sheet
        open={open && items.length > 0}
        onOpenChange={setOpen}
        title="ตะกร้าโจทย์"
        closable
        footer={
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => { setItems([]); setOpen(false); }}><TrashIcon className="mr-1 h-4 w-4" />ล้างตะกร้า</Button>
            <Button className="flex-1" onClick={() => { setOpen(false); setPrinting(true); }}><PrintIcon className="mr-1 h-4 w-4" />พิมพ์ {items.length} ข้อ</Button>
          </div>
        }
      >
        <p className="mb-3 text-xs text-muted-foreground">{items.length} ข้อ · {points} คะแนน · เรียงตามลำดับที่ใส่</p>
        <ol className="space-y-2">
          {items.map((q, i) => (
            <li key={q.id} className="group flex items-start gap-3 rounded-xl bg-card p-3 shadow-card">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-accent-soft text-xs font-semibold text-accent">{i + 1}</span>
              <div className="min-w-0 flex-1">
                <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                  <span className="rounded-full bg-muted px-1.5 py-0.5 text-muted-foreground">{QUESTION_TYPE_LABEL[q.question_type]}</span>
                  <span className={cn("rounded-full px-1.5 py-0.5", DIFFICULTY_BADGE_CLASS[q.difficulty])}>{DIFFICULTY_LABEL[q.difficulty]}</span>
                  <span className="text-muted-foreground">{q.points} คะแนน</span>
                </div>
                <div className="line-clamp-2 text-sm"><QuestionPromptView value={q.prompt_json} /></div>
              </div>
              <Button size="icon" variant="ghost" className="-mr-1 -mt-1 h-7 w-7 shrink-0" aria-label={`เอาข้อ ${i + 1} ออกจากตะกร้า`} onClick={() => toggle(q)}><X className="h-3 w-3" /></Button>
            </li>
          ))}
        </ol>
      </Sheet>
      {printing && items.length > 0 && (
        <PrintQuestionSheet
          heading="แบบฝึกหัด"
          lines={[...(subject ? [`วิชา ${subject.code} ${subject.name_th}`] : []), `${items.length} ข้อ ${points} คะแนน`]}
          questions={items}
          onDone={() => setPrinting(false)}
        />
      )}
    </Ctx.Provider>
  );
}
