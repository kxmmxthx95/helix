import { useEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { useToast } from "@/components/Toast";
import { Button, Card, Input, PageSpinner } from "@/components/ui";
import { CENTER, CHOICES, PREMIUM, ROOM_TAKEN, SIZE, TILE_PTS, checkMove, showFace, type ClientMsg, type Placement, type ServerMsg, type Tile, type View } from "@/lib/amath";
import { supabase } from "@/lib/supabase";
import { cn } from "@/lib/utils";

const KEY = "helix-amath-room"; // lets a page refresh rejoin the same room
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => CODE_CHARS[b % CODE_CHARS.length]).join("");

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
  const [code, setCode] = useState("");
  const ok = /^[A-Z0-9]{5}$/.test(code);
  return (
    <div className="mx-auto flex max-w-sm flex-col gap-4 pt-4">
      <Card className="flex flex-col gap-3 p-4">
        <h2 className="text-base font-semibold">เอแมท</h2>
        <p className="text-sm text-muted-foreground">เกมต่อสมการ 2–4 คน สร้างห้องแล้วส่งรหัสให้เพื่อน</p>
        <Button variant="accent" size="lg" onClick={onCreate}>สร้างห้อง</Button>
      </Card>
      <Card className="flex flex-col gap-3 p-4">
        <h2 className="text-base font-semibold">เข้าห้องของเพื่อน</h2>
        <Input value={code} onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5))} placeholder="รหัสห้อง 5 ตัว" className="text-center font-mono text-lg tracking-[0.3em]" inputMode="text" autoCapitalize="characters" />
        <Button size="lg" disabled={!ok} onClick={() => onJoin(code)}>เข้าห้อง</Button>
      </Card>
    </div>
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
  if (!view) return <PageSpinner />;
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-3">
      {offline && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-center text-sm text-destructive">หลุดการเชื่อมต่อ กำลังต่อใหม่…</p>}
      {view.status === "lobby" ? <Lobby view={view} code={room.code} send={send} onLeave={onLeave} /> : <Play view={view} send={send} serverNow={serverNow} onLeave={onLeave} />}
    </div>
  );
}

function Lobby({ view, code, send, onLeave }: { view: View; code: string; send: (m: ClientMsg) => void; onLeave: () => void }) {
  const owner = view.owner === view.me;
  return (
    <Card className="flex flex-col items-center gap-4 p-5">
      <p className="text-sm text-muted-foreground">ส่งรหัสนี้ให้เพื่อน</p>
      <p className="font-mono text-4xl font-bold tracking-[0.3em]">{code}</p>
      <ul className="w-full divide-y divide-border rounded-lg border border-border">
        {view.players.map((p) => (
          <li key={p.uid} className="flex items-center gap-2 px-3 py-2 text-sm">
            <span className={cn("h-2 w-2 rounded-full", p.online ? "bg-green-500" : "bg-muted-foreground/40")} />
            <span className="flex-1">{p.name}{p.uid === view.me && " (คุณ)"}</span>
            {p.uid === view.owner && <span className="text-xs text-muted-foreground">เจ้าของห้อง</span>}
          </li>
        ))}
      </ul>
      {owner ? (
        <Button variant="accent" size="lg" className="w-full" disabled={view.players.length < 2} onClick={() => send({ t: "start" })}>
          {view.players.length < 2 ? "รอเพื่อนอย่างน้อย 1 คน" : "เริ่มเกม"}
        </Button>
      ) : (
        <p className="text-sm text-muted-foreground">รอเจ้าของห้องเริ่มเกม…</p>
      )}
      <Button variant="ghost" onClick={onLeave}>ออกจากห้อง</Button>
    </Card>
  );
}

// ---- game ----
type Placed = Record<number, { id: number; as?: string }>;
type Src = { kind: "rack"; id: number } | { kind: "cell"; idx: number };

const PREM_STYLE: Record<string, string> = {
  "3E": "bg-red-500/80 text-white", "2E": "bg-orange-400/80 text-white", "3P": "bg-sky-500/80 text-white", "2P": "bg-emerald-400/80 text-white",
};
const face = (sym: string) => showFace(sym) || "?";

