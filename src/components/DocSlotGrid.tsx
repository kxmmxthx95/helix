import { useRef, useState } from "react";
import { DocPageFrame, slotStyle, type DocFrameInfo } from "@/components/DocPage";
import { DocumentTextIcon, ImageIcon } from "@/components/icons";
import type { EditSlot } from "@/hooks/useDocTemplates";
import { canPlace, GRID_COLS, GRID_ROWS, type Box } from "@/lib/docTemplates";
import { cn } from "@/lib/utils";

export const SLOT_LABEL = { content: "เนื้อหา", image: "รูป" } as const;
const strip = (s: EditSlot): Box => ({ col: s.col, row: s.row, w: s.w, h: s.h });
const same = (a: Box, b: Box) => a.col === b.col && a.row === b.row && a.w === b.w && a.h === b.h;

/** Box colours shared by the canvas, the thumbnails and the inspector: blue = text, amber = picture. */
export const slotTone = (kind: EditSlot["kind"]) =>
  kind === "image" ? "border-warning/70 bg-warning/10 text-warning" : "border-accent/60 bg-accent-soft/90 text-accent";

/**
 * A4 page on the 12x16 grid. Drag a box to move it, drag its corner to resize; boxes never leave the page or overlap.
 * Keyboard: arrows move the selected box, Shift+arrows resize it, Delete removes it.
 */
export function DocSlotGrid({ slots, frame, selected, onSelect, onChange, onRemove }: { slots: EditSlot[]; frame: DocFrameInfo; selected: number | null; onSelect: (i: number | null) => void; onChange?: (next: EditSlot[]) => void; onRemove?: (i: number) => void }) {
  const page = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ i: number; mode: "move" | "size"; x: number; y: number; from: Box } | null>(null);

  const apply = (i: number, box: Box) => {
    const cur = slots[i];
    if (!cur || !onChange || same(box, strip(cur))) return;
    if (canPlace(box, slots.filter((_, j) => j !== i).map(strip))) onChange(slots.map((s, j) => (j === i ? { ...s, ...box } : s)));
  };
  const start = (e: React.PointerEvent, i: number, mode: "move" | "size") => {
    e.stopPropagation();
    onSelect(i);
    const cur = slots[i];
    if (!onChange || !cur) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({ i, mode, x: e.clientX, y: e.clientY, from: strip(cur) });
  };
  const move = (e: React.PointerEvent) => {
    if (!drag || !page.current) return;
    const r = page.current.getBoundingClientRect();
    const dc = Math.round(((e.clientX - drag.x) / r.width) * GRID_COLS);
    const dr = Math.round(((e.clientY - drag.y) / r.height) * GRID_ROWS);
    const f = drag.from;
    apply(drag.i, drag.mode === "move" ? { ...f, col: f.col + dc, row: f.row + dr } : { ...f, w: f.w + dc, h: f.h + dr });
  };
  const key = (e: React.KeyboardEvent, i: number) => {
    const cur = slots[i];
    if (!cur || !onChange) return;
    if ((e.key === "Delete" || e.key === "Backspace") && onRemove) { e.preventDefault(); return onRemove(i); }
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!d) return;
    e.preventDefault();
    const [dx = 0, dy = 0] = d;
    apply(i, e.shiftKey ? { ...strip(cur), w: cur.w + dx, h: cur.h + dy } : { ...strip(cur), col: cur.col + dx, row: cur.row + dy });
  };

  return (
    <div className="w-full shadow-float ring-1 ring-black/10">
      <DocPageFrame frame={frame} pageNo={1}>
        <div
          ref={page}
          onPointerDown={() => onSelect(null)}
          onPointerMove={move}
          onPointerUp={() => setDrag(null)}
          onPointerCancel={() => setDrag(null)}
          className="relative h-full w-full touch-none select-none"
          style={{ backgroundImage: "linear-gradient(to right, rgb(0 0 0 / 0.055) 1px, transparent 1px), linear-gradient(to bottom, rgb(0 0 0 / 0.055) 1px, transparent 1px)", backgroundSize: `${100 / GRID_COLS}% ${100 / GRID_ROWS}%` }}
        >
          {slots.map((s, i) => {
            const on = selected === i;
            const Icon = s.kind === "image" ? ImageIcon : DocumentTextIcon;
            return (
              <div
                key={s.id ?? `new-${i}`}
                role="button"
                tabIndex={0}
                aria-label={`ช่อง${SLOT_LABEL[s.kind]} ${i + 1}`}
                aria-pressed={on}
                onPointerDown={(e) => start(e, i, "move")}
                onKeyDown={(e) => key(e, i)}
                onFocus={() => onSelect(i)}
                className={cn("group flex flex-col items-center justify-center gap-[0.4cqw] rounded-[0.6cqw] border-[0.25cqw] outline-none transition-shadow", slotTone(s.kind), onChange && (drag?.i === i ? "cursor-grabbing" : "cursor-grab"), on ? "z-10 shadow-float ring-[0.5cqw] ring-accent" : "hover:ring-[0.3cqw] hover:ring-current/40")}
                style={slotStyle(s)}
              >
                <span className="absolute left-[0.8cqw] top-[0.8cqw] grid h-[3cqw] min-h-4 w-[3cqw] min-w-4 place-items-center rounded-full bg-current text-[1.5cqw] font-semibold leading-none"><b className="text-white">{i + 1}</b></span>
                <Icon className="h-[5.5cqw] w-[5.5cqw] min-h-5 min-w-5" />
                <span className="text-[2.6cqw] font-semibold leading-none">{SLOT_LABEL[s.kind]}</span>
                {on && <span className="absolute right-[0.8cqw] top-[0.8cqw] whitespace-nowrap rounded-full bg-foreground px-[1.2cqw] py-[0.4cqw] text-[1.6cqw] font-medium tabular-nums text-background">{s.w} × {s.h}</span>}
                {onChange && on && <span onPointerDown={(e) => start(e, i, "size")} aria-hidden className="absolute -bottom-[1.1cqw] -right-[1.1cqw] h-[3.4cqw] min-h-4 w-[3.4cqw] min-w-4 cursor-nwse-resize rounded-full border-[0.4cqw] border-accent bg-white shadow-thumb" />}
              </div>
            );
          })}
        </div>
      </DocPageFrame>
    </div>
  );
}

/** Tiny page for the template list: the boxes only, no header, so the shape of the layout reads at a glance. */
export function TemplateThumb({ slots, className, sketch = false }: { slots: (Box & { kind: EditSlot["kind"] })[]; className?: string; sketch?: boolean }) {
  return (
    <div aria-hidden="true" className={cn("relative aspect-[210/297] overflow-hidden rounded-[3px] bg-white shadow-card", className)}>
      <div className="absolute inset-x-[10%] bottom-[7%] top-[12%]">
        {slots.map((s, i) => (
          <div key={i} className={cn("absolute", !sketch && "rounded-[1.5px] border", !sketch && slotTone(s.kind))} style={slotStyle(s)}>
            {sketch && <div
              className={cn("absolute inset-[1px]", s.kind === "image" && "bg-slate-300")}
              style={s.kind === "content" ? { backgroundImage: "repeating-linear-gradient(to bottom, #64748b 0 1px, transparent 1px 4px)" } : undefined}
            />}
          </div>
        ))}
      </div>
    </div>
  );
}
