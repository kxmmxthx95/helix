import { useRef, useState } from "react";
import { DocPageFrame, slotStyle, type DocFrameInfo } from "@/components/DocPage";
import type { EditSlot } from "@/hooks/useDocTemplates";
import { canPlace, GRID_COLS, GRID_ROWS, type Box } from "@/lib/docTemplates";
import { cn } from "@/lib/utils";

const LABEL = { content: "เนื้อหา", image: "รูป" } as const;
const strip = (s: EditSlot): Box => ({ col: s.col, row: s.row, w: s.w, h: s.h });

/** A4 page on the 12x16 grid. Drag a box to move it, drag its corner to resize; boxes never leave the page or overlap. */
export function DocSlotGrid({ slots, frame, selected, onSelect, onChange }: { slots: EditSlot[]; frame: DocFrameInfo; selected: number | null; onSelect: (i: number | null) => void; onChange?: (next: EditSlot[]) => void }) {
  const page = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ i: number; mode: "move" | "size"; x: number; y: number; from: Box } | null>(null);

  const start = (e: React.PointerEvent, i: number, mode: "move" | "size") => {
    e.stopPropagation();
    onSelect(i);
    const cur = slots[i];
    if (!onChange || !cur) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({ i, mode, x: e.clientX, y: e.clientY, from: strip(cur) });
  };
  const move = (e: React.PointerEvent) => {
    if (!drag || !onChange || !page.current) return;
    const r = page.current.getBoundingClientRect();
    const dc = Math.round(((e.clientX - drag.x) / r.width) * GRID_COLS);
    const dr = Math.round(((e.clientY - drag.y) / r.height) * GRID_ROWS);
    const f = drag.from;
    const box = drag.mode === "move" ? { ...f, col: f.col + dc, row: f.row + dr } : { ...f, w: f.w + dc, h: f.h + dr };
    const cur = slots[drag.i];
    if (!cur || box.col === cur.col && box.row === cur.row && box.w === cur.w && box.h === cur.h) return;
    if (canPlace(box, slots.filter((_, j) => j !== drag.i).map(strip))) onChange(slots.map((s, j) => (j === drag.i ? { ...s, ...box } : s)));
  };

  return (
    <div className="w-full max-w-md shadow-sm ring-1 ring-input">
      <DocPageFrame frame={frame} pageNo={1}>
        <div
          ref={page}
          onPointerDown={() => onSelect(null)}
          onPointerMove={move}
          onPointerUp={() => setDrag(null)}
          onPointerCancel={() => setDrag(null)}
          className="relative h-full w-full touch-none select-none"
          style={{ backgroundImage: "linear-gradient(to right, rgb(0 0 0 / 0.07) 1px, transparent 1px), linear-gradient(to bottom, rgb(0 0 0 / 0.07) 1px, transparent 1px)", backgroundSize: `${100 / GRID_COLS}% ${100 / GRID_ROWS}%` }}
        >
          {slots.map((s, i) => (
            <div
              key={s.id ?? `new-${i}`}
              onPointerDown={(e) => start(e, i, "move")}
              className={cn("flex items-center justify-center rounded border text-xs font-medium", onChange && "cursor-move", s.kind === "image" ? "border-amber-500 bg-amber-100/80 text-amber-900" : "border-sky-500 bg-sky-100/80 text-sky-900", selected === i && "ring-2 ring-accent")}
              style={slotStyle(s)}
            >
              {LABEL[s.kind]}
              {onChange && <span onPointerDown={(e) => start(e, i, "size")} className="absolute bottom-0 right-0 h-3 w-3 cursor-nwse-resize rounded-tl bg-current opacity-60" />}
            </div>
          ))}
        </div>
      </DocPageFrame>
    </div>
  );
}
