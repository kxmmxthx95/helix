import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { BriefcaseIcon, ChevronBack, ChevronForward, DocumentTextIcon, ListIcon } from "@/components/icons";
import { Radar, scoresOf, when } from "@/components/GuidanceResult";
import { useToast } from "@/components/Toast";
import { useGuidanceResults, useSubmitGuidance } from "@/hooks/useGuidance";
import type { GuidanceResult } from "@/lib/database.types";
import { GROUPS, GROUP_COLOR, GROUP_INFO, MAX_SCORE, QUESTIONS, SCALE, TESTS, careersFor, type Group } from "@/lib/guidance";
import { cn } from "@/lib/utils";
import { BTN, Table } from "@/routes/Uno";

/**
 * Student side of the career guidance, in the game look of UNO / หมากฮอส / หมากรุก (the .uno kit in index.css, full screen via Table).
 * Teachers and parents see GuidanceResults (GuidanceResult.tsx) in their own shells instead.
 */
type Test = (typeof TESTS)[number];
const INK = "border-[color:var(--u-ink)]";
/** cream card with the ink outline and hard shadow */
const POP = `${INK} border-[0.18rem] bg-[color:var(--u-pop)] text-[color:var(--u-ink)] shadow-[0_0.25rem_0_var(--u-ink)]`;
// agreement scale, 1..5: red to green (the intro says there is no right answer)
const SCALE_COLOR = ["#ff4b4b", "#ff9f43", "#ffd23f", "#9be564", "#2fd47a"];

// ---- draft: survives closing the app; cleared only after the server accepted the answers ----
const draftKey = (studentId: string, test: string) => `helix-guidance-draft:${test}:${studentId}`;
type Draft = (number | null)[];
function readDraft(studentId: string, test: Test): Draft {
  const blank = (): Draft => Array(test.count).fill(null);
  try {
    const v = JSON.parse(localStorage.getItem(draftKey(studentId, test.id)) ?? "null");
    return Array.isArray(v) && v.length === test.count && v.every((x) => x === null || (Number.isInteger(x) && x >= 1 && x <= 5)) ? v : blank();
  } catch {
    return blank();
  }
}
const countAnswered = (d: Draft) => d.filter((a) => a !== null).length;

type View = { page: "lobby" } | { page: "test"; test: Test } | { page: "quiz"; test: Test };

export function GuidanceGame({ studentId }: { studentId: string }) {
  const navigate = useNavigate();
  const [view, setView] = useState<View>({ page: "lobby" });
  const results = useGuidanceResults(studentId);
  const of = (t: Test) => (results.data ?? []).filter((r) => r.test === t.id);

  const back = () => (view.page === "lobby" ? navigate("/") : setView(view.page === "quiz" ? { page: "test", test: view.test } : { page: "lobby" }));
  return (
    <Table title={view.page === "lobby" ? "แบบทดสอบ" : view.test.title} onBack={back}>
      {view.page === "lobby" ? (
        <Lobby studentId={studentId} query={results} of={of} onPick={(test) => setView({ page: "test", test })} />
      ) : view.page === "test" ? (
        <TestPage studentId={studentId} test={view.test} history={of(view.test)} onStart={() => setView({ page: "quiz", test: view.test })} />
      ) : (
        <Quiz studentId={studentId} test={view.test} onDone={() => setView({ page: "test", test: view.test })} />
      )}
    </Table>
  );
}

