import { useEffect, useState, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Face } from "@/components/game/parts";
import { useToast } from "@/components/Toast";
import { ROOM_TAKEN, TURN_MS, type Cell, type ClientMsg, type View } from "@/lib/hos";
import { newCode, useGameRoom, useTick } from "@/lib/useGameRoom";
import { cn } from "@/lib/utils";
import { BTN, Offline, Table } from "@/routes/Uno";

// Thai checkers (หมากฮอสไทย). Reuses UNO's full-screen table look (.uno*) and the shared room hook; the board itself is .hos-* in index.css.

const KEY = "helix-hos-room"; // lets a page refresh rejoin the same room
const SIDE_NAME = ["ขาว", "ดำ"];

export function Hos() {
  const [room, setRoom] = useState<{ code: string; create: boolean } | null>(() => {
    const c = sessionStorage.getItem(KEY);
    return c ? { code: c, create: false } : null;
  });
  const enter = (code: string, create: boolean) => { sessionStorage.setItem(KEY, code); setRoom({ code, create }); };
  const leave = () => { sessionStorage.removeItem(KEY); setRoom(null); };
  if (!room) return <Entry title="หมากฮอส" tagline={<>กินหมากให้หมด<br />หรือปิดทางเดิน!</>} onCreate={() => enter(newCode(), true)} onJoin={(c) => enter(c, false)} />;
  return <Room key={room.code} room={room} onLeave={leave} onRecreate={() => enter(newCode(), true)} />;
}

/** Entry + lobby screens are shared with Thai chess (Makruk.tsx). */
export function Entry({ title, tagline, onCreate, onJoin }: { title: string; tagline: ReactNode; onCreate: () => void; onJoin: (code: string) => void }) {
  const navigate = useNavigate();
  const [code, setCode] = useState("");
  const ok = code.length === 5;
  return (
    <Table title={title} onBack={() => navigate("/")}>
      <div className="flex flex-1 flex-col items-center justify-center gap-7">
        <p className="uno-title text-center text-2xl leading-tight">{tagline}</p>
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
    "hos",
    room.code,
    room.create,
    (msg) => { if (room.create && msg === ROOM_TAKEN) return onRecreate(); toast(msg, "error"); onLeave(); },
    (msg) => toast(msg, "error"),
  );
  if (!view) return <Table title="หมากฮอส" onBack={onLeave}><p className="uno-title m-auto text-lg opacity-80">กำลังเข้าห้อง…</p></Table>;
  if (view.status === "lobby") return <Lobby code={room.code} onLeave={onLeave} offline={offline} />;
  return <Play view={view} code={room.code} send={send} serverNow={serverNow} onLeave={onLeave} offline={offline} />;
}

export function Lobby({ code, onLeave, offline }: { code: string; onLeave: () => void; offline: boolean }) {
  const toast = useToast();
  const copy = () => navigator.clipboard?.writeText(code).then(() => toast("คัดลอกรหัสแล้ว"), () => {});
  return (
    <Table title="ห้องรอเล่น" onBack={onLeave}>
      {offline && <Offline />}
      <div className="flex flex-1 flex-col items-center justify-center gap-4">
        <p className="text-sm opacity-75">ส่งรหัสนี้ให้เพื่อน เกมเริ่มเมื่อเพื่อนเข้าห้อง</p>
        <button type="button" onClick={copy} aria-label={`รหัสห้อง ${code} แตะเพื่อคัดลอก`} className="flex gap-1.5">
          {[...code].map((ch, i) => (
            <span key={i} className="uno-title grid h-16 w-12 place-items-center rounded-xl border-[0.2rem] border-[color:var(--u-ink)] bg-[color:var(--u-pop)] text-[2rem] text-[color:var(--u-ink)] shadow-[0_0.25rem_0_var(--u-ink)]">{ch}</span>
          ))}
        </button>
        <p className="text-xs opacity-60">แตะรหัสเพื่อคัดลอก</p>
        <p className="uno-title text-base opacity-85">รอเพื่อน…</p>
      </div>
    </Table>
  );
}

const piece = (c: Cell) => (c ? c.toLowerCase() : "");
const count = (board: Cell[], s: string) => board.filter((c) => piece(c) === s).length;

