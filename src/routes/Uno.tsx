import { motion, useReducedMotion } from "framer-motion";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import { Face } from "@/components/game/parts";
import { ChevronBack } from "@/components/icons";
import { useToast } from "@/components/Toast";
import { CHAT_MAX, COLORS, ROOM_TAKEN, TURN_MS, playable, type Card, type ClientMsg, type Color, type View } from "@/lib/uno";
import { newCode, useGameRoom, useTick } from "@/lib/useGameRoom";
import { cn } from "@/lib/utils";

const KEY = "helix-uno-room"; // lets a page refresh rejoin the same room
const SEAT = ["#ff7a7a", "#ffd23f", "#4fe39a", "#5cb8ff", "#c79bff", "#ff9ed1"]; // one colour per seat, in join order
const vars = (o: Record<string, string>) => o as CSSProperties;
// the colour symbol is printed on every card and on the colour indicator so colour-blind players can tell the colours apart
const SYM: Record<Color, string> = { r: "▲", y: "●", g: "■", b: "◆" };
const NAME: Record<Color, string> = { r: "แดง", y: "เหลือง", g: "เขียว", b: "น้ำเงิน" };
const FACE: Record<string, string> = { S: "⊘", R: "⇄", W: "★" };
const faceOf = (k: string) => FACE[k] ?? k;
export const BTN = (bg: string) => vars({ "--b": bg });

// ---- cards ----
function CardView({ card, dim, className, style, onClick, label }: { card: Card; dim?: boolean; className?: string; style?: CSSProperties; onClick?: () => void; label?: string }) {
  const corner = card.c === "w" ? faceOf(card.k) : `${faceOf(card.k)}\n${SYM[card.c]}`;
  const inner = (
    <>
      <span className="corner tl">{corner}</span>
      <span className="face">{faceOf(card.k)}</span>
      <span className="corner br">{corner}</span>
    </>
  );
  const props = { className: cn("uno-card", className), "data-c": card.c, "data-dim": dim ? "1" : undefined, style, "aria-label": label };
  return onClick ? <button type="button" onClick={onClick} {...props}>{inner}</button> : <div {...props}>{inner}</div>;
}

const Back = ({ className, style }: { className?: string; style?: CSSProperties }) => (
  <div className={cn("uno-card uno-back", className)} style={style} aria-hidden><span className="face">UNO</span></div>
);

const cardName = (c: Card) => `${c.c === "w" ? "" : NAME[c.c] + " "}${c.k === "S" ? "ข้าม" : c.k === "R" ? "กลับทิศ" : c.k === "W" ? "เปลี่ยนสี" : c.k}`;

// ---- the table: full-screen scene with its own top bar (the student shell's chrome would break the game feel) ----
export function Table({ title, onBack, right, children }: { title: ReactNode; onBack: () => void; right?: ReactNode; children: ReactNode }) {
  // iOS shows the page behind the safe areas (status bar, home indicator): paint them the table's top / bottom colours while it is open
  useEffect(() => {
    const els = [document.documentElement, document.body];
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    const prev = { bg: els.map((e) => e.style.background), meta: meta?.content };
    els.forEach((e) => { e.style.background = "linear-gradient(#5a30d6, #1d0f5c)"; });
    if (meta) meta.content = "#5a30d6";
    return () => { els.forEach((e, i) => { e.style.background = prev.bg[i]!; }); if (meta) meta.content = prev.meta!; };
  }, []);
  // portal to <body>: inside the teacher shell the page sits in a stacking context below the shell's header, which would cover the top bar
  return createPortal(
    <div className="uno uno-bg fixed inset-0 z-[100] flex flex-col overflow-hidden px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-[max(0.5rem,env(safe-area-inset-top))]">
      <header className="mx-auto flex w-full max-w-[34rem] items-center gap-2 pb-2 pt-1">
        <button type="button" aria-label="ย้อนกลับ" onClick={onBack} className="uno-btn grid h-10 w-10 shrink-0 place-items-center" style={BTN("#fff8e7")}>
          <ChevronBack className="h-5 w-5" />
        </button>
        <h1 className="uno-title min-w-0 flex-1 truncate text-xl leading-none">{title}</h1>
        {right}
      </header>
      <div className="relative mx-auto flex min-h-0 w-full max-w-[34rem] flex-1 flex-col gap-2.5">{children}</div>
    </div>,
    document.body,
  );
}