// ---- lobby: one card per test ----
function Lobby({ studentId, query, of, onPick }: { studentId: string; query: ReturnType<typeof useGuidanceResults>; of: (t: Test) => GuidanceResult[]; onPick: (t: Test) => void }) {
  if (query.isLoading) return <p className="uno-title m-auto text-lg opacity-80">กำลังโหลด…</p>;
  if (query.isError)
    return (
      <div className="m-auto flex flex-col items-center gap-3 text-center">
        <p className="uno-title text-lg">โหลดไม่สำเร็จ</p>
        <button type="button" onClick={() => void query.refetch()} className="uno-btn h-11 px-6" style={BTN("#ffd23f")}>ลองอีกครั้ง</button>
      </div>
    );
  return (
    <ul className="flex flex-col gap-3 overflow-y-auto pb-2 pt-1">
      {TESTS.map((t) => {
        const latest = of(t)[0];
        const draft = countAnswered(readDraft(studentId, t));
        return (
          <li key={t.id}>
            <button type="button" onClick={() => onPick(t)} className={cn("flex w-full items-center gap-3 rounded-2xl p-3 text-left active:translate-y-1 active:shadow-none", POP)}>
              <span className={cn("grid size-14 shrink-0 place-items-center rounded-xl border-[0.18rem] bg-[#ffd23f]", INK)}><BriefcaseIcon className="h-7 w-7" /></span>
              <span className="min-w-0 flex-1">
                <span className="uno-title block text-lg leading-tight">{t.title}</span>
                <span className="block text-xs opacity-70">{t.count} ข้อ · ราว {t.minutes} นาที</span>
                <span className="mt-1 block text-xs font-semibold">
                  {latest ? `ผลล่าสุด ${latest.code} · ${when(latest.created_at)}` : draft > 0 ? `ทำค้างไว้ ${draft}/${t.count} ข้อ` : "ยังไม่เคยทำ"}
                </span>
              </span>
              <ChevronForward className="h-5 w-5 shrink-0" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

// ---- one test: the latest result with history, or the intro before the first run ----
function TestPage({ studentId, test, history, onStart }: { studentId: string; test: Test; history: GuidanceResult[]; onStart: () => void }) {
  const [picked, setPicked] = useState<string | null>(null);
  const draft = countAnswered(readDraft(studentId, test));
  const current = history.find((r) => r.id === picked) ?? history[0];
  const start = (
    <button type="button" onClick={onStart} className="uno-btn h-14 w-full text-lg" style={BTN("#ffd23f")}>
      {draft > 0 ? `ทำต่อ (${draft}/${test.count})` : current ? "ทำอีกครั้ง" : "เริ่มเลย"}
    </button>
  );
  if (!current)
    return (
      <div className="flex flex-1 flex-col justify-center gap-5 overflow-y-auto">
        <div className="uno-panel space-y-3 p-4">
          <p className="uno-title text-2xl leading-tight">{test.blurb}</p>
          <ul className="space-y-1.5 text-sm opacity-90">
            <li>• {test.count} ข้อ ใช้เวลาราว {test.minutes} นาที</li>
            <li>• ไม่มีถูกหรือผิด ตอบตามความรู้สึกแรกของคุณ</li>
            <li>• ออกกลางคันได้ คำตอบถูกบันทึกไว้ในเครื่อง</li>
          </ul>
        </div>
        {start}
      </div>
    );
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="min-h-0 flex-1 overflow-y-auto pb-1"><GameResult result={current} /></div>
      {history.length > 1 && (
        <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label="ประวัติการทำ">
          {history.map((r) => (
            <button key={r.id} type="button" onClick={() => setPicked(r.id)} aria-pressed={r.id === current.id} className="uno-btn h-9 shrink-0 px-3 text-sm" style={BTN(r.id === current.id ? "#ffd23f" : "#fff8e7")}>
              {when(r.created_at)} · {r.code}
            </button>
          ))}
        </div>
      )}
      {start}
    </div>
  );
}

// ---- result ----
function GameResult({ result }: { result: GuidanceResult }) {
  const scores = scoresOf(result);
  const code = [...result.code.toLowerCase()] as Group[];
  return (
    <div className="space-y-4 pb-2">
      <div className="text-center">
        <p className="text-xs opacity-75">รหัสความสนใจของคุณ · {when(result.created_at)}</p>
        <div className="mt-2 flex justify-center gap-3" aria-label={`รหัส ${result.code}`}>
          {code.map((g, i) => (
            <span key={i} className={cn("uno-title uno-stamp grid h-20 w-16 place-items-center rounded-2xl border-[0.2rem] text-5xl text-[color:var(--u-ink)] shadow-[0_0.3rem_0_var(--u-ink)]", INK)} style={{ background: GROUP_COLOR[g], "--d": `${i * 0.25}s` } as React.CSSProperties}>
              {g.toUpperCase()}
            </span>
          ))}
        </div>
        <p className="uno-title mt-3 text-2xl leading-tight">{GROUP_INFO[code[0]!].name}</p>
        <p className="text-sm opacity-80">{code.slice(1).map((g) => GROUP_INFO[g].name).join(" · ")}</p>
      </div>
      <div className="uno-panel p-3">
        <Radar scores={scores} game />
        <ul className="mt-2 space-y-1.5">
          {[...GROUPS].sort((a, b) => scores[b] - scores[a]).map((g) => (
            <li key={g} className="flex items-center gap-2 text-sm">
              <span className="uno-title w-5">{g.toUpperCase()}</span>
              <span className={cn("h-3 flex-1 overflow-hidden rounded-full border-2 bg-black/35", INK)}>
                <span className="block h-full" style={{ width: `${(scores[g] / MAX_SCORE) * 100}%`, background: GROUP_COLOR[g] }} />
              </span>
              <span className="w-7 text-right tabular-nums">{scores[g]}</span>
            </li>
          ))}
        </ul>
      </div>
      {careersFor(result.code).map(({ group, careers }) => (
        <section key={group} className="uno-panel space-y-2 p-3">
          <h3 className="flex items-center gap-2">
            <span className={cn("uno-title grid size-8 place-items-center rounded-lg border-2 text-[color:var(--u-ink)]", INK)} style={{ background: GROUP_COLOR[group] }}>{group.toUpperCase()}</span>
            <span className="uno-title text-lg leading-tight">{GROUP_INFO[group].name}</span>
          </h3>
          <p className="text-xs opacity-80">{GROUP_INFO[group].blurb}</p>
          <ul className="flex flex-wrap gap-1.5">
            {careers.map((c) => <li key={c} className={cn("rounded-full border-2 bg-[color:var(--u-pop)] px-2.5 py-1 text-sm text-[color:var(--u-ink)]", INK)}>{c}</li>)}
          </ul>
        </section>
      ))}
      <p className="text-[11px] opacity-70">ผลนี้บอกแนวความสนใจเท่านั้น ไม่ใช่คำตัดสิน ควรปรึกษาครูแนะแนวประกอบการตัดสินใจ</p>
    </div>
  );
}

// ---- quiz: one question at a time, overview tab like the online exam ----
function Quiz({ studentId, test, onDone }: { studentId: string; test: Test; onDone: () => void }) {
  const toast = useToast();
  const submit = useSubmitGuidance();
  const [answers, setAnswers] = useState<Draft>(() => readDraft(studentId, test));
  const [idx, setIdx] = useState(() => Math.max(0, answers.findIndex((a) => a === null)));
  const [tab, setTab] = useState<"exam" | "overview">("exam");
  const answered = countAnswered(answers);
  const left = test.count - answered;
  const q = QUESTIONS[idx]!;
  const last = idx === test.count - 1;
  const goto = (k: number) => {
    setIdx(k);
    setTab("exam");
  };
  const pick = (v: number) => {
    const next = answers.map((x, i) => (i === idx ? v : x));
    setAnswers(next);
    localStorage.setItem(draftKey(studentId, test.id), JSON.stringify(next));
  };
  async function send() {
    try {
      await submit.mutateAsync({ test: test.id, answers: answers as number[] });
      localStorage.removeItem(draftKey(studentId, test.id));
      onDone();
    } catch {
      toast("ส่งคำตอบไม่สำเร็จ คำตอบยังอยู่ในเครื่อง ลองกดส่งอีกครั้งเมื่อมีสัญญาณ", "error", { durationMs: 5000 });
    }
  }
  const sendBtn = (
    <button type="button" disabled={left > 0 || submit.isPending} onClick={send} className="uno-btn h-14 w-full text-lg" style={BTN("#2fd47a")}>
      ส่งคำตอบ
    </button>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div>
        <div className="flex justify-between text-xs opacity-80"><span>ข้อ {idx + 1}/{test.count}</span><span>ตอบแล้ว {answered}/{test.count}</span></div>
        <div className="flex gap-0.5" role="group" aria-label="ความคืบหน้า">
          {QUESTIONS.map((_, k) => (
            <button key={k} type="button" onClick={() => goto(k)} aria-label={`ไปข้อ ${k + 1}`} aria-current={k === idx} className="flex h-6 min-w-0 flex-1 items-center">
              <span className={cn("w-full rounded-full transition-all", k === idx ? "h-2.5 bg-[#ffd23f]" : cn("h-1.5", answers[k] !== null ? "bg-[#2fd47a]" : "bg-black/35"))} />
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {tab === "exam" ? (
          <div className="space-y-3 pb-2">
            <div className={cn("flex items-start gap-3 rounded-2xl p-4", POP)}>
              <span aria-hidden className="uno-title text-4xl leading-[1.1] tabular-nums opacity-25">{String(idx + 1).padStart(2, "0")}</span>
              <p className="min-w-0 flex-1 pt-0.5 text-[17px] font-bold leading-snug">{q.text}</p>
            </div>
            <div role="radiogroup" aria-label={`ข้อ ${idx + 1}`} className="space-y-2.5">
              {SCALE.map((s, i) => {
                const selected = answers[idx] === s.v;
                return (
                  <button key={s.v} type="button" role="radio" aria-checked={selected} onClick={() => pick(s.v)} className={cn("uno-btn flex h-14 w-full items-center gap-3 px-3 text-left text-base", selected && "outline outline-[0.2rem] outline-white", answers[idx] !== null && !selected && "opacity-70")} style={BTN(SCALE_COLOR[i]!)}>
                    <span className={cn("grid size-8 shrink-0 place-items-center rounded-lg border-2 bg-[color:var(--u-pop)] text-sm", INK)}>{selected ? "✓" : s.v}</span>
                    {s.label}
                  </button>
                );
              })}
            </div>
            <div className="flex gap-2">
              <button type="button" disabled={idx === 0} onClick={() => setIdx(idx - 1)} className="uno-btn flex h-12 flex-1 items-center justify-center gap-1" style={BTN("#fff8e7")}><ChevronBack className="h-4 w-4" /> ข้อก่อนหน้า</button>
              {last ? <div className="flex-[2]">{sendBtn}</div> : (
                <button type="button" disabled={answers[idx] === null} onClick={() => setIdx(idx + 1)} className="uno-btn flex h-12 flex-[2] items-center justify-center gap-1" style={BTN("#ffd23f")}>ข้อถัดไป <ChevronForward className="h-4 w-4" /></button>
              )}
            </div>
          </div>
        ) : (
          <div className="uno-panel space-y-4 p-3">
            <p className="uno-title text-lg">ภาพรวม</p>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(2.75rem,1fr))] gap-2">
              {QUESTIONS.map((_, k) => (
                <button key={k} type="button" onClick={() => goto(k)} aria-label={`ข้อ ${k + 1}${answers[k] !== null ? " ตอบแล้ว" : ""}`} className={cn("uno-btn h-11 text-sm tabular-nums", k === idx && "outline outline-[0.2rem] outline-white")} style={BTN(answers[k] !== null ? "#2fd47a" : "#fff8e7")}>
                  {k + 1}
                </button>
              ))}
            </div>
            <p className="text-[11px] opacity-80">เขียว = ตอบแล้ว · ครีม = ยังไม่ตอบ</p>
            {left > 0 && <button type="button" onClick={() => goto(answers.findIndex((a) => a === null))} className="uno-btn h-11 w-full" style={BTN("#ffd23f")}>ไปข้อที่ยังไม่ตอบ</button>}
            <div className="space-y-1.5">
              {sendBtn}
              {left > 0 && <p className="text-center text-xs opacity-80">เหลืออีก {left} ข้อ</p>}
            </div>
          </div>
        )}
      </div>

      <div role="tablist" aria-label="ส่วนของหน้า" className="grid grid-cols-2 gap-2">
        {([["overview", "ภาพรวม", ListIcon], ["exam", "ข้อสอบ", DocumentTextIcon]] as const).map(([key, label, Icon]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)} className="uno-btn flex h-11 items-center justify-center gap-2" style={BTN(tab === key ? "#ffd23f" : "#fff8e7")}>
            <Icon className="h-[18px] w-[18px]" />
            {label}
            {key === "overview" && left > 0 && <span className="min-w-5 rounded-full bg-[color:var(--u-ink)] px-1.5 text-center text-[11px] font-bold leading-5 text-white" aria-label={`ยังไม่ตอบ ${left} ข้อ`}>{left}</span>}
          </button>
        ))}
      </div>
    </div>
  );
}
