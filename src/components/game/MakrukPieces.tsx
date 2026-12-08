import type { ReactNode } from "react";
import type { Cell, Kind } from "@/lib/makruk";

// Makruk pieces as inline SVG (64x64): Thai warriors in neon cyber armour. Colours come from CSS (.mk-piece[data-s] in index.css):
//   mk-f1 armour light · mk-f2 armour dark/gold trim · mk-fg neon glow · mk-fd dark visor/ink · mk-sg glow stroke.
// Side "a" = gold armour + cyan neon, side "b" = crimson armour + magenta neon.

export const KIND_NAME: Record<Kind, string> = { K: "ขุน", M: "เม็ด", S: "โคน", N: "ม้า", R: "เรือ", P: "เบี้ย" };

const ink = { stroke: "var(--md)", strokeWidth: 1.6, strokeLinejoin: "round" as const };

const Plinth = () => (
  <>
    <path d="M13 58 Q32 52 51 58 L49 61.5 Q32 57 15 61.5 Z" className="mk-f2" {...ink} />
    <path d="M17 59.4 Q32 55.4 47 59.4" className="mk-sg" fill="none" strokeWidth={1.4} strokeLinecap="round" />
  </>
);

const ART: Record<Kind, ReactNode> = {
  // ขุน: king in a tiered chada crown, glowing visor, spiked pauldrons
  K: (
    <>
      <path d="M15 42 L7 37 L13 48 Z M49 42 L57 37 L51 48 Z" className="mk-f2" {...ink} />
      <path d="M15 57 L18 41 Q32 34 46 41 L49 57 Z" className="mk-f1" {...ink} />
      <path d="M22 50 L42 50" className="mk-sg" fill="none" strokeWidth={1.4} />
      <circle cx={32} cy={45} r={3.2} className="mk-fg" {...ink} strokeWidth={1.2} />
      <path d="M24 23 Q24 33 32 36 Q40 33 40 23 Z" className="mk-f1" {...ink} />
      <rect x={25.5} y={26} width={13} height={4.6} rx={2.3} className="mk-fd" />
      <rect x={27.5} y={27.4} width={9} height={1.8} rx={0.9} className="mk-fg" />
      <path d="M22.5 23 L21.5 14 L27 18.5 L32 3.5 L37 18.5 L42.5 14 L41.5 23 Z" className="mk-f2" {...ink} />
      <path d="M27 21 L32 9 L37 21" className="mk-sg" fill="none" strokeWidth={1.1} />
      <circle cx={32} cy={6.5} r={1.6} className="mk-fg" />
    </>
  ),
  // เม็ด: warrior-queen with a holo halo, winged crown and a slim visor
  M: (
    <>
      <circle cx={32} cy={27} r={17} className="mk-sg" fill="none" strokeWidth={1.1} opacity={0.75} />
      <path d="M18 57 L22 42 Q32 36 42 42 L46 57 Z" className="mk-f1" {...ink} />
      <path d="M16.5 44 Q12 38 19 37.5 L24 42.5 Z M47.5 44 Q52 38 45 37.5 L40 42.5 Z" className="mk-f2" {...ink} />
      <path d="M26 49 L38 49" className="mk-sg" fill="none" strokeWidth={1.4} />
      <circle cx={32} cy={45.5} r={2.6} className="mk-fg" {...ink} strokeWidth={1.1} />
      <path d="M25 24.5 Q25 34.5 32 37 Q39 34.5 39 24.5 Z" className="mk-f1" {...ink} />
      <path d="M26.5 28 L37.5 28 L35.5 31.5 L28.5 31.5 Z" className="mk-fd" />
      <path d="M28.5 29.6 L35.5 29.6" className="mk-sg" strokeWidth={1.3} strokeLinecap="round" />
      <path d="M24 24.5 L24 17.5 L28 20.5 L32 11 L36 20.5 L40 17.5 L40 24.5 Z" className="mk-f2" {...ink} />
      <path d="M24 21.5 L16.5 18 L24.5 27 Z M40 21.5 L47.5 18 L39.5 27 Z" className="mk-f2" {...ink} strokeWidth={1.3} />
    </>
  ),
  // โคน: tall conical helm and a round shield with a glowing sigil
  S: (
    <>
      <path d="M16 57 L20 42 Q31 36 43 42 L48 57 Z" className="mk-f1" {...ink} />
      <path d="M26 28 L38 28 L37 37 Q32 40 27 37 Z" className="mk-f1" {...ink} />
      <rect x={27} y={30.2} width={10} height={3.6} rx={1.8} className="mk-fd" />
      <rect x={28.4} y={31.3} width={7.2} height={1.4} rx={0.7} className="mk-fg" />
      <path d="M32 4.5 L41 28.5 L23 28.5 Z" className="mk-f2" {...ink} />
      <path d="M32 11 L35.5 22" className="mk-sg" fill="none" strokeWidth={1.1} />
      <circle cx={43} cy={48} r={9.5} className="mk-f2" {...ink} />
      <circle cx={43} cy={48} r={5.6} className="mk-fd" />
      <path d="M43 43.6 L46.4 48 L43 52.4 L39.6 48 Z" className="mk-fg" />
    </>
  ),
  // ม้า: armoured horse head, neon mane, chamfron plate on the face
  N: (
    <>
      <path d="M46 57 L44 41 Q48 29 41 19 L41.5 7.5 L35 14.5 Q28 16 24 24 L12 38 Q9.5 42.5 14.5 45.5 L24 44.5 Q28.5 49 26 57 Z" className="mk-f1" {...ink} />
      <path d="M44 41 Q48 29 41 19 L37.5 23 Q43 31 39.5 42 Z" className="mk-fg" />
      <path d="M26.5 22 L12.5 37.5 L18.5 40 L31 27 Z" className="mk-f2" {...ink} />
      <path d="M17 36.5 L27.5 25.5" className="mk-sg" fill="none" strokeWidth={1.2} strokeLinecap="round" />
      <path d="M31.5 27.5 L38 26 L36 31 Z" className="mk-fg" />
      <circle cx={15} cy={42.2} r={1.3} className="mk-fg" />
    </>
  ),
  // เรือ: high-prowed longboat with a spired cabin and a neon hull stripe
  R: (
    <>
      <path d="M4.5 31 Q8 45 20 51 L44 51 Q56 45 59.5 31 Q52 40 46 40 L18 40 Q12 40 4.5 31 Z" className="mk-f1" {...ink} />
      <path d="M11.5 46 Q32 51.5 52.5 46" className="mk-sg" fill="none" strokeWidth={1.4} strokeLinecap="round" />
      <path d="M21.5 40 L21.5 27 Q21.5 22.5 26 22.5 L38 22.5 Q42.5 22.5 42.5 27 L42.5 40 Z" className="mk-f2" {...ink} />
      <rect x={26} y={28} width={12} height={3.6} rx={1.8} className="mk-fd" />
      <rect x={27.4} y={29.1} width={9.2} height={1.4} rx={0.7} className="mk-fg" />
      <path d="M32 6.5 L40 22.5 L24 22.5 Z" className="mk-f1" {...ink} />
      <circle cx={32} cy={14.5} r={1.7} className="mk-fg" />
    </>
  ),
  // เบี้ย: the cowrie shell, with a glowing slit and a crest spike
  P: (
    <>
      <path d="M32 20 L36.5 29 L27.5 29 Z" className="mk-f2" {...ink} strokeWidth={1.4} />
      <ellipse cx={32} cy={40} rx={18} ry={14} className="mk-f1" {...ink} />
      <path d="M17 36 Q32 25 47 36" className="mk-sg" fill="none" strokeWidth={1.1} opacity={0.7} />
      <path d="M17.5 41 Q32 33 46.5 41 Q32 49 17.5 41 Z" className="mk-fd" />
      <path d="M21 41 Q32 36.5 43 41" className="mk-sg" fill="none" strokeWidth={1.4} strokeLinecap="round" />
      <path d="M23 37.8 L24 44 M28 36 L28.6 45 M33 35.6 L33 45.4 M38 36 L37.4 45 M43 37.8 L42 44" stroke="var(--md)" strokeWidth={1.1} />
      <circle cx={24} cy={50.3} r={1.6} className="mk-f2" />
      <circle cx={40} cy={50.3} r={1.6} className="mk-f2" />
    </>
  ),
};

/** One piece. `cell` must be non-empty. Fills its parent box. */
export function MakrukPiece({ cell, className }: { cell: Exclude<Cell, "">; className?: string }) {
  return (
    <svg viewBox="0 0 64 64" className={className ? `mk-piece ${className}` : "mk-piece"} data-s={cell[0]} aria-hidden focusable="false">
      <Plinth />
      {ART[cell[1] as Kind]}
    </svg>
  );
}