function Play({ view, send, serverNow, onLeave }: { view: View; send: (m: ClientMsg) => void; serverNow: () => number; onLeave: () => void }) {
  useTick(1000);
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

  const tap = (src: Src) => {
    if (src.kind === "rack") setSel((s) => (s === src.id ? null : src.id));
    else {
      const t = rackById.get(placed[src.idx]!.id);
      if (t && CHOICES[t.sym]) setPicking(src.idx);
      else back(src.idx);
    }
  };

  // Pointer Events for both mouse and touch: a press that barely moves is a tap, otherwise a drag dropped on a board cell or the rack.
  const down = (e: RPointerEvent, src: Src, label: string) => {
    if (!myTurn) return;
    if (swapIds && src.kind === "rack") return setSwapIds((s) => (s!.includes(src.id) ? s!.filter((x) => x !== src.id) : [...s!, src.id]));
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

  const left = Math.max(0, Math.ceil((view.deadline - serverNow()) / 1000));
  const submit = () => { send({ t: "play", placements }); };
  const sorted = [...view.players].sort((a, b) => b.score - a.score);
  const pickTile = picking !== null ? rackById.get(placed[picking]?.id ?? -1) : undefined;

  return (
    <>
      <div className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${view.players.length}, minmax(0, 1fr))` }}>
        {view.players.map((p, i) => (
          <div key={p.uid} className={cn("rounded-lg border px-2 py-1.5 text-center", !ended && i === view.turn ? "border-accent bg-accent-soft" : "border-border bg-card")}>
            <p className="flex items-center justify-center gap-1 truncate text-xs">
              <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", p.online ? "bg-green-500" : "bg-muted-foreground/40")} />
              <span className="truncate">{p.uid === view.me ? "คุณ" : p.name}</span>
            </p>
            <p className="text-lg font-bold tabular-nums leading-tight">{p.score}</p>
            <p className="text-[10px] text-muted-foreground">{p.count} ตัว</p>
          </div>
        ))}
      </div>

      {ended ? (
        <Card className="flex flex-col gap-2 p-4 text-center">
          <p className="text-base font-semibold">จบเกม</p>
          <ol className="text-sm">
            {sorted.map((p, i) => <li key={p.uid}>{i + 1}. {p.uid === view.me ? "คุณ" : p.name} — <b>{p.score}</b></li>)}
          </ol>
          <Button onClick={onLeave}>ออกจากห้อง</Button>
        </Card>
      ) : (
        <p className="flex items-center justify-between gap-2 text-sm">
          <span className={cn("font-semibold", myTurn && "text-accent")}>{myTurn ? "ตาของคุณ" : `ตาของ ${current?.name ?? ""}`}</span>
          <span className="text-muted-foreground">กอง {view.bag} · <span className={cn("tabular-nums", left <= 15 && "text-destructive")}>{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</span></span>
        </p>
      )}
      {view.last && <p className="text-center text-xs text-muted-foreground">{view.last}</p>}

      <div className="flex justify-end">
        <Button variant="ghost" size="sm" onClick={() => setZoom((z) => !z)}>{zoom ? "ย่อกระดาน" : "ขยายกระดาน"}</Button>
      </div>
      <div className={cn("rounded-lg border border-border bg-card p-1", zoom && "max-h-[70vh] overflow-auto")}>
        <div className={cn("[container-type:inline-size]", zoom ? "w-[200%]" : "w-full")}>
          <div className="grid" style={{ gridTemplateColumns: `repeat(${SIZE}, minmax(0, 1fr))` }}>
            {view.board.map((c, idx) => {
              const p = placed[idx];
              const t = p && rackById.get(p.id);
              const prem = PREMIUM[idx]!;
              return (
                <div key={idx} data-cell={idx} className="aspect-square p-px" onClick={() => sel !== null && put(sel, idx)}>
                  {c ? (
                    <div className="flex h-full w-full items-center justify-center rounded-[3px] bg-amber-200 font-semibold text-amber-950 [font-size:3.3cqw]">{face(c.face)}</div>
                  ) : p && t ? (
                    <div
                      onPointerDown={(e) => down(e, { kind: "cell", idx }, face(p.as ?? t.sym))}
                      className={cn("flex h-full w-full touch-none select-none items-center justify-center rounded-[3px] bg-accent font-semibold text-accent-foreground [font-size:3.3cqw]", picking === idx && "ring-2 ring-foreground")}
                    >
                      {face(p.as ?? t.sym)}
                    </div>
                  ) : (
                    <div className={cn("flex h-full w-full items-center justify-center rounded-[3px] font-medium [font-size:2.3cqw]", PREM_STYLE[prem] ?? "bg-muted", idx === CENTER && !prem && "bg-yellow-300 text-yellow-900")}>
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
        <Card className="flex flex-col gap-2 p-3">
          <p className="text-sm font-medium">เลือกค่าของตัวนี้</p>
          <div className="flex flex-wrap gap-1.5">
            {CHOICES[pickTile.sym]!.map((o) => (
              <Button key={o} size="sm" variant={placed[picking]?.as === o ? "accent" : "outline"} className="min-w-9" onClick={() => { setPlaced((p) => ({ ...p, [picking]: { ...p[picking]!, as: o } })); setPicking(null); }}>
                {face(o)}
              </Button>
            ))}
          </div>
          <Button variant="ghost" size="sm" onClick={() => back(picking)}>เอากลับ</Button>
        </Card>
      )}

      {myTurn && check && (
        <p className={cn("text-center text-sm", check.ok ? "font-semibold text-green-600" : "text-muted-foreground")}>
          {check.ok ? `ถูกต้อง +${check.score} คะแนน${check.bonus ? " (ใช้ครบ 8 ตัว)" : ""}` : check.error}
        </p>
      )}

      <div data-rack className="flex min-h-[3.25rem] flex-wrap justify-center gap-1.5 rounded-lg border border-dashed border-border p-2">
        {rack.map((t) => (
          <RackTile key={t.id} t={t} on={sel === t.id || !!swapIds?.includes(t.id)} onDown={(e) => down(e, { kind: "rack", id: t.id }, face(t.sym))} />
        ))}
        {!rack.length && <span className="self-center text-xs text-muted-foreground">{view.rack.length ? "วางครบแล้ว" : "ไม่มีตัวในมือ"}</span>}
      </div>

      {!ended && myTurn && (swapIds ? (
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" onClick={() => setSwapIds(null)}>ยกเลิก</Button>
          <Button variant="accent" className="flex-1" disabled={!swapIds.length} onClick={() => { send({ t: "swap", ids: swapIds }); setSwapIds(null); }}>สลับ {swapIds.length} ตัว</Button>
        </div>
      ) : (
        <div className="grid grid-cols-4 gap-2">
          <Button variant="accent" className="col-span-2" disabled={!check?.ok} onClick={submit}>ส่งสมการ</Button>
          <Button variant="outline" disabled={!placements.length} onClick={() => { setPlaced({}); setPicking(null); }}>ล้าง</Button>
          <Button variant="outline" onClick={() => { setPlaced({}); setSwapIds([]); }}>สลับตัว</Button>
          <Button variant="outline" className="col-span-4" onClick={() => send({ t: "pass" })}>ข้ามตา</Button>
        </div>
      ))}
      {!ended && view.owner === view.me && <Button variant="ghost" size="sm" onClick={() => setConfirmEnd(true)}>จบเกม</Button>}
      {!ended && <Button variant="ghost" size="sm" onClick={onLeave}>ออกจากห้อง</Button>}

      <ConfirmDialog open={confirmEnd} title="จบเกมตอนนี้?" description="ทุกคนจะเห็นผลคะแนนปัจจุบัน" confirmLabel="จบเกม" onConfirm={() => { send({ t: "end" }); setConfirmEnd(false); }} onCancel={() => setConfirmEnd(false)} />
      {drag && <div className="pointer-events-none fixed z-50 flex h-11 w-11 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-md bg-accent text-base font-bold text-accent-foreground opacity-90 shadow-lg" style={{ left: drag.x, top: drag.y }}>{drag.label}</div>}
    </>
  );
}

function RackTile({ t, on, onDown }: { t: Tile; on: boolean; onDown: (e: RPointerEvent) => void }) {
  return (
    <div
      onPointerDown={onDown}
      className={cn("relative flex h-11 w-11 touch-none select-none items-center justify-center rounded-md bg-amber-200 text-base font-bold text-amber-950 shadow-sm", on && "-translate-y-1 ring-2 ring-accent")}
    >
      {face(t.sym)}
      <span className="absolute bottom-0.5 right-1 text-[9px] font-medium opacity-60">{TILE_PTS[t.sym]}</span>
    </div>
  );
}
