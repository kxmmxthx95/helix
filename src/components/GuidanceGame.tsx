import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { ChevronBack, ChevronForward, LockIcon } from "@/components/icons";
import { Radar, scoresOf, when } from "@/components/GuidanceResult";
import { useToast } from "@/components/Toast";
import { useGuidanceResults, useSubmitGuidance } from "@/hooks/useGuidance";
import type { GuidanceResult } from "@/lib/database.types";
import { GROUPS, GROUP_COLOR, GROUP_INFO, MAX_SCORE, QUESTIONS, SCALE, TESTS, careersFor, type Group } from "@/lib/guidance";
import "./GuidanceGame.css";

const test = TESTS[0];
const islands = ["ทุ่งกังหัน", "อ่าวปะการัง", "สวนซากุระ", "นครเวลา", "ยอดเขาดาว", "ปราสาทรุ้ง"];
const stages = test.count / islands.length;
const art = (name: string | number) => `/game/riasec/${name}.webp`;
type Draft = (number | null)[];
type Page = "map" | "island" | "play" | "reward" | "result";

function readDraft(key: string): Draft {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null");
    if (Array.isArray(v) && v.length === test.count && v.every((x) => x === null || (Number.isInteger(x) && x >= 1 && x <= 5))) return v;
  } catch { /* Ignore invalid drafts. */ }
  return Array(test.count).fill(null);
}

export function GuidanceGame({ studentId }: { studentId: string }) {
  return <Adventure key={studentId} studentId={studentId} />;
}

