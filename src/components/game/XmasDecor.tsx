/** Falling snow (page-wide, non-interactive). CSS only; hidden under prefers-reduced-motion (see .xmas-snow in index.css). */
const FLAKES = Array.from({ length: 26 }, (_, i) => ({
  left: (i * 37) % 100,
  size: 4 + ((i * 5) % 5),
  dur: 9 + ((i * 7) % 8),
  delay: -((i * 13) % 17),
  sway: i % 2 ? 1 : -1,
}));

export function XmasSnow() {
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 z-[5] overflow-hidden">
      {FLAKES.map((f, i) => (
        <span
          key={i}
          className="xmas-snow absolute top-0 rounded-full bg-white/90 shadow-[0_0_4px_rgba(255,255,255,0.8)]"
          style={{ left: `${f.left}%`, width: f.size, height: f.size, animationDuration: `${f.dur}s`, animationDelay: `${f.delay}s`, ["--sway" as string]: `${f.sway * 18}px` }}
        />
      ))}
    </div>
  );
}

/** String lights draped along the top edge of the profile card. */
export function XmasLights() {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 z-[1] flex h-4 justify-between px-2">
      {Array.from({ length: 16 }, (_, i) => (
        <span key={i} className="xmas-bulb mt-0.5 block h-2 w-2 rounded-full" style={{ animationDelay: `${(i % 4) * 0.4}s`, background: "currentColor", color: ["#ef4444", "#22c55e", "#facc15", "#38bdf8"][i % 4], marginTop: i % 2 ? 4 : 1 }} />
      ))}
    </div>
  );
}
