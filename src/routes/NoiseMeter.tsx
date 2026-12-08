import { useCallback, useEffect, useRef, useState } from "react";
import dragonAwake from "@/assets/noise-meter/dragon-awake.webp";
import dragonHalf from "@/assets/noise-meter/dragon-half.webp";
import dragonSleep from "@/assets/noise-meter/dragon-sleep.webp";
import grotto from "@/assets/noise-meter/grotto.webp";
import { Button } from "@/components/ui";
import { cn } from "@/lib/utils";

// เครื่องวัดความดังเสียงในห้อง: ไมค์ → ระดับสัมพัทธ์ 0-100 (ไม่ใช่ dB จริง เพราะเกนไมค์แต่ละเครื่องต่างกัน) → มังกร 3 ท่า

const KEY = "helix-noise-threshold";
const DEFAULT_THRESHOLD = 60;
const MOODS = ["sleep", "half", "awake"] as const;
type Mood = (typeof MOODS)[number];

/** RMS ของคลื่นเสียง (-1..1) → 0-100: -60 dB = 0, 0 dB = 100 */
export function rmsToLevel(rms: number): number {
  if (rms <= 0) return 0;
  return Math.max(0, Math.min(100, ((20 * Math.log10(rms) + 60) / 60) * 100));
}

/** ต่ำกว่าครึ่งเกณฑ์ = หลับ, ถึงเกณฑ์ = ตื่น */
export function moodOf(level: number, threshold: number): Mood {
  return level >= threshold ? "awake" : level >= threshold / 2 ? "half" : "sleep";
}

const DRAGON = {
  sleep: { image: dragonSleep, label: "เงียบสงบ", pill: "text-emerald-100", color: "bg-emerald-400", light: "" },
  half: { image: dragonHalf, label: "เริ่มคุยกันแล้วนะ", pill: "text-amber-100", color: "bg-amber-400", light: "from-amber-600/25" },
  awake: { image: dragonAwake, label: "ดังเกินไปแล้ว!", pill: "text-red-100", color: "bg-red-500", light: "from-red-800/50" },
};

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
    <div ref={box} className="flex flex-col items-center gap-4 bg-background px-1 py-4 sm:px-4 sm:py-6 [&:fullscreen]:overflow-auto [&:fullscreen]:px-4">
      <div className="flex w-full max-w-5xl items-center justify-between gap-3">
        <h1 className="font-heading text-xl font-bold sm:text-2xl">วัดความดัง</h1>
        {document.fullscreenEnabled && <Button variant="outline" size="sm" onClick={toggleFull}>เต็มจอ</Button>}
      </div>

      <NoiseScene mood={error ? "sleep" : mood} showStatus={!error} />

      {error ? (
        <div role="alert" className="flex max-w-sm flex-col items-center gap-3 text-center">
          <p className="font-semibold">{error}</p>
          <p className="text-sm text-muted-foreground">กดไอคอนกุญแจ/ไมค์ข้างช่องที่อยู่เว็บแล้วเลือก "อนุญาต" จากนั้นกดลองใหม่</p>
          <Button onClick={() => setTries((n) => n + 1)}>ลองใหม่</Button>
        </div>
      ) : (
        <div className="w-full max-w-5xl rounded-2xl border border-border bg-card px-4 py-3 sm:px-5">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <span className="text-sm font-semibold">ระดับเสียง</span>
            <span aria-hidden="true" className="font-heading text-xl font-semibold tabular-nums">
              {Math.round(level)} <span className="text-sm font-medium text-muted-foreground">/ 100</span>
            </span>
          </div>
          <div className="relative h-4 overflow-hidden rounded-full bg-muted" role="meter" aria-label="ระดับเสียง" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level)}>
            <div className={cn("h-full motion-safe:transition-colors", DRAGON[mood].color)} style={{ width: `${level}%` }} />
            <div className="absolute inset-y-0 w-0.5 bg-foreground" style={{ left: `${threshold}%` }} />
          </div>
          <label className="mt-3 flex min-h-9 items-center gap-3 text-sm">
            <span className="shrink-0">เกณฑ์ดังเกิน</span>
            <input type="range" min={10} max={95} value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} className="min-w-0 flex-1 accent-accent" />
            <span aria-hidden="true" className="w-6 text-right tabular-nums">{threshold}</span>
          </label>
        </div>
      )}
    </div>
  );
}

function NoiseScene({ mood, showStatus }: { mood: Mood; showStatus: boolean }) {
  const state = DRAGON[mood];
  return (
    <div className="relative isolate aspect-[4/3] w-full max-w-5xl overflow-hidden rounded-2xl bg-emerald-950 ring-1 ring-inset ring-white/10 sm:aspect-auto sm:h-[clamp(15rem,58dvh,36rem)]">
      <img src={grotto} alt="" className="absolute inset-0 size-full object-cover" />
      <div className={cn("pointer-events-none absolute inset-0 bg-gradient-to-t to-transparent", state.light)} />
      <div className="absolute inset-x-0 bottom-[15%] mx-auto h-[5%] w-[50%] rounded-full bg-black/50 blur-md sm:w-[38%]" />
      {MOODS.map((pose) => (
        <img
          key={pose}
          src={DRAGON[pose].image}
          alt=""
          decoding="async"
          className={cn(
            "pointer-events-none absolute inset-x-0 mx-auto h-[76%] w-[86%] select-none object-contain object-bottom motion-safe:transition-opacity motion-safe:duration-150 sm:w-[70%]",
            pose === "awake" ? "bottom-[12%]" : "bottom-[9%]",
            pose === mood ? "opacity-100" : "opacity-0",
          )}
        />
      ))}
      {showStatus && (
        <div role="status" className="absolute inset-x-3 top-3 flex justify-center sm:top-5">
          <p className={cn("inline-flex items-center gap-2 rounded-full bg-emerald-950/90 px-3 py-1.5 text-center font-heading text-sm font-semibold ring-1 ring-white/20 sm:px-4 sm:py-2 sm:text-lg", state.pill)}>
            <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", state.color)} />
            {state.label}
          </p>
        </div>
      )}
    </div>
  );
}