function Adventure({ studentId }: { studentId: string }) {
  const navigate = useNavigate();
  const toast = useToast();
  const results = useGuidanceResults(studentId);
  const history = (results.data ?? []).filter(r => r.test === test.id);
  const submit = useSubmitGuidance();
  const key = `helix-guidance-draft:${test.id}:${studentId}`;
  const [answers, setAnswers] = useState<Draft>(() => readDraft(key));
  const [page, setPage] = useState<Page>("map");
  const [idx, setIdx] = useState(0);
  const [opened, setOpened] = useState(false);
  const [moving, setMoving] = useState(false);
  const [saved, setSaved] = useState(true);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const stars = answers.filter(Boolean).length;
  const full = stars === test.count;
  const first = answers.indexOf(null);
  const current = full ? islands.length - 1 : Math.floor(first / stages);
  const island = Math.floor(idx / stages);
  const start = island * stages;
  const section = answers.slice(start, start + stages);
  const remaining = section.indexOf(null);
  const total = section.filter(Boolean).length;

  function visit(i: number) {
    setIdx(i * stages);
    setPage("island");
  }

  function play(i: number) {
    setIdx(i);
    setPage("play");
  }

  function chest() {
    setOpened(false);
    setPage("reward");
  }

  function pick(value: number) {
    if (moving) return;
    const next = answers.slice();
    next[idx] = value;
    setAnswers(next);
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setSaved(true);
    } catch { setSaved(false); }
    setMoving(true);
    timer.current = window.setTimeout(() => {
      setMoving(false);
      const updated = next.slice(start, start + stages);
      const following = updated.indexOf(null, idx - start + 1);
      const pending = following < 0 ? updated.indexOf(null) : following;
      if (answers[idx] !== null) setPage("island");
      else if (pending !== -1) setIdx(start + pending);
      else chest();
    }, 420);
  }

  async function send() {
    if (!full || submit.isPending) return;
    try {
      await submit.mutateAsync({ test: test.id, answers: answers as number[] });
    } catch {
      toast("ส่งคำตอบไม่สำเร็จ ลองส่งอีกครั้งเมื่อมีสัญญาณ", "error", { durationMs: 5000 });
      return;
    }
    try { localStorage.removeItem(key); } catch { toast("ล้างคำตอบในเครื่องไม่สำเร็จ", "error"); }
    setAnswers(Array(test.count).fill(null));
    setSaved(true);
    setPage("result");
  }

  const back = () => {
    if (page === "map") navigate("/");
    else if (page === "play") setPage("island");
    else setPage("map");
  };
  const title = page === "map" ? "แผนที่ผจญภัย" : page === "result" ? "ผลการผจญภัย"
    : page === "reward" && full ? "หีบแห่งอาชีพ" : `เกาะ ${island + 1} · ${islands[island]}`;
  return createPortal(
    <div className="quest" key={page}>
      <div className="q-clouds" aria-hidden="true" />
      <div className="q-screen">
        <header>
          <button className="q-btn" aria-label={page === "map" ? "กลับหน้าหลัก" : page === "play" ? "กลับหน้าด่าน" : "กลับแผนที่"} disabled={moving || submit.isPending} onClick={back}><ChevronBack className="size-6" /></button>
          <h1>{title}</h1>
          <span className="q-score"><img src={art("star")} alt="ดาว" key={stars} />{page === "result" ? test.count : stars}/{test.count}</span>
        </header>
        {!saved && <p role="alert" className="q-paper">บันทึกในเครื่องไม่ได้ อย่าปิดหน้านี้ก่อนส่งคำตอบ</p>}
        {page === "map" && <>
          <div className="q-logo">
            <h2>ผจญภัย<span>ค้นหาอาชีพ</span></h2>
            <p>{test.title} · {test.minutes} นาที</p>
          </div>
          <div className="q-world">
            <svg aria-hidden="true" viewBox="0 0 100 100" preserveAspectRatio="none">
              <path d="M25 19 Q50 1 75 13 C101 29 94 49 75 47 Q50 40 25 53 C2 60 1 90 25 86 Q51 72 75 80" />
            </svg>
            {islands.map((name, i) => {
              const count = answers.slice(i * stages, (i + 1) * stages).filter(Boolean).length;
              const locked = i > current && !count;
              return <button key={name} className="q-isle" disabled={locked} aria-current={i === current && !full}
                aria-label={`เกาะ ${i + 1} ${name} ${locked ? "ยังไม่เปิด" : count + "/" + stages}`} onClick={() => visit(i)}>
                <img src={art("isle" + (i + 1))} alt="" />
                {locked && <img className="q-mist" src={art("cloud")} alt="" />}
                <span>{locked ? <LockIcon className="size-3.5" /> : count === stages ? "✓" : i + 1} {name}</span>
              </button>;
            })}
          </div>
          <div className="q-dock">
            <img src={art("guide")} alt="" />
            <div>
              <p>{full ? "ครบทั้ง 6 เกาะแล้ว!" : `เกาะ ${current + 1} · ${islands[current]}`}</p>
              <button className="q-btn primary" onClick={() => full ? chest() : stars ? play(first) : visit(0)}>
                {full ? "ไปยังหีบทอง" : stars ? "ผจญภัยต่อ" : "เริ่มผจญภัย"} <ChevronForward className="size-5" />
              </button>
            </div>
          </div>
          {history[0] && <button className="q-link" onClick={() => setPage("result")}>ดูผลล่าสุด · {history[0].code}</button>}
        </>}
        {(page === "island" || page === "play") && <>
          <div className="q-track" aria-label="ด่านในเกาะ">
            {section.map((a, i) => <button key={i} disabled={moving} onClick={() => play(start + i)} aria-label={`ไปข้อ ${start + i + 1}${a ? " ตอบแล้ว" : ""}`} aria-current={page === "play" && start + i === idx}>
              {a ? <img src={art("star")} alt="" /> : i + 1}
            </button>)}
          </div>
          <div className="q-land"><img src={art("isle" + (island + 1))} alt="" /></div>
          {page === "island" ? <>
            <div className="q-paper q-intro">
              <img src={art("guide")} alt="" />
              <h2>{islands[island]} · {total}/{stages}</h2>
              <p>เลือกหน้าที่ตรงกับความรู้สึกของคุณ<br />ไม่มีถูกหรือผิด ทุกคำตอบได้ 1 ดาว</p>
              <p>แตะด่านด้านบนเพื่อย้อนแก้คำตอบได้</p>
              {saved && <small>เก็บคำตอบไว้ในเครื่อง กลับมาเล่นต่อได้</small>}
            </div>
            <button className="q-btn primary" onClick={() => full ? chest() : remaining < 0 ? setPage("map") : play(start + remaining)}>
              {full ? "ไปยังหีบทอง" : remaining < 0 ? "กลับแผนที่" : total ? "เล่นต่อ" : "เริ่มเลย"}
            </button>
          </> : <>
            <div className="q-paper q-dialog" key={idx}>
              <span>ข้อ {idx + 1}/{test.count}</span>
              <img alt="" src={art(idx + 1)} />
              <h2>{QUESTIONS[idx]!.text}</h2>
            </div>
            <div className="q-choices" role="group" aria-label="เลือกความรู้สึก">
              <span className="sr-only" role="status">ข้อ {idx + 1} {QUESTIONS[idx]!.text}</span>
              <p>คุณชอบแค่ไหน?</p>
              <div>{SCALE.map(s => <button key={s.v} aria-pressed={answers[idx] === s.v} aria-disabled={moving} onClick={() => pick(s.v)}>
                <img src={art("face" + s.v)} alt="" />{s.label}
              </button>)}</div>
            </div>
            <div className="q-nav">
              <button disabled={!idx || moving} onClick={() => play(idx - 1)}><ChevronBack className="size-4" />ข้อก่อนหน้า</button>
              <button disabled={moving} onClick={() => setPage("map")}>แผนที่เกาะ</button>
            </div>
          </>}
        </>}
        {page === "reward" && <div className="q-treasure">
          {opened && <Celebration />}
          <h2>{full ? "พิชิตครบ 6 เกาะ!" : "พิชิต" + islands[island] + "!"}</h2>
          <img key={String(opened)} src={art(opened ? "open" : full ? "gold" : "chest")} alt="" />
          <p aria-live="polite">{opened ? full ? "สะสมครบ 48 ดาวแล้ว!" : `ปลดล็อกเกาะ ${current + 1} · ${islands[current]}` : `สะสมได้ ${stars} ดาว`}</p>
          {!opened ? <button className="q-btn primary" onClick={() => setOpened(true)}>{full ? "เปิดหีบทอง" : "เปิดหีบสมบัติ"}</button>
            : full ? <button className="q-btn primary" disabled={submit.isPending} onClick={send}>{submit.isPending ? "กำลังส่ง…" : "ส่งคำตอบและดูผล"}</button>
            : <button className="q-btn primary" onClick={back}>กลับแผนที่</button>}
          {full && <button className="q-link" disabled={submit.isPending} onClick={back}>ตรวจคำตอบบนแผนที่</button>}
        </div>}
        {page === "result" && !results.isError && history.length > 0 && <Results history={history} onStart={() => stars ? back() : visit(0)} draft={stars > 0} />}
        {(page === "result" || page === "map") && (results.isError || (page === "result" && !history.length)) &&
          <button className="q-link" onClick={() => void results.refetch()}>โหลดผลอีกครั้ง</button>}
      </div>
    </div>, document.body
  );
}

