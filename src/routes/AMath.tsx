import { motion, useReducedMotion } from "framer-motion";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as RPointerEvent, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { ChevronBack } from "@/components/icons";
import { useToast } from "@/components/Toast";
import { CHOICES, PREMIUM, ROOM_TAKEN, SIZE, TILE_PTS, TURN_MS, CENTER, checkMove, showFace, type ClientMsg, type Placement, type ServerMsg, type Tile, type View } from "@/lib/amath";
import { supabase } from "@/lib/supabase";
import { cn } from "@/lib/utils";

const KEY = "helix-amath-room"; // lets a page refresh rejoin the same room
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => CODE_CHARS[b % CODE_CHARS.length]).join("");
const SEAT = ["#ff6252", "#ffc93c", "#4fb6ff", "#45e0a0"]; // one colour per seat, in join order
const face = (sym: string) => showFace(sym) || "?";
const vars = (o: Record<string, string>) => o as CSSProperties;
const KEY_GOLD = vars({ "--k": "var(--am-gold)", "--k-edge": "var(--am-gold-edge)" });
const KEY_MINT = vars({ "--k": "var(--am-mint)", "--k-edge": "var(--am-mint-edge)" });
const KEY_WOOD = vars({ "--k": "var(--am-wood-1)", "--k-edge": "var(--am-wood-3)", "--k-ink": "var(--am-ivory)" });

// ---- connection ----
function useRoom(code: string, create: boolean, onFatal: (msg: string) => void, onError: (msg: string) => void) {
  const [view, setView] = useState<View | null>(null);
  const [offline, setOffline] = useState(false);
  const ws = useRef<WebSocket | null>(null);
  const skew = useRef(0);
  const cb = useRef({ onFatal, onError });
  cb.current = { onFatal, onError };

  useEffect(() => {
    let dead = false, retry: number | undefined, creating = create;
    const base = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, "").replace(/^http/, "ws");
    async function open() {
      const token = (await supabase.auth.getSession()).data.session?.access_token;
      if (dead) return;
      if (!base || !token) { dead = true; return cb.current.onFatal("เชื่อมต่อเซิร์ฟเวอร์ไม่ได้"); }
      // the token travels as a WebSocket subprotocol: browsers cannot set Authorization here and a URL would end up in logs
      const s = new WebSocket(`${base}/amath?code=${code}${creating ? "&create=1" : ""}`, ["amath", token]);
      ws.current = s;
      s.onopen = () => { creating = false; setOffline(false); };
      s.onmessage = (e) => {
        const m = JSON.parse(e.data) as ServerMsg;
        if (m.t === "state") { skew.current = m.view.now - Date.now(); setView(m.view); }
        else if (m.t === "error") cb.current.onError(m.msg);
        else { dead = true; cb.current.onFatal(m.msg); }
      };
      s.onclose = () => { if (!dead) { setOffline(true); retry = window.setTimeout(open, 1500); } };
    }
    void open();
    return () => { dead = true; window.clearTimeout(retry); ws.current?.close(); };
  }, [code, create]);

  const send = (m: ClientMsg) => { if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(m)); };
  return { view, offline, send, serverNow: () => Date.now() + skew.current };
}

function useTick(ms: number) {
  const [, set] = useState(0);
  useEffect(() => { const t = window.setInterval(() => set((n) => n + 1), ms); return () => window.clearInterval(t); }, [ms]);
}

// ---- the table: full-screen felt scene with its own top bar (the student shell's chrome would break the game feel) ----
function Table({ title, onBack, right, children }: { title: ReactNode; onBack: () => void; right?: ReactNode; children: ReactNode }) {
  return (
    <div className="amath am-felt fixed inset-0 z-[100] flex flex-col overflow-hidden px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-[max(0.5rem,env(safe-area-inset-top))]">
      <header className="mx-auto flex w-full max-w-[34rem] items-center gap-2 pb-2 pt-1">
        <button type="button" aria-label="ย้อนกลับ" onClick={onBack} className="am-key grid h-10 w-10 shrink-0 place-items-center" style={KEY_WOOD}>
          <ChevronBack className="h-5 w-5" />
        </button>
        <h1 className="am-display min-w-0 flex-1 truncate text-xl leading-none">{title}</h1>
        {right}
      </header>
      <div className="mx-auto flex min-h-0 w-full max-w-[34rem] flex-1 flex-col gap-2.5">{children}</div>
    </div>
  );
}