// ---- screens ----
export function Uno() {
  const [room, setRoom] = useState<{ code: string; create: boolean } | null>(() => {
    const c = sessionStorage.getItem(KEY);
    return c ? { code: c, create: false } : null;
  });
  const enter = (code: string, create: boolean) => { sessionStorage.setItem(KEY, code); setRoom({ code, create }); };
  const leave = () => { sessionStorage.removeItem(KEY); setRoom(null); };
  if (!room) return <Entry onCreate={() => enter(newCode(), true)} onJoin={(c) => enter(c, false)} />;
  return <Room key={room.code} room={room} onLeave={leave} onRecreate={() => enter(newCode(), true)} />;
}

function Entry({ onCreate, onJoin }: { onCreate: () => void; onJoin: (code: string) => void }) {
  const navigate = useNavigate();
  const reduce = useReducedMotion();
  const [code, setCode] = useState("");
  const ok = code.length === 5;
  const fan: Card[] = [{ id: 1, c: "r", k: "7" }, { id: 2, c: "y", k: "S" }, { id: 3, c: "w", k: "+4" }, { id: 4, c: "g", k: "R" }, { id: 5, c: "b", k: "+2" }];
  return (
    <Table title="UNO" onBack={() => navigate("/")}>
      <div className="flex flex-1 flex-col items-center justify-center gap-7">
        <div className="flex items-end justify-center" aria-hidden style={{ fontSize: "clamp(11px, 3.4vw, 15px)" }}>
          {fan.map((c, i) => (
            <motion.div key={c.id} initial={reduce ? false : { y: -60, opacity: 0, rotate: 0 }} animate={{ y: Math.abs(i - 2) * 6, opacity: 1, rotate: (i - 2) * 11 }} transition={{ type: "spring", stiffness: 300, damping: 16, delay: i * 0.08 }} className="-mx-1.5">
              <CardView card={c} />
            </motion.div>
          ))}
        </div>
        <p className="uno-title text-center text-2xl leading-tight">หมดมือก่อน<br />เป็นผู้ชนะ!</p>

        <div className="flex w-full max-w-xs flex-col gap-3">
          <button type="button" onClick={onCreate} className="uno-btn h-14 text-lg" style={BTN("#ffd23f")}>สร้างห้อง</button>
          <p className="text-center text-sm opacity-75">หรือใส่รหัสห้องของเพื่อน</p>
          <label className="relative flex justify-center gap-1.5">
            {Array.from({ length: 5 }, (_, i) => (
              <span key={i} className={cn("uno-title grid h-14 w-11 place-items-center rounded-xl border-[0.18rem] text-[1.5rem]", code[i] ? "border-[color:var(--u-ink)] bg-[color:var(--u-pop)] text-[color:var(--u-ink)]" : "border-white/30 bg-black/20")}>{code[i] ?? ""}</span>
            ))}
            <input
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5))}
              onKeyDown={(e) => e.key === "Enter" && ok && onJoin(code)}
              aria-label="รหัสห้อง 5 ตัว"
              autoCapitalize="characters"
              autoComplete="off"
              className="absolute inset-0 h-full w-full cursor-text opacity-0"
            />
          </label>
          <button type="button" disabled={!ok} onClick={() => onJoin(code)} className="uno-btn h-12" style={BTN("#4fe39a")}>เข้าห้อง</button>
        </div>
      </div>
    </Table>
  );
}

