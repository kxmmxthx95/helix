import { useEffect, useState } from "react";
import { MakrukPiece, KIND_NAME } from "@/components/game/MakrukPieces";
import { Face } from "@/components/game/parts";
import { useToast } from "@/components/Toast";
import { ROOM_TAKEN, TURN_MS, type ClientMsg, type Kind, type View } from "@/lib/makruk";
import { newCode, useGameRoom, useTick } from "@/lib/useGameRoom";
import { cn } from "@/lib/utils";
import { Entry, Lobby } from "@/routes/Hos";
import { BTN, Offline, Table } from "@/routes/Uno";

// Thai chess (หมากรุกไทย), Thai-warrior x cyberpunk pieces. Reuses UNO's table look (.uno*), Hos's entry/lobby screens and the shared room hook; the board is .mk-* in index.css.

const KEY = "helix-makruk-room"; // lets a page refresh rejoin the same room
const SIDE_NAME = ["ทอง", "ชมพู"];
const TITLE = "หมากรุกไทย";

export function Makruk() {
  const [room, setRoom] = useState<{ code: string; create: boolean } | null>(() => {
    const c = sessionStorage.getItem(KEY);
    return c ? { code: c, create: false } : null;
  });
  const enter = (code: string, create: boolean) => { sessionStorage.setItem(KEY, code); setRoom({ code, create }); };
  const leave = () => { sessionStorage.removeItem(KEY); setRoom(null); };
  if (!room) return <Entry title={TITLE} tagline={<>นักรบสยามไซเบอร์<br />รุกขุนให้จน!</>} onCreate={() => enter(newCode(), true)} onJoin={(c) => enter(c, false)} />;
  return <Room key={room.code} room={room} onLeave={leave} onRecreate={() => enter(newCode(), true)} />;
}

function Room({ room, onLeave, onRecreate }: { room: { code: string; create: boolean }; onLeave: () => void; onRecreate: () => void }) {
  const toast = useToast();
  const { view, offline, send, serverNow } = useGameRoom<View, ClientMsg>(
    "makruk",
    room.code,
    room.create,
    (msg) => { if (room.create && msg === ROOM_TAKEN) return onRecreate(); toast(msg, "error"); onLeave(); },
    (msg) => toast(msg, "error"),
  );
  if (!view) return <Table title={TITLE} onBack={onLeave}><p className="uno-title m-auto text-lg opacity-80">กำลังเข้าห้อง…</p></Table>;
  if (view.status === "lobby") return <Lobby code={room.code} onLeave={onLeave} offline={offline} />;
  return <Play view={view} code={room.code} send={send} serverNow={serverNow} onLeave={onLeave} offline={offline} />;
}

const count = (board: View["board"], s: string) => board.filter((c) => c && c[0] === s).length;

