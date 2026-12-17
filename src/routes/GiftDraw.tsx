import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useEffect, useState } from "react";
import { FiArrowRight, FiClock } from "react-icons/fi";
import "./GiftDraw.css";
import { Sheet } from "@/components/Sheet";
import { Button } from "@/components/ui";
import { cn } from "@/lib/utils";

// สุ่มแลกของขวัญ: ทุกคนได้ของจาก "ผู้ให้" 1 คน ไม่ซ้ำ ไม่ใช่ตัวเอง; ทำฝั่ง client ล้วน เก็บผลใน localStorage

const KEY = "helix-gift-draw";
const SPIN_MS = 1500;

export function parseNames(text: string): string[] {
  return text
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function duplicates(names: string[]): string[] {
  return names.filter((n, i) => names.indexOf(n) !== i);
}

/** สุ่ม derangement: giver[i] = ดัชนีผู้ให้ของคนที่ i, ไม่มี giver[i] === i; Sattolo = วงเดียว ไม่ต้อง retry */
export function derange(n: number, rand: () => number = Math.random): number[] {
  const a = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    const j = Math.floor(rand() * i); // j < i → ไม่มีจุดตรึง
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

type Saved = {
  names: string[];
  giver: number[];
  opened: number[];
  chain?: boolean;
  start?: number;
};

/** ผู้รับของขวัญจากคนที่ i (giver[j] = i แปลว่า j ได้ของจาก i) */
export function receiverOf(giver: number[], i: number): number {
  return giver.indexOf(i);
}

/** โหมดลูกโซ่: คนที่ต้องเปิดผลต่อไป (null = ครบวงแล้ว / ไม่ใช่โหมดลูกโซ่) */
export function nextTurn(s: Saved): number | null {
  if (!s.chain) return null;
  const last = s.opened[s.opened.length - 1];
  const next = last === undefined ? (s.start ?? 0) : receiverOf(s.giver, last);
  return s.opened.includes(next) ? null : next;
}

type Round = Saved & { at: number };

const HKEY = "helix-gift-draw-history";
const MAX_ROUNDS = 20;

/** เก็บรอบเข้าประวัติ (ใหม่สุดก่อน, ตัดเหลือ MAX_ROUNDS); ไม่มีใครเปิดผล = ไม่เก็บ */
export function archive(history: Round[], s: Saved, at: number): Round[] {
  if (s.opened.length === 0) return history;
  return [{ ...s, at }, ...history].slice(0, MAX_ROUNDS);
}

function loadHistory(): Round[] {
  try {
    const h = JSON.parse(localStorage.getItem(HKEY) ?? "[]") as Round[];
    return Array.isArray(h)
      ? h.filter(
          (r) =>
            r &&
            Array.isArray(r.names) &&
            r.giver?.length === r.names.length &&
            Array.isArray(r.opened),
        )
      : [];
  } catch {
    return [];
  }
}

const fmtDate = (at: number) =>
  new Date(at).toLocaleString("th-TH", {
    day: "numeric",
    month: "short",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });

function load(): Saved | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as Saved | null;
    return s &&
      Array.isArray(s.names) &&
      s.giver?.length === s.names.length &&
      Array.isArray(s.opened)
      ? s
      : null;
  } catch {
    return null;
  }
}

const GLASS = "rounded-full bg-black/25 text-white hover:bg-black/40";
const PRIMARY =
  "h-14 w-full rounded-full bg-white text-base text-[#0b3d2b] hover:bg-white/90 disabled:opacity-70";

// ธีมคริสต์มาส: พื้นเขียวเข้ม + หิมะตก
const FLAKES = Array.from({ length: 18 }, (_, i) => ({
  left: (i * 37 + 11) % 100,
  size: 12 + ((i * 17) % 42),
  dur: 22 + (i % 9),
  delay: -((i * 7.3) % 22),
}));

function Snow() {
  const reduce = useReducedMotion();
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 -z-10 overflow-hidden"
    >
      {FLAKES.map((f, i) => (
        <motion.svg
          viewBox="0 0 40 40"
          key={i}
          className={cn(
            "absolute text-[#fffbe7]/80",
            i % 5 === 0 && "blur-[2px]",
          )}
          style={{
            left: `${f.left}%`,
            rotate: i * 27,
            width: f.size,
            height: f.size,
            top: reduce ? `${(i * i * 13 + i * 7) % 95}%` : undefined,
          }}
          animate={
            reduce
              ? undefined
              : { top: ["-4%", "104%"], x: [0, i % 2 ? 14 : -14, 0] }
          }
          transition={{
            duration: f.dur,
            delay: f.delay,
            repeat: Infinity,
            ease: "linear",
          }}
        >
          <path
            d="M20 1v38M1 20h38M7 7l26 26M7 33L33 7"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </motion.svg>
      ))}
    </div>
  );
}

function XmasFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative isolate -mx-3 -mb-4 -mt-4 flex flex-1 flex-col bg-[#002717] px-4 py-6 text-white [overflow-wrap:anywhere] md:px-8 md:py-12">
      <Snow />
      {children}
    </div>
  );
}

const SPRING = { type: "spring", bounce: 0, duration: 0.4 } as const;
const POP = { type: "spring", bounce: 0.25, duration: 0.5 } as const;

function HistoryDrawer({
  open,
  onOpenChange,
  history,
  setHistory,
  pick,
  setPick,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  history: Round[];
  setHistory: (f: (h: Round[]) => Round[]) => void;
  pick: number | null;
  setPick: (at: number | null) => void;
}) {
  const round = history.find((r) => r.at === pick);
  const close = (o: boolean) => {
    onOpenChange(o);
    if (!o) setPick(null);
  };
  return (
    <Sheet
      open={open}
      onOpenChange={close}
      title={round ? fmtDate(round.at) : "ประวัติการสุ่ม"}
      description={
        round
          ? `${round.names.length} คน · เปิดแล้ว ${round.opened.length} / ${round.names.length}`
          : `เก็บล่าสุด ${MAX_ROUNDS} รอบ`
      }
    >
      {round ? (
        <div className="flex flex-col gap-4">
          <button
            type="button"
            className="self-start text-[15px] text-accent"
            onClick={() => setPick(null)}
          >
            ‹ ประวัติทั้งหมด
          </button>
          <ul className="divide-y divide-border overflow-hidden rounded-2xl bg-card ring-1 ring-border">
            {round.names.map((n, i) => (
              <li
                key={i}
                className="flex items-center justify-between gap-3 px-4 py-3"
              >
                <span className="min-w-0 truncate font-semibold">{n}</span>
                <span
                  className={cn(
                    "min-w-0 truncate text-right text-[15px]",
                    round.opened.includes(i) ? "" : "text-muted-foreground",
                  )}
                >
                  <span className="text-muted-foreground">ได้จาก </span>
                  {round.names[round.giver[i] ?? 0]}
                  {!round.opened.includes(i) && (
                    <span className="ml-1 text-[12px]">(ยังไม่เปิด)</span>
                  )}
                </span>
              </li>
            ))}
          </ul>
          <Button
            variant="destructive"
            onClick={() => {
              if (!confirm("ลบรอบนี้ออกจากประวัติ?")) return;
              setHistory((h) => h.filter((r) => r.at !== round.at));
              setPick(null);
            }}
          >
            ลบรอบนี้
          </Button>
        </div>
      ) : history.length === 0 ? (
        <p className="py-10 text-center text-[15px] text-muted-foreground">
          ยังไม่มีประวัติ รอบที่เปิดผลแล้วจะถูกเก็บเมื่อกด "เริ่มใหม่"
        </p>
      ) : (
        <ul className="divide-y divide-border overflow-hidden rounded-2xl bg-card ring-1 ring-border">
          {history.map((r) => (
            <li key={r.at}>
              <button
                type="button"
                onClick={() => setPick(r.at)}
                className="flex min-h-14 w-full items-center justify-between gap-3 px-4 py-3 text-left transition-colors duration-100 active:bg-muted"
              >
                <span className="font-semibold">{fmtDate(r.at)}</span>
                <span className="text-[13px] tabular-nums text-muted-foreground">
                  {r.names.length} คน · เปิดแล้ว {r.opened.length} /{" "}
                  {r.names.length} ›
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}

export function GiftDraw() {
  const reduce = useReducedMotion();
  const [saved, setSaved] = useState<Saved | null>(load);
  const [text, setText] = useState("");
  const [chain, setChain] = useState(false);
  const [shown, setShown] = useState<number | null>(null); // คนที่กำลังเปิดผล
  const [spin, setSpin] = useState<string | null>(null); // ชื่อที่กำลังวิ่ง
  const [history, setHistory] = useState<Round[]>(loadHistory);
  const [histOpen, setHistOpen] = useState(false);
  const [pick, setPick] = useState<number | null>(null); // at ของรอบที่เปิดดู

  useEffect(() => {
    localStorage.setItem(HKEY, JSON.stringify(history));
  }, [history]);

  useEffect(() => {
    if (saved) localStorage.setItem(KEY, JSON.stringify(saved));
    else localStorage.removeItem(KEY);
  }, [saved]);

  // เอฟเฟกต์ชื่อวิ่งสลับ: เป็นแค่ภาพ ผลจริงกำหนดไว้แล้วใน saved.giver
  useEffect(() => {
    if (shown === null || !saved || reduce) {
      setSpin(null);
      return;
    }
    const { names } = saved;
    setSpin(names[0] ?? null);
    const iv = setInterval(
      () => setSpin(names[Math.floor(Math.random() * names.length)] ?? null),
      80,
    );
    const done = setTimeout(() => {
      clearInterval(iv);
      setSpin(null);
    }, SPIN_MS);
    return () => {
      clearInterval(iv);
      clearTimeout(done);
    };
  }, [shown, saved?.names, reduce]);

  const names = parseNames(text);
  const dups = [...new Set(duplicates(names))];
  const canDraw = names.length >= 2 && dups.length === 0;

  if (!saved) {
    return (
      <XmasFrame>
        <div className="m-auto grid w-full max-w-lg gap-5 md:max-w-[940px] md:grid-cols-[.95fr_1.05fr] md:gap-8">
          <header className="gift-card gift-hero flex flex-col justify-between gap-4 p-5 md:p-8">
            <div className="flex items-center justify-between">
              <span className="font-heading text-lg font-semibold text-[#fff2b4]">
                Secret Santa
              </span>
              <Button
                variant="secondary"
                className={GLASS}
                size="sm"
                onClick={() => setHistOpen(true)}
              >
                <FiClock aria-hidden="true" /> ประวัติ
                {history.length > 0 && ` (${history.length})`}
              </Button>
            </div>
            <img
              src="/gift-santa.webp"
              alt=""
              width="960"
              height="640"
              className="absolute -right-2 top-[4.75rem] w-[45%] max-w-[190px] -rotate-6 drop-shadow-xl md:static md:-mx-3 md:w-[114%] md:max-w-none"
            />
            <div>
              <h1 className="font-heading grid min-h-[clamp(88px,29vw,132px)] content-center text-[clamp(30px,8vw,40px)] font-bold leading-tight tracking-tight md:block md:min-h-0 md:text-[36px] lg:text-[40px]">
                สุ่มแลก
                <br className="md:hidden" />
                ของขวัญ
              </h1>
            </div>
          </header>
          <section className="gift-card flex min-w-0 flex-col gap-4 p-5 md:gap-5 md:p-8">
            <HistoryDrawer
              open={histOpen}
              onOpenChange={setHistOpen}
              history={history}
              setHistory={setHistory}
              pick={pick}
              setPick={setPick}
            />
            <div className="relative">
              <h2 className="font-heading text-2xl font-bold md:text-3xl">
                ผู้เข้าร่วม
              </h2>
              <p className="text-sm text-[#ffe095]">{names.length} คน</p>
              <img
                src="/gift-box.webp"
                alt=""
                className="absolute -right-2 -top-8 w-20 rotate-12 drop-shadow-lg md:-right-4 md:-top-12 md:w-28"
              />
            </div>
            <div className="rounded-3xl bg-[#002313]/55 focus-within:ring-2 focus-within:ring-[#ffdf96]">
              <label
                htmlFor="gift-names"
                className="block px-5 pt-4 text-sm text-white/80"
              >
                รายชื่อ · 1 ชื่อต่อ 1 บรรทัด
              </label>
              <textarea
                id="gift-names"
                aria-label="รายชื่อผู้ร่วมงาน"
                value={text}
                onChange={(e) => setText(e.target.value)}
                rows={Math.min(12, Math.max(5, names.length + 1))}
                placeholder={"สมชาย\nสมหญิง\nมานี"}
                className="block w-full resize-none rounded-b-3xl bg-transparent px-5 pb-4 pt-2 text-base leading-7 text-white outline-none placeholder:text-white/60"
              />
            </div>

            <div
              role="radiogroup"
              aria-label="วิธีเปิดผล"
              className="grid grid-cols-2 gap-1 rounded-full bg-[#002516]/85 p-1.5 text-sm font-medium"
            >
              {(
                [
                  [false, "เลือกชื่อเอง"],
                  [true, "ต่อเป็นลูกโซ่"],
                ] as const
              ).map(([v, label]) => (
                <button
                  key={label}
                  type="button"
                  role="radio"
                  aria-checked={chain === v}
                  onClick={() => setChain(v)}
                  className={cn(
                    "min-h-11 rounded-full transition-[background-color,box-shadow] duration-100",
                    chain === v
                      ? "bg-white text-[#0b3d2b] shadow-card"
                      : "text-white/70",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex flex-col gap-2">
              <p
                role="status"
                className={cn(
                  "min-h-5 text-center text-[13px]",
                  dups.length ? "text-red-300" : "text-white/70",
                )}
              >
                {dups.length > 0
                  ? `ชื่อซ้ำ: ${dups.join(", ")} — แก้ให้ไม่ซ้ำก่อน`
                  : names.length < 2
                    ? "ต้องมีอย่างน้อย 2 คน"
                    : "พร้อมสุ่มแล้ว"}
              </p>
              <Button
                size="lg"
                className={PRIMARY}
                disabled={!canDraw}
                onClick={() =>
                  setSaved({
                    names,
                    giver: derange(names.length),
                    opened: [],
                    ...(chain && {
                      chain,
                      start: Math.floor(Math.random() * names.length),
                    }),
                  })
                }
              >
                สุ่มเลย <FiArrowRight aria-hidden="true" />
              </Button>
            </div>
          </section>
        </div>
      </XmasFrame>
    );
  }

  const open = (i: number) => {
    setShown(i);
    setSaved((s) =>
      s && !s.opened.includes(i) ? { ...s, opened: [...s.opened, i] } : s,
    );
  };
  const reset = () => {
    if (
      !confirm(
        saved.opened.length
          ? "เริ่มใหม่? รอบนี้จะถูกเก็บไว้ในประวัติ"
          : "เริ่มใหม่? ยังไม่มีใครเปิดผล รอบนี้จะไม่ถูกเก็บ",
      )
    )
      return;
    setHistory((h) => archive(h, saved, Date.now()));
    setSaved(null);
    setShown(null);
  };
  const turn = nextTurn(saved);
  const total = saved.names.length;
  const left = total - saved.opened.length;

  return (
    <XmasFrame>
      <div className="gift-card m-auto flex w-full max-w-3xl flex-col gap-5 p-4 sm:p-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="font-heading text-[28px] font-bold leading-tight tracking-tight text-white">
              สุ่มแลกของขวัญ
            </h1>
            <p className="text-[13px] tabular-nums text-white/70">
              เปิดแล้ว {saved.opened.length} / {total}
            </p>
          </div>
          <div className="flex gap-2">
            <Button
              variant="secondary"
              className={GLASS}
              size="sm"
              onClick={() => setHistOpen(true)}
            >
              ประวัติ{history.length > 0 && ` (${history.length})`}
            </Button>
            <Button
              variant="secondary"
              className={GLASS}
              size="sm"
              onClick={reset}
            >
              เริ่มใหม่
            </Button>
          </div>
        </div>
        <HistoryDrawer
          open={histOpen}
          onOpenChange={setHistOpen}
          history={history}
          setHistory={setHistory}
          pick={pick}
          setPick={setPick}
        />

        <div
          className="h-1 overflow-hidden rounded-full bg-white/15"
          aria-hidden="true"
        >
          <motion.div
            className="h-full rounded-full bg-[#f6c453]"
            initial={false}
            animate={{ width: `${(saved.opened.length / total) * 100}%` }}
            transition={reduce ? { duration: 0 } : SPRING}
          />
        </div>

        <div
          className="relative mx-auto aspect-[4/3] w-full max-w-sm overflow-hidden"
          style={{ perspective: 1200 }}
        >
          <div
            role="status"
            className="gift-hero absolute inset-0 grid place-items-center overflow-hidden rounded-3xl px-5 py-6 text-center"
          >
            <AnimatePresence mode="wait" initial={false}>
              {shown === null ? null : spin ? (
                <motion.p
                  key="spin"
                  initial={false}
                  className="font-heading text-4xl font-bold text-white/50 blur-[1px] sm:text-5xl"
                  aria-hidden="true"
                >
                  {spin}
                </motion.p>
              ) : (
                <motion.div
                  key={`r${shown}`}
                  initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.9 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0 }}
                  transition={reduce ? { duration: 0.15 } : POP}
                  className="flex flex-col items-center gap-2"
                >
                  <p className="text-[17px] text-white/75">
                    {saved.names[shown]}{" "}
                    {saved.chain ? "ให้ของขวัญแก่" : "ได้ของขวัญจาก"}
                  </p>
                  <p className="font-heading text-[40px] font-bold leading-tight tracking-tight text-[#f6c453] sm:text-6xl">
                    {
                      saved.names[
                        saved.chain
                          ? receiverOf(saved.giver, shown)
                          : (saved.giver[shown] ?? 0)
                      ]
                    }
                  </p>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
          {/* ปกการ์ด: พับเปิดจากขอบซ้ายเมื่อเริ่มเปิดผล */}
          <motion.div
            aria-hidden="true"
            className="absolute inset-0 origin-left"
            style={{ transformStyle: "preserve-3d", pointerEvents: "none" }}
            initial={false}
            animate={
              reduce
                ? { opacity: shown === null ? 1 : 0 }
                : {
                    rotateY: shown === null ? 0 : -165,
                    opacity: shown === null ? 1 : 0,
                  }
            }
            transition={
              reduce
                ? { duration: 0.15 }
                : {
                    rotateY: { type: "spring", bounce: 0.1, duration: 0.9 },
                    opacity: { delay: shown === null ? 0 : 0.7, duration: 0.2 },
                  }
            }
          >
            <div
              className="absolute inset-0 flex flex-col items-center justify-center gap-3 rounded-3xl bg-[#8f1d2c] p-4 text-white shadow-xl ring-1 ring-white/20"
              style={{ backfaceVisibility: "hidden" }}
            >
              <div className="absolute inset-y-0 left-1/2 w-5 -translate-x-1/2 bg-[#f6c453]/90" />
              <img
                src="/gift-box.webp"
                alt=""
                className="relative w-28 -rotate-6 drop-shadow-xl"
              />
              <p className="relative rounded-full bg-[#8f1d2c] px-4 py-1 text-[15px] font-medium">
                {saved.chain ? "กดปุ่มด้านล่างเพื่อสุ่มของขวัญ" : "กดชื่อด้านล่างเพื่อเปิดผล"}
              </p>
            </div>
            <div
              className="absolute inset-0 rounded-3xl bg-[#fff2d0]"
              style={{
                backfaceVisibility: "hidden",
                transform: "rotateY(180deg)",
              }}
            />
          </motion.div>
        </div>

        {left === 0 && (
          <p className="text-center text-[15px] font-medium text-[#f6c453]">
            เปิดครบทุกคนแล้ว 🎁
          </p>
        )}

        {saved.chain ? (
          turn !== null && (
            <div className="flex flex-col gap-2">
              <p className="text-center text-[15px] text-white/70">
                ถึงตา{" "}
                <span className="font-semibold text-white">
                  {saved.names[turn]}
                </span>
              </p>
              <Button
                size="lg"
                className={PRIMARY}
                disabled={spin !== null}
                onClick={() => open(turn)}
              >
                สุ่มของขวัญ
              </Button>
            </div>
          )
        ) : (
          <ul className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
            {saved.names.map((name, i) => {
              const done = saved.opened.includes(i);
              const active = shown === i;
              return (
                <li key={i}>
                  <button
                    type="button"
                    disabled={done}
                    onClick={() => open(i)}
                    className={cn(
                      "flex min-h-14 w-full items-center gap-3 rounded-3xl bg-[#345d32] px-3 py-2.5 text-left text-white ring-1 ring-white/15 backdrop-blur outline-none transition-[transform,background-color,opacity] duration-100 focus-visible:ring-2 focus-visible:ring-ring",
                      done
                        ? "opacity-45"
                        : "hover:bg-white/15 active:scale-[0.97] active:bg-white/20",
                      active && "ring-2 ring-[#f6c453]",
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "grid size-9 shrink-0 place-items-center rounded-full text-[13px] font-semibold",
                        done
                          ? "bg-[#f6c453]/20 text-[#f6c453]"
                          : "bg-[#082e1c] text-[#ffe095]",
                      )}
                    >
                      {done ? "✓" : [...name][0]}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-semibold">
                      {name}
                    </span>
                    {done && <span className="sr-only">(เปิดแล้ว)</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </XmasFrame>
  );
}