function Room({ room, onLeave, onRecreate }: { room: { code: string; create: boolean }; onLeave: () => void; onRecreate: () => void }) {
  const toast = useToast();
  const { view, offline, send, serverNow } = useGameRoom<View, ClientMsg>(
    "uno",
    room.code,
    room.create,
    (msg) => { if (room.create && msg === ROOM_TAKEN) return onRecreate(); toast(msg, "error"); onLeave(); },
    (msg) => toast(msg, "error"),
  );
  const kicked = !!view && !view.players.some((p) => p.uid === view.me);
  useEffect(() => { if (kicked) { toast("คุณถูกเตะออกจากเกม (หมดเวลาติดกัน 3 ตา)", "error"); onLeave(); } }, [kicked]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!view || kicked) {
    return (
      <Table title="UNO" onBack={onLeave}>
        <p className="uno-title m-auto text-lg opacity-80">กำลังเข้าห้อง…</p>
      </Table>
    );
  }
  return view.status === "lobby"
    ? <Lobby view={view} code={room.code} send={send} onLeave={onLeave} offline={offline} />
    : <Play view={view} code={room.code} send={send} serverNow={serverNow} onLeave={onLeave} offline={offline} />;
}

export const Offline = () => <p className="uno-title rounded-full bg-[color:var(--u-r)] px-3 py-1 text-center text-xs">หลุดการเชื่อมต่อ กำลังต่อใหม่…</p>;

// ---- chat (kept only in the room's memory: gone when the room closes) ----
function Chat({ view, send, side }: { view: View; send: (m: ClientMsg) => void; side?: boolean }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [seen, setSeen] = useState(0);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { if (open) { setSeen(view.chat.length); end.current?.scrollIntoView({ block: "end" }); } }, [open, view.chat.length]);
  const unread = open ? 0 : Math.max(0, view.chat.length - seen);
  const submit = () => { const t = text.trim(); if (!t) return; send({ t: "chat", text: t }); setText(""); };
  return (
    <>
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className={cn("uno-btn relative h-10 px-3 text-sm", side && "ml-auto")} style={BTN("#fff8e7")}>
        แชต
        {unread > 0 && <span className="uno-title absolute -right-1.5 -top-2 grid h-5 min-w-5 place-items-center rounded-full border-2 border-[color:var(--u-ink)] bg-[color:var(--u-r)] px-1 text-[11px] text-white">{unread}</span>}
      </button>
      {open && (
        <div className="uno-panel absolute inset-x-0 bottom-0 z-40 flex max-h-[55%] flex-col gap-2 bg-[#2a1478]/95 p-3 backdrop-blur" role="dialog" aria-label="แชต">
          <div className="flex items-center justify-between">
            <span className="uno-title">แชต</span>
            <button type="button" onClick={() => setOpen(false)} className="uno-btn h-8 px-3 text-sm" style={BTN("#fff8e7")}>ปิด</button>
          </div>
          <div className="min-h-[5rem] flex-1 overflow-y-auto text-sm" aria-live="polite">
            {view.chat.length ? view.chat.map((m, i) => (
              <p key={i} className="break-words py-0.5"><b className={cn(m.uid === view.me && "text-[color:var(--u-y)]")}>{m.uid === view.me ? "คุณ" : m.name}</b> {m.text}</p>
            )) : <p className="opacity-60">ยังไม่มีข้อความ</p>}
            <div ref={end} />
          </div>
          <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="flex gap-2">
            <input value={text} onChange={(e) => setText(e.target.value.slice(0, CHAT_MAX))} maxLength={CHAT_MAX} placeholder="พิมพ์ข้อความ" aria-label="ข้อความ" className="h-10 min-w-0 flex-1 rounded-xl border-2 border-[color:var(--u-ink)] bg-[color:var(--u-pop)] px-3 text-base text-[color:var(--u-ink)] outline-none" />
            <button type="submit" disabled={!text.trim()} className="uno-btn h-10 px-4 text-sm" style={BTN("#4fe39a")}>ส่ง</button>
          </form>
        </div>
      )}
    </>
  );
}