function Play({ view, code, send, serverNow, onLeave, offline }: { view: View; code: string; send: (m: ClientMsg) => void; serverNow: () => number; onLeave: () => void; offline: boolean }) {
  useTick(1000);
  const ended = view.status === "ended";
  const myTurn = !ended && view.turn === view.me;
  const opp = 1 - view.me;
  const flip = view.me === 1; // my side is always at the bottom
  const [sel, setSel] = useState<number[]>([]);
  const [asking, setAsking] = useState(false);
  const confirmOpen = asking && !ended; // the game ending (e.g. the opponent resigns first) closes the dialog
  useEffect(() => {
    if (!confirmOpen) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setAsking(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [confirmOpen]);
  // a new position (or turn) clears a half-built capture chain
  const stamp = `${view.turn}.${view.status}.${view.last.join(",")}`;
  useEffect(() => setSel([]), [stamp]);

  const next = view.moves.filter((m) => sel.every((s, i) => m[i] === s));
  const origins = new Set(view.moves.map((m) => m[0]));
  const targets = new Set(sel.length ? next.map((m) => m[sel.length]) : []);

  const tap = (i: number) => {
    if (!myTurn) return;
    if (!sel.length || (sel.length === 1 && origins.has(i))) return setSel(sel[0] === i ? [] : origins.has(i) ? [i] : []);
    if (!targets.has(i)) return;
    const path = [...sel, i];
    if (view.moves.some((m) => m.length === path.length && m.every((s, k) => s === path[k]))) { send({ t: "move", path }); setSel([]); }
    else setSel(path);
  };

  const left = Math.max(0, Math.ceil((view.deadline - serverNow()) / 1000));
  const pct = ended ? 0 : Math.min(100, (left / (TURN_MS / 1000)) * 100);
  const me = view.players[view.me]!;
  const winner = view.winner === null ? null : view.players[view.winner];
  const order = Array.from({ length: 64 }, (_, k) => (flip ? 63 - k : k));

  const Who = ({ i }: { i: number }) => (
    <div className={cn("flex items-center gap-2 rounded-2xl px-3 py-1.5", !ended && view.turn === i ? "bg-white/25 ring-[3px] ring-white" : "bg-black/20")}>
      <span className="hos-piece h-7 w-7 shrink-0" data-s={i === 0 ? "a" : "b"} aria-hidden />
      <Face name={view.players[i]!.name} av={view.players[i]!.av} className={cn("uno-title grid h-8 w-8 shrink-0 place-items-center rounded-full border-2 border-[color:var(--u-ink)] bg-white/80 text-sm text-[color:var(--u-ink)]", !view.players[i]!.online && "opacity-45")} />
      <span className={cn("min-w-0 flex-1 truncate text-sm font-semibold", !view.players[i]!.online && "opacity-45")}>{i === view.me ? "คุณ" : view.players[i]!.name} · {SIDE_NAME[i]}</span>
      {view.players[i]!.strikes > 0 && <span className="text-xs text-[color:var(--u-r)]">หมดเวลา {view.players[i]!.strikes}/3</span>}
      <span className="uno-title text-sm tabular-nums">{count(view.board, i === 0 ? "a" : "b")}</span>
    </div>
  );

  return (
    <Table
      title={<span className="flex items-center gap-2">หมากฮอส <span className="uno-title rounded-lg border-2 border-[color:var(--u-ink)] bg-[color:var(--u-pop)] px-1.5 text-sm tracking-widest text-[color:var(--u-ink)]">{code}</span></span>}
      onBack={onLeave}
    >
      {offline && <Offline />}
      <Who i={opp} />
      <div className="flex items-center gap-2" role="timer" aria-live="off">
        <span className={cn("uno-title shrink-0 text-sm", myTurn && "text-[color:var(--u-y)]")}>{ended ? "จบเกม" : myTurn ? "ตาของคุณ" : `ตา ${view.players[view.turn]!.name}`}</span>
        <span className="h-2.5 flex-1 overflow-hidden rounded-full border-2 border-[color:var(--u-ink)] bg-black/35">
          <span className="block h-full rounded-full transition-[width] duration-1000 ease-linear" style={{ width: `${pct}%`, background: left <= 10 ? "var(--u-r)" : "var(--u-y)" }} />
        </span>
        <span className={cn("uno-title w-8 shrink-0 text-right text-sm tabular-nums", !ended && left <= 10 && "text-[color:var(--u-r)]")}>{ended ? "" : left}</span>
      </div>

      <div className="flex flex-1 items-center justify-center">
        <div className="hos-board" role="grid" aria-label="กระดานหมากฮอส">
          {order.map((i) => {
            const dark = ((i >> 3) + (i & 7)) % 2 === 1;
            const c = view.board[i]!;
            const hot = myTurn && (sel.length ? targets.has(i) : origins.has(i));
            const cls = cn("hos-sq", dark ? "hos-dark" : "hos-light", view.last.includes(i) && "hos-last", sel.includes(i) && "hos-sel", hot && "hos-hot");
            const inner = c && <span className="hos-piece" data-s={piece(c)} data-k={c === "A" || c === "B" ? "1" : undefined} />;
            return dark
              ? <button key={i} type="button" role="gridcell" disabled={!hot && !sel.includes(i)} onClick={() => tap(i)} className={cls} aria-label={`แถว ${(i >> 3) + 1} ช่อง ${(i & 7) + 1}`}>{inner}</button>
              : <div key={i} role="gridcell" className={cls} />;
          })}
        </div>
      </div>

      <p className="min-h-[1.25rem] text-center text-sm opacity-90">
        {myTurn ? (sel.length ? "แตะช่องปลายทาง (แตะหมากเดิมเพื่อยกเลิก)" : view.moves[0] && view.moves.some((m) => m.length > 2 || Math.abs((m[0]! >> 3) - (m[1]! >> 3)) > 1) ? "ต้องกิน! เลือกหมากที่กินได้" : "เลือกหมากที่จะเดิน") : ended ? "" : "รอคู่ต่อสู้…"}
      </p>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1"><Who i={view.me} /></div>
        {!ended && <button type="button" onClick={() => setAsking(true)} className="uno-btn h-11 shrink-0 px-4 text-sm" style={BTN("#fff8e7")}>ยอมแพ้</button>}
      </div>

      {confirmOpen && (
        <div className="absolute inset-0 z-30 grid place-items-center rounded-2xl bg-black/60 p-4 backdrop-blur-[3px]" onClick={() => setAsking(false)}>
          <div role="alertdialog" aria-modal="true" aria-labelledby="hos-resign" className="uno-panel w-full max-w-xs bg-[#2a1478] p-5 text-center" onClick={(e) => e.stopPropagation()}>
            <p id="hos-resign" className="uno-title text-2xl leading-tight">ยอมแพ้เกมนี้?</p>
            <p className="mt-2 text-sm opacity-85">คุณจะแพ้ทันที</p>
            <button type="button" onClick={() => { setAsking(false); send({ t: "resign" }); }} className="uno-btn mt-5 h-12 w-full" style={BTN("#ff4b4b")}>ยอมแพ้</button>
            <button type="button" autoFocus onClick={() => setAsking(false)} className="uno-btn mt-3 h-11 w-full text-sm" style={BTN("#fff8e7")}>เล่นต่อ</button>
          </div>
        </div>
      )}

      {ended && (
        <div className="absolute inset-0 z-30 grid place-items-center rounded-2xl bg-black/60 p-4 backdrop-blur-[3px]">
          <div className="uno-panel w-full max-w-xs bg-[#2a1478] p-5 text-center">
            <p className="uno-title text-4xl leading-none text-[color:var(--u-y)]">{!winner ? "เสมอ" : view.winner === view.me ? "คุณชนะ!" : "คุณแพ้"}</p>
            <p className="mt-2 text-sm opacity-85">{winner && view.winner !== view.me ? `${winner.name} ชนะ · ` : ""}{view.why}</p>
            <button type="button" disabled={me.again} onClick={() => send({ t: "again" })} className="uno-btn mt-5 h-12 w-full" style={BTN("#4fe39a")}>{me.again ? "รอคู่ต่อสู้ตอบรับ…" : "เล่นอีกรอบ (สลับสี)"}</button>
            <button type="button" onClick={onLeave} className="uno-btn mt-3 h-11 w-full text-sm" style={BTN("#fff8e7")}>ออกจากห้อง</button>
          </div>
        </div>
      )}
    </Table>
  );
}