const Drop = ({ children, i, tilt, className, style }: { children: ReactNode; i: number; tilt: number; className?: string; style?: CSSProperties }) => {
  const reduce = useReducedMotion();
  return (
    <motion.span
      initial={reduce ? false : { y: -36, opacity: 0, rotate: -8 }}
      animate={{ y: 0, opacity: 1, rotate: tilt }}
      transition={{ type: "spring", stiffness: 420, damping: 18, delay: i * 0.07 }}
      className={className}
      style={style}
    >
      {children}
    </motion.span>
  );
};

// ---- screens ----
export function AMath() {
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
  const [code, setCode] = useState("");
  const ok = code.length === 5;
  return (
    <Table title="เอแมท" onBack={() => navigate("/")}>
      <div className="flex flex-1 flex-col items-center justify-center gap-7">
        <div className="flex items-end gap-1.5" aria-hidden>
          {["8", "+", "2", "=", "10"].map((s, i) => (
            <Drop key={i} i={i} tilt={[-4, 3, -2, 4, -3][i]!} className="am-tile grid h-14 min-w-12 place-items-center px-2 leading-none" style={{ fontSize: "1.9rem" }}>
              {face(s)}
            </Drop>
          ))}
        </div>
        <p className="am-display text-center text-2xl leading-tight">ต่อสมการ<br />ให้ได้คะแนนสูงสุด</p>

        <div className="flex w-full max-w-xs flex-col gap-3">
          <button type="button" onClick={onCreate} className="am-key h-14 text-lg" style={KEY_GOLD}>สร้างห้อง</button>
          <p className="am-display text-center text-sm opacity-70">หรือใส่รหัสห้องของเพื่อน</p>
          <label className="relative flex justify-center gap-1.5">
            {Array.from({ length: 5 }, (_, i) => (
              <span key={i} className={cn("grid h-14 w-11 place-items-center text-[1.6rem]", code[i] ? "am-tile" : "am-slot")} style={{ fontSize: "1.6rem" }}>{code[i] ?? ""}</span>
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
          <button type="button" disabled={!ok} onClick={() => onJoin(code)} className="am-key h-12" style={KEY_MINT}>เข้าห้อง</button>
        </div>
      </div>
    </Table>
  );
}

function Room({ room, onLeave, onRecreate }: { room: { code: string; create: boolean }; onLeave: () => void; onRecreate: () => void }) {
  const toast = useToast();
  const { view, offline, send, serverNow } = useRoom(
    room.code,
    room.create,
    (msg) => { if (room.create && msg === ROOM_TAKEN) return onRecreate(); toast(msg, "error"); onLeave(); },
    (msg) => toast(msg, "error"),
  );
  if (!view) {
    return (
      <Table title="เอแมท" onBack={onLeave}>
        <p className="am-display m-auto text-lg opacity-80">กำลังเข้าห้อง…</p>
      </Table>
    );
  }
  return view.status === "lobby"
    ? <Lobby view={view} code={room.code} send={send} onLeave={onLeave} offline={offline} />
    : <Play view={view} code={room.code} send={send} serverNow={serverNow} onLeave={onLeave} offline={offline} />;
}

const Offline = () => <p className="am-display rounded-full bg-[color:var(--am-coral)] px-3 py-1 text-center text-xs text-white">หลุดการเชื่อมต่อ กำลังต่อใหม่…</p>;

function Lobby({ view, code, send, onLeave, offline }: { view: View; code: string; send: (m: ClientMsg) => void; onLeave: () => void; offline: boolean }) {
  const toast = useToast();
  const owner = view.owner === view.me;
  const copy = () => navigator.clipboard?.writeText(code).then(() => toast("คัดลอกรหัสแล้ว"), () => {});
  return (
    <Table title="ห้องรอเล่น" onBack={onLeave}>
      {offline && <Offline />}
      <div className="flex flex-1 flex-col items-center justify-center gap-6">
        <div className="flex flex-col items-center gap-3">
          <p className="am-display text-sm opacity-70">ส่งรหัสนี้ให้เพื่อน</p>
          <button type="button" onClick={copy} aria-label={`รหัสห้อง ${code} แตะเพื่อคัดลอก`} className="flex gap-1.5">
            {[...code].map((ch, i) => (
              <Drop key={i} i={i} tilt={[-3, 2, -2, 3, -1][i]!} className="am-tile grid h-16 w-12 place-items-center" style={{ fontSize: "2rem" }}>{ch}</Drop>
            ))}
          </button>
          <p className="text-xs opacity-60">แตะรหัสเพื่อคัดลอก</p>
        </div>

        <ul className="grid w-full max-w-sm grid-cols-2 gap-2.5">
          {Array.from({ length: 4 }, (_, i) => {
            const p = view.players[i];
            return p ? (
              <li key={p.uid} className="am-wood flex items-center gap-2.5 rounded-2xl p-2.5" style={vars({ "--seat": SEAT[i]! })}>
                <span className={cn("am-display grid h-10 w-10 shrink-0 place-items-center rounded-full text-lg text-[color:var(--am-ink)]", !p.online && "opacity-45")} style={{ background: "var(--seat)" }}>{p.name.slice(0, 1)}</span>
                <span className="min-w-0">
                  <span className="am-display block truncate text-sm leading-tight">{p.uid === view.me ? "คุณ" : p.name}</span>
                  <span className="block text-[11px] opacity-75">{p.uid === view.owner ? "เจ้าของห้อง" : p.online ? "พร้อม" : "หลุด"}</span>
                </span>
              </li>
            ) : (
              <li key={i} className="am-slot grid h-[3.75rem] place-items-center rounded-2xl text-xs !font-medium" style={{ fontSize: "0.75rem" }}>รอเพื่อน…</li>
            );
          })}
        </ul>

        {owner ? (
          <button type="button" disabled={view.players.length < 2} onClick={() => send({ t: "start" })} className="am-key h-14 w-full max-w-sm text-lg" style={KEY_GOLD}>
            {view.players.length < 2 ? "รอเพื่อนอย่างน้อย 1 คน" : "เริ่มเกม"}
          </button>
        ) : (
          <p className="am-display text-base opacity-80">รอเจ้าของห้องเริ่มเกม…</p>
        )}
      </div>
    </Table>
  );
}

// ---- play ----
type Placed = Record<number, { id: number; as?: string }>;
type Src = { kind: "rack"; id: number } | { kind: "cell"; idx: number };

function Score({ v }: { v: number }) {
  const prev = useRef(v);
  const [pop, setPop] = useState(0);
  useEffect(() => {
    if (v > prev.current) { setPop(v - prev.current); const t = window.setTimeout(() => setPop(0), 1300); prev.current = v; return () => window.clearTimeout(t); }
    prev.current = v;
  }, [v]);
  return (
    <span className="relative inline-block">
      <span className="am-display text-[1.35rem] leading-none tabular-nums">{v}</span>
      {pop > 0 && (
        <motion.span key={v} initial={{ opacity: 1, y: 0, scale: 1.2 }} animate={{ opacity: 0, y: -26, scale: 1 }} transition={{ duration: 1.2 }} className="am-display pointer-events-none absolute -top-1 left-full ml-1 text-sm text-[color:var(--am-mint)]">+{pop}</motion.span>
      )}
    </span>
  );
}

function Seat({ p, i, active }: { p: View["players"][number]; i: number; active: boolean }) {
  return (
    <div className={cn("relative flex min-w-0 flex-1 flex-col items-center gap-0.5 rounded-2xl px-1 pb-1.5 pt-1.5 transition-colors", active ? "bg-black/35 ring-2" : "bg-black/15")} style={vars({ "--seat": SEAT[i]!, "--tw-ring-color": SEAT[i]! })}>
      <span className={cn("am-display grid h-8 w-8 place-items-center rounded-full text-base text-[color:var(--am-ink)] transition-opacity", !p.online && "opacity-40")} style={{ background: "var(--seat)" }}>{p.name.slice(0, 1)}</span>
      <span className="max-w-full truncate text-[11px] leading-tight opacity-90">{p.name}</span>
      <Score v={p.score} />
      <span className="flex h-1.5 gap-[2px]" aria-label={`${p.count} ตัวในมือ`}>
        {Array.from({ length: p.count }, (_, k) => <i key={k} className="block h-1.5 w-1.5 rounded-[1px] bg-[color:var(--am-ivory)] opacity-70" />)}
      </span>
    </div>
  );
}

function Play({ view, code, send, serverNow, onLeave, offline }: { view: View; code: string; send: (m: ClientMsg) => void; serverNow: () => number; onLeave: () => void; offline: boolean }) {
  useTick(1000);
  const reduce = useReducedMotion();
  const ended = view.status === "ended";
  const current = view.players[view.turn];
  const myTurn = !ended && current?.uid === view.me;
  const [placed, setPlaced] = useState<Placed>({});
  const [sel, setSel] = useState<number | null>(null);
  const [picking, setPicking] = useState<number | null>(null);
  const [swapIds, setSwapIds] = useState<number[] | null>(null);
  const [zoom, setZoom] = useState(false);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [drag, setDrag] = useState<{ label: string; x: number; y: number } | null>(null);
  const rackById = useMemo(() => new Map(view.rack.map((t) => [t.id, t])), [view.rack]);

  // a new state: forget tiles that were played or are no longer ours; nothing pending outside my turn
  useEffect(() => {
    if (!myTurn) { setPlaced({}); setSel(null); setPicking(null); setSwapIds(null); return; }
    setPlaced((prev) => {
      const keep = Object.entries(prev).filter(([k, v]) => !view.board[+k] && rackById.has(v.id));
      return keep.length === Object.keys(prev).length ? prev : Object.fromEntries(keep);
    });
  }, [view, myTurn, rackById]);

  const placements: Placement[] = Object.entries(placed).map(([k, v]) => ({ r: Math.floor(+k / SIZE), c: +k % SIZE, id: v.id, as: v.as }));
  const check = useMemo(() => (placements.length ? checkMove(view.board, view.rack, placements) : null), [placed, view.board, view.rack]); // eslint-disable-line react-hooks/exhaustive-deps
  const onBoard = new Set(Object.values(placed).map((v) => v.id));
  const rack = view.rack.filter((t) => !onBoard.has(t.id));

  const put = (id: number, idx: number) => {
    if (!myTurn || view.board[idx] || placed[idx]) return;
    setPlaced((p) => ({ ...Object.fromEntries(Object.entries(p).filter(([, v]) => v.id !== id)), [idx]: { id } }));
    setSel(null);
    const t = rackById.get(id);
    if (t && CHOICES[t.sym]) setPicking(idx);
  };
  const move = (from: number, to: number) => {
    if (view.board[to] || placed[to]) return;
    setPlaced((p) => { const n = { ...p, [to]: p[from]! }; delete n[from]; return n; });
    if (picking === from) setPicking(to);
  };
  const back = (idx: number) => {
    setPlaced((p) => { const n = { ...p }; delete n[idx]; return n; });
    if (picking === idx) setPicking(null);
  };

  const tapRack = (id: number) => {
    if (!myTurn) return;
    if (swapIds) setSwapIds((s) => (s!.includes(id) ? s!.filter((x) => x !== id) : [...s!, id]));
    else setSel((s) => (s === id ? null : id));
  };
  const tap = (src: Src) => {
    if (src.kind === "rack") return tapRack(src.id);
    const t = rackById.get(placed[src.idx]!.id);
    if (t && CHOICES[t.sym]) setPicking(src.idx);
    else back(src.idx);
  };

  // Pointer Events for both mouse and touch: a press that barely moves is a tap, otherwise a drag dropped on a board cell or the rack.
  const down = (e: RPointerEvent, src: Src, label: string) => {
    if (!myTurn) return;
    if (swapIds && src.kind === "rack") return tapRack(src.id);
    const sx = e.clientX, sy = e.clientY;
    let moved = false;
    const mv = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
      moved = true;
      setDrag({ label, x: ev.clientX, y: ev.clientY });
    };
    const stop = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", stop); setDrag(null); };
    const up = (ev: PointerEvent) => {
      stop();
      if (!moved) return tap(src);
      const hit = document.elementFromPoint(ev.clientX, ev.clientY);
      const cell = hit?.closest<HTMLElement>("[data-cell]");
      if (cell) {
        const to = Number(cell.dataset.cell);
        return src.kind === "rack" ? put(src.id, to) : move(src.idx, to);
      }
      if (src.kind === "cell" && hit?.closest("[data-rack]")) back(src.idx);
    };
    window.addEventListener("pointermove", mv);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", stop);
  };
  const keyTap = (e: KeyboardEvent, fn: () => void) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fn(); } };

  const left = Math.max(0, Math.ceil((view.deadline - serverNow()) / 1000));
  const pct = ended ? 0 : Math.min(100, (left / (TURN_MS / 1000)) * 100);
  const sorted = [...view.players].map((p, i) => ({ p, i })).sort((a, b) => b.p.score - a.p.score);
  const pickTile = picking !== null ? rackById.get(placed[picking]?.id ?? -1) : undefined;
  const owner = view.owner === view.me;

  return (
    <Table
      title={<span className="flex items-center gap-2">เอแมท <span className="am-tile inline-grid h-6 place-items-center px-1.5 text-[0.8rem] tracking-widest" style={{ fontSize: "0.8rem" }}>{code}</span></span>}
      onBack={onLeave}
      right={
        <>
          <button type="button" onClick={() => setZoom((z) => !z)} aria-pressed={zoom} className="am-key h-10 px-3 text-sm" style={zoom ? KEY_GOLD : KEY_WOOD}>ซูม</button>
          {owner && !ended && <button type="button" onClick={() => setConfirmEnd(true)} className="am-key h-10 px-3 text-sm" style={KEY_WOOD}>จบเกม</button>}
        </>
      }
    >
      {offline && <Offline />}
      <div className="flex gap-1.5">
        {view.players.map((p, i) => <Seat key={p.uid} p={p} i={i} active={!ended && i === view.turn} />)}
      </div>

      <div className="flex items-center gap-2" role="timer" aria-live="off">
        <span className={cn("am-display shrink-0 text-sm", myTurn && "text-[color:var(--am-gold)]")}>{ended ? "จบเกม" : myTurn ? "ตาของคุณ" : `ตา ${current?.name ?? ""}`}</span>
        <span className="h-2 flex-1 overflow-hidden rounded-full bg-black/35">
          <span className="block h-full rounded-full transition-[width] duration-1000 ease-linear" style={{ width: `${pct}%`, background: left <= 15 ? "var(--am-coral)" : "var(--am-gold)" }} />
        </span>
        <span className={cn("am-display w-10 shrink-0 text-right text-sm tabular-nums", !ended && left <= 15 && "text-[color:var(--am-coral)]")}>{ended ? "" : `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`}</span>
        <span className="am-display shrink-0 text-xs opacity-70" title="ตัวในกอง">กอง {view.bag}</span>
      </div>

      <div className="relative min-h-0 flex-1">
        <div className={cn("[container-type:size] absolute inset-0", zoom ? "overflow-auto" : "grid place-items-center")}>
          <div className="am-wood m-auto rounded-[0.9rem] p-[1.6%]" style={{ width: zoom ? "calc(min(100cqw, 100cqh) * 1.9)" : "min(100cqw, 100cqh)", aspectRatio: "1", containerType: "inline-size" }} role="grid" aria-label="กระดานเอแมท">
            <div className="grid h-full w-full gap-[1px] rounded-[0.5rem] bg-black/25 p-[1px]" style={{ gridTemplateColumns: `repeat(${SIZE}, minmax(0, 1fr))` }}>
              {view.board.map((c, idx) => {
                const p = placed[idx];
                const t = p && rackById.get(p.id);
                const prem = PREMIUM[idx]!;
                const empty = !c && !p;
                return (
                  <div
                    key={idx}
                    data-cell={idx}
                    role={empty ? "button" : undefined}
                    tabIndex={empty && sel !== null ? 0 : undefined}
                    aria-label={empty ? `แถว ${Math.floor(idx / SIZE) + 1} คอลัมน์ ${(idx % SIZE) + 1}` : undefined}
                    onClick={() => sel !== null && put(sel, idx)}
                    onKeyDown={(e) => empty && sel !== null && keyTap(e, () => put(sel, idx))}
                    className="relative aspect-square"
                  >
                    {c ? (
                      <motion.div
                        initial={reduce ? false : { scale: 1.4, y: -6, opacity: 0 }}
                        animate={{ scale: 1, y: 0, opacity: 1 }}
                        transition={{ type: "spring", stiffness: 520, damping: 20 }}
                        className="am-tile absolute inset-[3%] grid place-items-center leading-none [font-size:3.9cqw]"
                      >
                        {face(c.face)}
                      </motion.div>
                    ) : p && t ? (
                      <div
                        onPointerDown={(e) => down(e, { kind: "cell", idx }, face(p.as ?? t.sym))}
                        className={cn("am-tile am-tile-pending absolute inset-[3%] z-10 grid touch-none select-none place-items-center leading-none [font-size:3.9cqw]", picking === idx && "ring-2 ring-[color:var(--am-gold)]")}
                      >
                        {face(p.as ?? t.sym)}
                      </div>
                    ) : (
                      <div className="am-slot absolute inset-[3%] grid place-items-center leading-none [font-size:2.6cqw]" data-p={idx === CENTER ? "C" : prem || undefined}>
                        {idx === CENTER ? "★" : prem}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {picking !== null && pickTile && (
          <div className="am-wood absolute inset-x-0 bottom-1 z-20 flex flex-col gap-2 rounded-2xl p-3">
            <p className="am-display text-sm">ตัวนี้จะเป็นอะไร?</p>
            <div className="flex flex-wrap gap-1.5">
              {CHOICES[pickTile.sym]!.map((o) => (
                <button key={o} type="button" onClick={() => { setPlaced((p) => ({ ...p, [picking]: { ...p[picking]!, as: o } })); setPicking(null); }} className={cn("am-tile grid h-10 min-w-10 place-items-center px-1.5 text-lg", placed[picking]?.as === o && "ring-2 ring-[color:var(--am-gold)]")} style={{ fontSize: "1.1rem" }}>
                  {face(o)}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => back(picking)} className="am-key h-9 text-sm" style={KEY_WOOD}>เอากลับ</button>
          </div>
        )}
      </div>

      <div className="flex h-8 items-center justify-center" aria-live="polite">
        {myTurn && check ? (
          <motion.span key={check.ok ? "ok" : check.error} initial={reduce ? false : { scale: 0.9, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} className={cn("am-display max-w-full truncate rounded-full px-4 py-1 text-sm", check.ok ? "bg-[color:var(--am-mint)] text-[color:var(--am-ink)]" : "bg-black/30")}>
            {check.ok ? `+${check.score} คะแนน${check.bonus ? " · ใช้ครบ 8 ตัว" : ""}` : check.error}
          </motion.span>
        ) : (
          <span className="max-w-full truncate text-sm opacity-80">{view.last}</span>
        )}
      </div>

      <div className="am-wood rounded-2xl p-2">
        <div data-rack className="flex min-h-[3.4rem] items-center justify-center gap-1.5 [container-type:inline-size]">
          {rack.map((t) => <RackTile key={t.id} t={t} on={sel === t.id || !!swapIds?.includes(t.id)} swap={!!swapIds} onDown={(e) => down(e, { kind: "rack", id: t.id }, face(t.sym))} onKey={(e) => keyTap(e, () => tapRack(t.id))} />)}
          {!rack.length && <span className="am-display text-sm opacity-70">{view.rack.length ? "วางครบแล้ว" : "ไม่มีตัวในมือ"}</span>}
        </div>
      </div>

      {!ended && (swapIds ? (
        <div className="grid grid-cols-[1fr_2fr] gap-2.5">
          <button type="button" className="am-key h-12" style={KEY_WOOD} onClick={() => setSwapIds(null)}>ยกเลิก</button>
          <button type="button" className="am-key h-12" style={KEY_GOLD} disabled={!swapIds.length} onClick={() => { send({ t: "swap", ids: swapIds }); setSwapIds(null); }}>สลับ {swapIds.length} ตัว</button>
        </div>
      ) : (
        <div className="grid grid-cols-[1fr_auto_auto_auto] gap-2.5">
          <button type="button" className="am-key h-12 text-base" style={KEY_MINT} disabled={!myTurn || !check?.ok} onClick={() => send({ t: "play", placements })}>ส่งสมการ</button>
          <button type="button" className="am-key h-12 px-3.5 text-sm" style={KEY_WOOD} disabled={!placements.length} onClick={() => { setPlaced({}); setPicking(null); }}>ล้าง</button>
          <button type="button" className="am-key h-12 px-3.5 text-sm" style={KEY_WOOD} disabled={!myTurn} onClick={() => { setPlaced({}); setSwapIds([]); }}>สลับ</button>
          <button type="button" className="am-key h-12 px-3.5 text-sm" style={KEY_WOOD} disabled={!myTurn} onClick={() => send({ t: "pass" })}>ข้าม</button>
        </div>
      ))}

      {ended && (
        <div className="absolute inset-0 z-30 grid place-items-center bg-black/55 p-5 backdrop-blur-[3px]">
          <div className="am-wood w-full max-w-xs rounded-3xl p-5 text-center">
            <p className="am-display text-3xl leading-none">จบเกม</p>
            <ol className="mt-4 flex flex-col gap-2">
              {sorted.map(({ p, i }, rank) => (
                <motion.li key={p.uid} initial={reduce ? false : { x: -24, opacity: 0 }} animate={{ x: 0, opacity: 1 }} transition={{ delay: 0.15 + rank * 0.12 }} className={cn("flex items-center gap-2.5 rounded-xl px-2.5 py-2", rank === 0 ? "bg-[color:var(--am-gold)] text-[color:var(--am-ink)]" : "bg-black/25")}>
                  <span className="am-display w-5 text-lg">{rank + 1}</span>
                  <span className="am-display grid h-8 w-8 place-items-center rounded-full text-[color:var(--am-ink)] ring-2 ring-black/25" style={{ background: SEAT[i] }}>{p.name.slice(0, 1)}</span>
                  <span className="min-w-0 flex-1 truncate text-left text-sm font-semibold">{p.uid === view.me ? "คุณ" : p.name}</span>
                  <span className="am-display text-xl tabular-nums">{p.score}</span>
                </motion.li>
              ))}
            </ol>
            <button type="button" onClick={onLeave} className="am-key mt-5 h-12 w-full" style={KEY_GOLD}>ออกจากห้อง</button>
          </div>
        </div>
      )}

      <ConfirmDialog open={confirmEnd} title="จบเกมตอนนี้?" description="ทุกคนจะเห็นผลคะแนนปัจจุบัน" confirmLabel="จบเกม" onConfirm={() => { send({ t: "end" }); setConfirmEnd(false); }} onCancel={() => setConfirmEnd(false)} />
      {drag && (
        <div className="am-tile am-tile-pending pointer-events-none fixed z-[400] grid h-14 w-14 -translate-x-1/2 -translate-y-1/2 rotate-6 scale-110 place-items-center" style={{ left: drag.x, top: drag.y, fontSize: "1.6rem", boxShadow: "0 0.5em 0.9em rgb(0 0 0 / 0.5), 0 0.12em 0 var(--am-coral-edge)" }}>
          {drag.label}
        </div>
      )}
    </Table>
  );
}

function RackTile({ t, on, swap, onDown, onKey }: { t: Tile; on: boolean; swap: boolean; onDown: (e: RPointerEvent) => void; onKey: (e: KeyboardEvent) => void }) {
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={on}
      aria-label={`ตัว ${face(t.sym)} ${TILE_PTS[t.sym]} คะแนน`}
      onPointerDown={onDown}
      onKeyDown={onKey}
      className={cn("am-tile relative grid shrink-0 touch-none select-none place-items-center leading-none transition-transform", on && (swap ? "-translate-y-2 ring-2 ring-[color:var(--am-coral)]" : "-translate-y-2 ring-2 ring-[color:var(--am-gold)]"))}
      style={{ width: "min(10.6cqw, 3.4rem)", height: "min(10.6cqw, 3.4rem)", fontSize: "min(5.2cqw, 1.7rem)" }}
    >
      {face(t.sym)}
      <span className="absolute bottom-[6%] right-[10%] font-sans text-[0.32em] font-semibold opacity-55">{TILE_PTS[t.sym]}</span>
    </div>
  );
}