function Lobby({ view, code, send, onLeave, offline }: { view: View; code: string; send: (m: ClientMsg) => void; onLeave: () => void; offline: boolean }) {
  const toast = useToast();
  const reduce = useReducedMotion();
  const owner = view.owner === view.me;
  const copy = () => navigator.clipboard?.writeText(code).then(() => toast("คัดลอกรหัสแล้ว"), () => {});
  return (
    <Table title="ห้องรอเล่น" onBack={onLeave} right={<Chat view={view} send={send} />}>
      {offline && <Offline />}
      <div className="flex flex-1 flex-col items-center justify-center gap-6 overflow-y-auto">
        <div className="flex flex-col items-center gap-3">
          <p className="text-sm opacity-75">ส่งรหัสนี้ให้เพื่อน</p>
          <button type="button" onClick={copy} aria-label={`รหัสห้อง ${code} แตะเพื่อคัดลอก`} className="flex gap-1.5">
            {[...code].map((ch, i) => (
              <motion.span key={i} initial={reduce ? false : { y: -30, opacity: 0, rotate: -8 }} animate={{ y: 0, opacity: 1, rotate: [-3, 2, -2, 3, -1][i]! }} transition={{ type: "spring", stiffness: 420, damping: 18, delay: i * 0.07 }} className="uno-title grid h-16 w-12 place-items-center rounded-xl border-[0.2rem] border-[color:var(--u-ink)] bg-[color:var(--u-pop)] text-[2rem] text-[color:var(--u-ink)] shadow-[0_0.25rem_0_var(--u-ink)]">{ch}</motion.span>
            ))}
          </button>
          <p className="text-xs opacity-60">แตะรหัสเพื่อคัดลอก</p>
        </div>

        <ul className="grid w-full max-w-sm grid-cols-2 gap-2.5">
          {Array.from({ length: Math.max(4, view.players.length) }, (_, i) => {
            const p = view.players[i];
            return p ? (
              <li key={p.uid} className="uno-panel flex items-center gap-2.5 p-2.5">
                <Face name={p.name} av={p.av} className={cn("uno-title grid h-10 w-10 shrink-0 place-items-center rounded-full border-2 border-[color:var(--u-ink)] text-lg text-[color:var(--u-ink)]", !p.online && "opacity-45")} style={{ background: SEAT[i] }} />
                <span className="min-w-0">
                  <span className="uno-title block truncate text-sm leading-tight">{p.uid === view.me ? "คุณ" : p.name}</span>
                  <span className="block text-[11px] opacity-75">{p.uid === view.owner ? "เจ้าของห้อง" : p.online ? "พร้อม" : "หลุด"}</span>
                </span>
              </li>
            ) : (
              <li key={i} className="grid h-[3.75rem] place-items-center rounded-2xl border-2 border-dashed border-white/25 text-xs opacity-70">รอเพื่อน…</li>
            );
          })}
        </ul>

        {owner ? (
          <button type="button" disabled={view.players.length < 2} onClick={() => send({ t: "start" })} className="uno-btn h-14 w-full max-w-sm text-lg" style={BTN("#ffd23f")}>
            {view.players.length < 2 ? "รอเพื่อนอย่างน้อย 1 คน" : "เริ่มเกม"}
          </button>
        ) : (
          <p className="uno-title text-base opacity-85">รอเจ้าของห้องเริ่มเกม…</p>
        )}
      </div>
    </Table>
  );
}

