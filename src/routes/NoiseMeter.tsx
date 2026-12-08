import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui";
import { cn } from "@/lib/utils";

// เครื่องวัดความดังเสียงในห้อง: ไมค์ → ระดับสัมพัทธ์ 0-100 (ไม่ใช่ dB จริง เพราะเกนไมค์แต่ละเครื่องต่างกัน) → มังกร 3 ท่า
// ponytail: เกณฑ์ปรับมือเท่านั้น (ไม่ปรับเทียบอัตโนมัติ); ท่ามังกรเป็น SVG ในโค้ด สลับเป็น PNG ได้ที่ <Dragon>

const KEY = "helix-noise-threshold";
const DEFAULT_THRESHOLD = 60;
type Mood = "sleep" | "half" | "awake";

/** RMS ของคลื่นเสียง (-1..1) → 0-100: -60 dB = 0, 0 dB = 100 */
export function rmsToLevel(rms: number): number {
  if (rms <= 0) return 0;
  return Math.max(0, Math.min(100, ((20 * Math.log10(rms) + 60) / 60) * 100));
}

/** ต่ำกว่าครึ่งเกณฑ์ = หลับ, ถึงเกณฑ์ = ตื่น */
export function moodOf(level: number, threshold: number): Mood {
  return level >= threshold ? "awake" : level >= threshold / 2 ? "half" : "sleep";
}

const MOOD_TEXT: Record<Mood, string> = { sleep: "เงียบสงบ", half: "เริ่มคุยกันแล้วนะ", awake: "ดังเกินไปแล้ว!" };

export function NoiseMeter() {
  const [threshold, setThreshold] = useState(() => {
    const n = Number(localStorage.getItem(KEY));
    return n >= 10 && n <= 95 ? n : DEFAULT_THRESHOLD;
  });
  const [level, setLevel] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => { localStorage.setItem(KEY, String(threshold)); }, [threshold]);

  // ไมค์ + wake lock; tries เปลี่ยน = เริ่มใหม่ (ปุ่มลองใหม่)
  useEffect(() => {
    let stop = false;
    let stream: MediaStream | undefined;
    let ctx: AudioContext | undefined;
    let raf = 0;
    let lock: WakeLockSentinel | undefined;
    const getLock = () => { navigator.wakeLock?.request("screen").then((l) => { lock = l; }).catch(() => {}); };
    const onVisible = () => { if (document.visibilityState === "visible") getLock(); };

    (async () => {
      try {
        // ปิดตัวกรองเสียงของเบราว์เซอร์ ไม่งั้นเสียงคนคุยถูกตัดออกเป็น noise
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
        if (stop) return stream.getTracks().forEach((t) => t.stop());
        setError(null);
        ctx = new AudioContext();
        await ctx.resume();
        const an = ctx.createAnalyser();
        an.fftSize = 1024;
        ctx.createMediaStreamSource(stream).connect(an);
        const buf = new Float32Array(an.fftSize);
        let smooth = 0;
        const tick = () => {
          an.getFloatTimeDomainData(buf);
          let sum = 0;
          for (const v of buf) sum += v * v;
          const now = rmsToLevel(Math.sqrt(sum / buf.length));
          smooth += (now - smooth) * (now > smooth ? 0.4 : 0.06); // ขึ้นไว ลงช้า มังกรไม่กระพริบ
          setLevel(smooth);
          raf = requestAnimationFrame(tick);
        };
        tick();
        getLock();
        document.addEventListener("visibilitychange", onVisible);
      } catch (e) {
        if (!stop) setError(e instanceof DOMException && e.name === "NotFoundError" ? "ไม่พบไมโครโฟนในเครื่องนี้" : "ยังไม่ได้รับอนุญาตให้ใช้ไมโครโฟน");
      }
    })();

    return () => {
      stop = true;
      cancelAnimationFrame(raf);
      document.removeEventListener("visibilitychange", onVisible);
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close();
      void lock?.release();
    };
  }, [tries]);

  const toggleFull = useCallback(() => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void box.current?.requestFullscreen();
  }, []);

  const mood = moodOf(level, threshold);
  return (
    <div ref={box} className={cn("flex min-h-[calc(100dvh-6rem)] flex-col items-center gap-4 p-4 transition-colors", mood === "awake" ? "bg-red-100 dark:bg-red-950" : "bg-background")}>
      <div className="flex w-full max-w-xl items-center justify-between">
        <h1 className="text-xl font-bold">วัดความดัง</h1>
        {document.fullscreenEnabled && <Button variant="outline" size="sm" onClick={toggleFull}>เต็มจอ</Button>}
      </div>

      {error ? (
        <div className="flex max-w-sm flex-1 flex-col items-center justify-center gap-3 text-center">
          <Dragon mood="sleep" className="w-56 opacity-60" />
          <p className="font-semibold">{error}</p>
          <p className="text-sm text-muted-foreground">กดไอคอนกุญแจ/ไมค์ข้างช่องที่อยู่เว็บแล้วเลือก "อนุญาต" จากนั้นกดลองใหม่</p>
          <Button onClick={() => setTries((n) => n + 1)}>ลองใหม่</Button>
        </div>
      ) : (
        <>
          <div className="flex flex-1 flex-col items-center justify-center gap-3">
            <Dragon mood={mood} className="w-[min(80vw,28rem)]" />
            <p className="text-2xl font-bold">{MOOD_TEXT[mood]}</p>
          </div>
          <div className="w-full max-w-xl">
            <div className="relative h-8 overflow-hidden rounded-full bg-muted" role="meter" aria-label="ระดับเสียง" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level)}>
              <div className={cn("h-full", mood === "awake" ? "bg-red-500" : mood === "half" ? "bg-amber-400" : "bg-green-500")} style={{ width: `${level}%` }} />
              <div className="absolute inset-y-0 w-0.5 bg-foreground" style={{ left: `${threshold}%` }} />
            </div>
            <label className="mt-4 flex items-center gap-3 text-sm">
              <span className="shrink-0">เกณฑ์ดังเกิน</span>
              <input type="range" min={10} max={95} value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} className="w-full" />
              <span className="w-8 text-right tabular-nums">{threshold}</span>
            </label>
          </div>
        </>
      )}
    </div>
  );
}