function Celebration() {
  return <div className="q-confetti" aria-hidden="true">
    {Array.from({ length: 24 }, (_, i) => <i key={i} style={{ left: (i * 37) % 100 + "%", animationDelay: (i % 7) * 80 + "ms" }} />)}
  </div>;
}

function Results({ history, onStart, draft }: { history: GuidanceResult[]; onStart: () => void; draft: boolean }) {
  const [picked, setPicked] = useState("");
  const result = history.find(r => r.id === picked) ?? history[0]!;
  const scores = scoresOf(result);
  const hero = result.code[0]!.toLowerCase() as Group;
  return <>
    <Celebration />
    <div className="q-hero" key={result.id}>
      <img src={art(hero)} alt="" />
      <div className="q-paper">
        <p>รหัสความสนใจ · {when(result.created_at)}</p>
        <strong aria-label={`รหัส ${result.code}`}>{result.code}</strong>
        <h2>{GROUP_INFO[hero].name}</h2>
        <p>{GROUP_INFO[hero].blurb}</p>
      </div>
    </div>
    {history.length > 1 && <select className="q-paper" aria-label="ประวัติการทำ" value={result.id} onChange={e => setPicked(e.target.value)}>
      {history.map(r => <option key={r.id} value={r.id}>{when(r.created_at)} · {r.code}</option>)}
    </select>}
    <div className="q-stats">
      <h2>ความสนใจทั้ง 6 ด้าน</h2>
      <Radar scores={scores} game />
      {[...GROUPS].sort((a,b) => scores[b] - scores[a]).map(g => <div key={g}>
        <span>{g.toUpperCase()} · {GROUP_INFO[g].name}</span>
        <span><i style={{width: scores[g] / MAX_SCORE * 100 + "%", background: GROUP_COLOR[g]}} /></span>
        <b>{scores[g]}</b>
      </div>)}
    </div>
    <section className="q-paper q-careers">
      <h2>อาชีพที่น่าลองสำรวจ</h2>
      {careersFor(result.code).map(({group,careers}) => <div key={group}>
        <h3>{group.toUpperCase()} · {GROUP_INFO[group].name}</h3>
        <p>{GROUP_INFO[group].blurb}</p>
        <b>{careers.join(" · ")}</b>
      </div>)}
      <small>ผลนี้บอกแนวความสนใจเท่านั้น ควรปรึกษาครูแนะแนวประกอบการตัดสินใจ</small>
    </section>
    <button className="q-btn primary" onClick={onStart}>{draft ? "กลับไปเล่นต่อ" : "ทำอีกครั้ง"}</button>
  </>;
}