// ---- play ----
function Seat({ p, i, active, me }: { p: View["players"][number]; i: number; active: boolean; me: boolean }) {
  return (
    <div className={cn("relative flex w-[4.4rem] shrink-0 flex-col items-center gap-0.5 rounded-2xl px-1 pb-1 pt-1.5 transition-colors", active ? "bg-white/25 ring-[3px] ring-white" : "bg-black/20", active && "uno-pulse")}>
      <Face name={p.name} av={p.av} className={cn("uno-title grid h-9 w-9 place-items-center rounded-full border-2 border-[color:var(--u-ink)] text-base text-[color:var(--u-ink)]", !p.online && "opacity-40")} style={{ background: SEAT[i] }} />
      <span className="max-w-full truncate text-[11px] leading-tight">{me ? "คุณ" : p.name}</span>
      <span className="uno-title flex items-center gap-1 text-sm leading-none tabular-nums" aria-label={`${p.count} ใบในมือ`}>
        <span className="inline-block h-3.5 w-2.5 rounded-[3px] border border-white bg-[color:var(--u-ink)]" aria-hidden />{p.count}
      </span>
      {p.count === 1 && <span className="uno-title uno-pulse absolute -right-1.5 -top-2 rotate-12 rounded-full border-2 border-[color:var(--u-ink)] bg-[color:var(--u-r)] px-1.5 text-[11px] leading-5">UNO!</span>}
    </div>
  );
}