/** มังกร 3 ท่า วาดเป็น SVG; อยากใช้รูปจาก Codex ให้แทนที่ตัวนี้ด้วย <img src={`/dragon/${mood}.png`}> */
function Dragon({ mood, className }: { mood: Mood; className?: string }) {
  return (
    <svg viewBox="0 0 200 180" className={className} role="img" aria-label={MOOD_TEXT[mood]}>
      {/* หาง */}
      <path d="M30 140 Q5 130 15 105 Q20 125 40 125" fill="#3fa34d" />
      {/* ตัว */}
      <ellipse cx="100" cy="125" rx="58" ry="42" fill="#4cbb5a" />
      <ellipse cx="100" cy="135" rx="34" ry="28" fill="#c9f0a8" />
      {/* ปีก */}
      <path d="M60 100 Q35 60 20 75 Q30 85 28 100 Q40 90 50 105Z" fill="#2f8f3c" />
      <path d="M140 100 Q165 60 180 75 Q170 85 172 100 Q160 90 150 105Z" fill="#2f8f3c" />
      {/* หัว */}
      <circle cx="100" cy="70" r="40" fill="#4cbb5a" />
      <path d="M70 40 L62 14 L84 32Z M130 40 L138 14 L116 32Z" fill="#f2c14e" />
      <ellipse cx="100" cy="86" rx="22" ry="14" fill="#c9f0a8" />
      <circle cx="93" cy="84" r="2.5" fill="#2f8f3c" />
      <circle cx="107" cy="84" r="2.5" fill="#2f8f3c" />
      {mood === "sleep" && (
        <>
          <path d="M72 66 Q82 74 92 66 M108 66 Q118 74 128 66" stroke="#1f3d24" strokeWidth="4" fill="none" strokeLinecap="round" />
          <text x="140" y="40" fontSize="20" fontWeight="700" fill="#6b7cff">z</text>
          <text x="156" y="24" fontSize="14" fontWeight="700" fill="#6b7cff">z</text>
        </>
      )}
      {mood === "half" && (
        <>
          <ellipse cx="82" cy="66" rx="9" ry="8" fill="#fff" /><ellipse cx="118" cy="66" rx="9" ry="8" fill="#fff" />
          <circle cx="82" cy="68" r="4" fill="#1f3d24" /><circle cx="118" cy="68" r="4" fill="#1f3d24" />
          {/* เปลือกตาปิดครึ่งหนึ่ง */}
          <path d="M72 56 H92 V66 H72Z M108 56 H128 V66 H108Z" fill="#4cbb5a" />
          <path d="M72 66 H92 M108 66 H128" stroke="#1f3d24" strokeWidth="3" />
        </>
      )}
      {mood === "awake" && (
        <>
          <circle cx="82" cy="64" r="11" fill="#fff" /><circle cx="118" cy="64" r="11" fill="#fff" />
          <circle cx="82" cy="65" r="5" fill="#1f3d24" /><circle cx="118" cy="65" r="5" fill="#1f3d24" />
          <path d="M68 48 L94 56 M132 48 L106 56" stroke="#1f3d24" strokeWidth="4" strokeLinecap="round" />
          <ellipse cx="100" cy="98" rx="9" ry="7" fill="#7a1f1f" />
          {/* ไฟ */}
          <path d="M100 100 Q92 130 100 160 Q108 130 100 100Z" fill="#ff7a1a" className="origin-top animate-pulse" />
          <path d="M100 106 Q96 128 100 148 Q104 128 100 106Z" fill="#ffd23f" className="origin-top animate-pulse" />
        </>
      )}
    </svg>
  );
}