function Play({ view, code, send, serverNow, onLeave, offline }: { view: View; code: string; send: (m: ClientMsg) => void; serverNow: () => number; onLeave: () => void; offline: boolean }) {
  useTick(1000);
  const ended = view.status === "ended";
  const myTurn = !ended && view.turn === view.me;
  const opp = 1 - view.me;
  const flip = view.me === 1; // my side is always at the bottom
  const [sel, setSel] = useState<number | null>(null);
  const [asking, setAsking] = useState(false);
  const confirmOpen = asking && !ended; // the game ending (e.g. the opponent resigns first) closes the dialog
  useEffect(() => {
    if (!confirmOpen) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setAsking(false);
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [confirmOpen]);
  // a new position (or turn) clears the selection
  const stamp = `${view.turn}.${view.status}.${view.last.join(",")}`;
  useEffect(() => setSel(null), [stamp]);

  const origins = new Set(view.moves.map((m) => m[0]));
  const targets = new Set(sel === null ? [] : view.moves.filter((m) => m[0] === sel).map((m) => m[1]));
  const checkedKing = view.check ? view.board.indexOf(view.turn === 0 ? "aK" : "bK") : -1;

  const tap = (i: number) => {
    if (!myTurn) return;
    if (sel !== null && targets.has(i)) { send({ t: "move", from: sel, to: i }); return setSel(null); }
    setSel(i === sel || !origins.has(i) ? null : i);
  };

  const left = Math.max(0, Math.ceil((view.deadline - serverNow()) / 1000));
  const pct = ended ? 0 : Math.min(100, (left / (TURN_MS / 1000)) * 100);
  const me = view.players[view.me]!;
  const winner = view.winner === null ? null : view.players[view.winner];
  const order = Array.from({ length: 64 }, (_, k) => (flip ? 63 - k : k));

  const Who = ({ i }: { i: number }) => (
    <div className={cn("flex items-center gap-2 rounded-2xl px-3 py-1.5", !ended && view.turn === i ? "bg-white/25 ring-[3px] ring-white" : "bg-black/20")}>
      <span className="h-8 w-8 shrink-0"><MakrukPiece cell={i === 0 ? "aK" : "bK"} /></span>
      <Face name={view.players[i]!.name} av={view.players[i]!.av} className={cn("uno-title grid h-8 w-8 shrink-0 place-items-center rounded-full border-2 border-[color:var(--u-ink)] bg-white/80 text-sm text-[color:var(--u-ink)]", !view.players[i]!.online && "opacity-45")} />
      <span className={cn("min-w-0 flex-1 truncate text-sm font-semibold", !view.players[i]!.online && "opacity-45")}>{i === view.me ? "คุณ" : view.players[i]!.name} · {SIDE_NAME[i]}</span>
      {view.players[i]!.strikes > 0 && <span className="text-xs text-[color:var(--u-r)]">หมดเวลา {view.players[i]!.strikes}/3</span>}
      <span className="uno-title text-sm tabular-nums" aria-label="จำนวนหมาก">{count(view.board, i === 0 ? "a" : "b")}</span>
    </div>
  );

  return (
    <Table
      title={<span className="flex items-center gap-2">{TITLE} <span className="uno-title rounded-lg border-2 border-[color:var(--u-ink)] bg-[color:var(--u-pop)] px-1.5 text-sm tracking-widest text-[color:var(--u-ink)]">{code}</span></span>}
      onBack={onLeave}
    >
      {offline && <Offline />}
      <Who i={opp} />
      <div className="flex items-center gap-2" role="timer" aria-live="off">
        <span className={cn("uno-title shrink-0 text-sm", myTurn && "text-[color:var(--u-y)]")}>{ended ? "จบเกม" : myTurn ? "ตาของคุณ" : `ตา ${view.players[view.turn]!.name}`}</span>
        <span className="h-2.5 flex-1 overflow-hidden rounded-full border-2 border-[color:var(--u-ink)] bg-black/35">
          <span className="block h-full rounded-full transition-[width] duration-1000 ease-linear" style={{ width: `${pct}%`, background: left <= 15 ? "var(--u-r)" : "var(--u-y)" }} />
        </span>
        <span className={cn("uno-title w-8 shrink-0 text-right text-sm tabular-nums", !ended && left <= 15 && "text-[color:var(--u-r)]")}>{ended ? "" : left}</span>
      </div>

      <div className="flex flex-1 items-center justify-center">
        <div className="mk-board" role="grid" aria-label="กระดานหมากรุกไทย">
          {order.map((i) => {
            const c = view.board[i]!;
            const hot = myTurn && (sel !== null ? targets.has(i) : origins.has(i));
            const cls = cn("mk-sq", ((i >> 3) + (i & 7)) % 2 ? "mk-dark" : "mk-light", i === checkedKing && "mk-chk", view.last.includes(i) && "mk-last", sel === i && "mk-sel", hot && "mk-hot");
            const label = `แถว ${8 - (i >> 3)} ช่อง ${(i & 7) + 1}${c ? ` ${KIND_NAME[c[1] as Kind]}${SIDE_NAME[c[0] === "a" ? 0 : 1]}` : ""}`;
            return (
              <button key={i} type="button" role="gridcell" disabled={!myTurn || (!hot && sel !== i && !origins.has(i))} onClick={() => tap(i)} className={cls} aria-label={label}>
                {c && <MakrukPiece cell={c} />}
              </button>
            );
          })}
        </div>
      </div>

      <p className={cn("min-h-[1.25rem] text-center text-sm opacity-90", view.check && !ended && "font-semibold text-[color:var(--u-r)] opacity-100")}>
        {ended ? "" : view.check ? (myTurn ? "ขุนของคุณถูกรุก!" : "รุก! คู่ต่อสู้ต้องแก้") : myTurn ? (sel !== null ? "แตะช่องปลายทาง (แตะหมากเดิมเพื่อยกเลิก)" : "เลือกหมากที่จะเดิน") : "รอคู่ต่อสู้…"}
      </p>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1"><Who i={view.me} /></div>
        {!ended && <button type="button" onClick={() => setAsking(true)} className="uno-btn h-11 shrink-0 px-4 text-sm" style={BTN("#fff8e7")}>ยอมแพ้</button>}
      </div>

      {confirmOpen && (
        <div className="absolute inset-0 z-30 grid place-items-center rounded-2xl bg-black/60 p-4 backdrop-blur-[3px]" onClick={() => setAsking(false)}>
          <div role="alertdialog" aria-modal="true" aria-labelledby="mk-resign" className="uno-panel w-full max-w-xs bg-[#2a1478] p-5 text-center" onClick={(e) => e.stopPropagation()}>
            <p id="mk-resign" className="uno-title text-2xl leading-tight">ยอมแพ้เกมนี้?</p>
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
            <button type="button" disabled={me.again} onClick={() => send({ t: "again" })} className="uno-btn mt-5 h-12 w-full" style={BTN("#4fe39a")}>{me.again ? "รอคู่ต่อสู้ตอบรับ…" : "เล่นอีกรอบ (สลับฝ่าย)"}</button>
            <button type="button" onClick={onLeave} className="uno-btn mt-3 h-11 w-full text-sm" style={BTN("#fff8e7")}>ออกจากห้อง</button>
          </div>
        </div>
      )}
    </Table>
  );
}