function Play({ view, code, send, serverNow, onLeave, offline }: { view: View; code: string; send: (m: ClientMsg) => void; serverNow: () => number; onLeave: () => void; offline: boolean }) {
  useTick(1000);
  const reduce = useReducedMotion();
  const ended = view.status === "ended";
  const current = view.players[view.turn];
  const myTurn = !ended && current?.uid === view.me;
  const me = view.players.find((p) => p.uid === view.me)!;
  const [wild, setWild] = useState<number | null>(null);
  const [shake, setShake] = useState(0);
  const prev = useRef(view.hand.length);
  const top = view.top!;

  useEffect(() => { if (!myTurn) setWild(null); }, [myTurn]);
  // cards piling into my hand (a penalty): shake the hand
  useEffect(() => { if (view.hand.length >= prev.current + 2) setShake((n) => n + 1); prev.current = view.hand.length; }, [view.hand.length]);

  const can = (c: Card) => myTurn && (view.drew === null || view.drew === c.id) && playable(view.hand, c, top, view.color);
  const tapCard = (c: Card) => {
    if (!can(c)) return;
    if (c.c === "w") setWild(c.id);
    else send({ t: "play", id: c.id });
  };
  const choose = (color: Color) => { if (wild !== null) send({ t: "play", id: wild, color }); setWild(null); };

  const left = Math.max(0, Math.ceil((view.deadline - serverNow()) / 1000));
  const pct = ended ? 0 : Math.min(100, (left / (TURN_MS / 1000)) * 100);
  const ownerOnline = view.players.find((p) => p.uid === view.owner)?.online ?? false;
  const canAgain = view.owner === view.me || !ownerOnline;
  const winner = view.players.find((p) => p.uid === view.winner);
  const target = view.players.find((p) => p.uid === view.unoTarget);

  return (
    <Table
      title={<span className="flex items-center gap-2">UNO <span className="uno-title rounded-lg border-2 border-[color:var(--u-ink)] bg-[color:var(--u-pop)] px-1.5 text-sm tracking-widest text-[color:var(--u-ink)]">{code}</span></span>}
      onBack={onLeave}
      right={<Chat view={view} send={send} side />}
    >
      {offline && <Offline />}
      <div className="flex justify-center gap-1.5 overflow-x-auto px-1 pb-1 pt-2" role="list">
        {view.players.map((p, i) => <div key={p.uid} role="listitem"><Seat p={p} i={i} active={!ended && i === view.turn} me={p.uid === view.me} /></div>)}
      </div>

      <div className="flex items-center gap-2" role="timer" aria-live="off">
        <span className={cn("uno-title shrink-0 text-sm", myTurn && "text-[color:var(--u-y)]")}>{ended ? "จบเกม" : myTurn ? "ตาของคุณ" : `ตา ${current?.name ?? ""}`}</span>
        <span className="h-2.5 flex-1 overflow-hidden rounded-full border-2 border-[color:var(--u-ink)] bg-black/35">
          <span className="block h-full rounded-full transition-[width] duration-1000 ease-linear" style={{ width: `${pct}%`, background: left <= 10 ? "var(--u-r)" : "var(--u-y)" }} />
        </span>
        <span className={cn("uno-title w-8 shrink-0 text-right text-sm tabular-nums", !ended && left <= 10 && "text-[color:var(--u-r)]")}>{ended ? "" : left}</span>
      </div>

      <div className="flex flex-1 flex-col items-center justify-center gap-3" style={{ fontSize: "clamp(12px, 3.8vw, 17px)" }}>
        <div className="flex items-center justify-center gap-[1.6em]">
          <button
            type="button"
            disabled={!myTurn || view.drew !== null}
            onClick={() => send({ t: "draw" })}
            aria-label={`จั่วไพ่ เหลือในกอง ${view.deck} ใบ`}
            className={cn("relative rounded-[0.7em] disabled:cursor-default", myTurn && view.drew === null && "uno-pulse")}
          >
            <Back className="-rotate-3" />
            <Back className="absolute inset-0 -z-10 translate-x-[0.25em] translate-y-[0.2em] rotate-2" />
            <span className="uno-title absolute -bottom-2 left-1/2 -translate-x-1/2 rounded-full border-2 border-[color:var(--u-ink)] bg-[color:var(--u-pop)] px-2 text-xs text-[color:var(--u-ink)]">{view.deck}</span>
          </button>

          <div className="relative">
            <motion.div
              key={top.id}
              initial={reduce ? false : { y: -90, scale: 1.25, rotate: -25, opacity: 0 }}
              animate={{ y: 0, scale: 1, rotate: 5, opacity: 1 }}
              transition={{ type: "spring", stiffness: 380, damping: 17 }}
              className="rounded-[0.7em]"
              style={{ boxShadow: `0 0 0 0.35em var(--u-${view.color}), 0 0 1.4em 0.2em var(--u-${view.color})` }}
            >
              <CardView card={top} label={`ไพ่บนกอง ${cardName(top)}`} />
            </motion.div>
            <span className="uno-title absolute -right-[1.1em] -top-[0.9em] grid h-[2.3em] w-[2.3em] place-items-center rounded-full border-[0.18em] border-[color:var(--u-ink)] text-[1.05em] text-[color:var(--u-ink)]" style={{ background: `var(--u-${view.color})` }} aria-label={`สีปัจจุบัน ${NAME[view.color]}`}>{SYM[view.color]}</span>
          </div>
          <span className="uno-title text-[2.2em] leading-none opacity-80" aria-label={view.dir === 1 ? "หมุนตามเข็ม" : "หมุนทวนเข็ม"}>{view.dir === 1 ? "↻" : "↺"}</span>
        </div>
        <p className="min-h-[1.5rem] max-w-full truncate text-center text-sm opacity-90" style={{ fontSize: "0.9rem" }}>
          {myTurn && view.drew !== null ? "ลงไพ่ที่จั่วมา หรือเก็บไว้" : myTurn ? "ลงไพ่ หรือแตะกองเพื่อจั่ว" : view.last}
        </p>
      </div>

      <div className="flex min-h-[3rem] items-center justify-center gap-2.5">
        {!ended && target && target.uid !== view.me && (
          <button type="button" onClick={() => send({ t: "catch" })} className="uno-btn uno-pulse h-12 flex-1 text-base" style={BTN("#ff4b4b")}>จับ UNO! {target.name}</button>
        )}
        {!ended && me.count <= 2 && !me.said && (
          <button type="button" onClick={() => send({ t: "uno" })} className="uno-btn uno-pulse h-12 flex-1 text-lg" style={BTN("#ffd23f")}>UNO!</button>
        )}
        {myTurn && view.drew !== null && (
          <button type="button" onClick={() => send({ t: "pass" })} className="uno-btn h-12 flex-1 text-base" style={BTN("#fff8e7")}>เก็บไว้ ไม่ลง</button>
        )}
      </div>

      <div key={shake} className={cn("-mx-3 overflow-x-auto px-3 pb-3 pt-3", shake > 0 && "uno-shake")} style={{ fontSize: "clamp(12px, 3.8vw, 16px)" }} aria-label="ไพ่ในมือของคุณ">
        <div className="flex w-max min-w-full justify-center">
          {view.hand.map((c, i) => {
            const ok = can(c);
            return (
              <motion.div key={c.id} layout={!reduce} initial={reduce ? false : { y: 40, opacity: 0 }} animate={{ y: ok ? -10 : 0, opacity: 1 }} transition={{ type: "spring", stiffness: 420, damping: 24, delay: Math.min(i, 8) * 0.02 }} style={{ marginLeft: i ? "-1.5em" : 0, zIndex: i }}>
                <CardView card={c} dim={myTurn && !ok} onClick={() => tapCard(c)} label={`${cardName(c)}${ok ? " ลงได้" : ""}`} />
              </motion.div>
            );
          })}
          {!view.hand.length && <span className="uno-title py-8 text-sm opacity-70">ไม่มีไพ่ในมือ</span>}
        </div>
      </div>

      {wild !== null && (
        <div className="absolute inset-0 z-30 grid place-items-center rounded-2xl bg-black/60 p-4 backdrop-blur-[2px]" role="dialog" aria-label="เลือกสี">
          <div className="uno-panel w-full max-w-xs bg-[#2a1478] p-4 text-center">
            <p className="uno-title text-xl">เลือกสี</p>
            <div className="mt-3 grid grid-cols-2 gap-3">
              {COLORS.map((c) => (
                <button key={c} type="button" onClick={() => choose(c)} className="uno-btn h-16 text-base" style={BTN(`var(--u-${c})`)}>
                  <span className="text-xl">{SYM[c]}</span> {NAME[c]}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => setWild(null)} className="mt-3 text-sm underline opacity-80">ยกเลิก</button>
          </div>
        </div>
      )}

      {ended && (
        <div className="absolute inset-0 z-30 grid place-items-center rounded-2xl bg-black/60 p-4 backdrop-blur-[3px]">
          <div className="uno-panel w-full max-w-xs bg-[#2a1478] p-5 text-center">
            <motion.p initial={reduce ? false : { scale: 0.4, rotate: -12 }} animate={{ scale: 1, rotate: -3 }} transition={{ type: "spring", stiffness: 300, damping: 12 }} className="uno-title text-4xl leading-none text-[color:var(--u-y)]">
              {winner?.uid === view.me ? "คุณชนะ!" : "จบเกม"}
            </motion.p>
            {winner && winner.uid !== view.me && <p className="uno-title mt-2 text-lg">{winner.name} ชนะ</p>}
            <ul className="mt-4 flex flex-col gap-1.5 text-left">
              {[...view.players].sort((a, b) => a.count - b.count).map((p) => (
                <li key={p.uid} className={cn("flex items-center gap-2 rounded-xl px-3 py-1.5", p.uid === view.winner ? "bg-[color:var(--u-y)] text-[color:var(--u-ink)]" : "bg-black/25")}>
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold">{p.uid === view.me ? "คุณ" : p.name}</span>
                  <span className="uno-title text-sm tabular-nums">{p.count ? `เหลือ ${p.count} ใบ` : "หมดมือ"}</span>
                </li>
              ))}
            </ul>
            {canAgain
              ? <button type="button" onClick={() => send({ t: "again" })} className="uno-btn mt-5 h-12 w-full" style={BTN("#4fe39a")}>เล่นอีกรอบ</button>
              : <p className="mt-5 text-sm opacity-80">รอเจ้าของห้องเริ่มรอบใหม่…</p>}
            <button type="button" onClick={onLeave} className="uno-btn mt-3 h-11 w-full text-sm" style={BTN("#fff8e7")}>ออกจากห้อง</button>
          </div>
        </div>
      )}
    </Table>
  );
}
