import type { Value } from "platejs";
import { useEffect, useRef } from "react";
import { QuestionPromptView } from "@/components/editor/LazyQuestionPromptView";
import type { DocSlotKind, DocStyle } from "@/lib/database.types";
import { GRID_COLS, GRID_ROWS } from "@/lib/docTemplates";
import { cn } from "@/lib/utils";

/** What every page of every document shares (school-wide, set in doc_style + school_settings). */
export type DocFrameInfo = { style: Pick<DocStyle, "font" | "accent" | "header_note">; schoolName: string };

// Percent of the page the header / footer / side margins take. The slot grid fills what is left, so a template looks the same in the template editor, the document editor and on paper.
const TOP = 8;
const BOTTOM = 5;
const SIDE = 5;

/** The A4 sheet: header, footer, and the grid area (children) in between. Text inside scales with the page width (container units), so screen and print match. */
export function DocPageFrame({ frame, pageNo, total, children, className }: { frame: DocFrameInfo; pageNo?: number; total?: number; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("relative aspect-[210/297] w-full overflow-hidden bg-white text-black [container-type:inline-size]", className)} style={{ fontFamily: `"${frame.style.font}", system-ui, sans-serif`, "--doc-accent": frame.style.accent } as React.CSSProperties}>
      <div className="absolute inset-x-0 top-0 flex items-end justify-between border-b-2 px-[5%] pb-[0.6%]" style={{ height: `${TOP - 1}%`, borderColor: frame.style.accent, fontSize: "2cqw" }}>
        <b style={{ color: frame.style.accent }}>{frame.schoolName}</b>
        <span className="text-[0.85em] opacity-70">{frame.style.header_note}</span>
      </div>
      <div className="absolute" style={{ top: `${TOP}%`, bottom: `${BOTTOM}%`, left: `${SIDE}%`, right: `${SIDE}%` }}>{children}</div>
      {pageNo !== undefined && <div className="absolute inset-x-0 bottom-0 text-center opacity-70" style={{ height: `${BOTTOM}%`, fontSize: "1.6cqw", lineHeight: `${BOTTOM * 2.1}cqw` }}>{pageNo}{total ? ` / ${total}` : ""}</div>}
    </div>
  );
}

export const slotStyle = (s: { col: number; row: number; w: number; h: number }): React.CSSProperties => ({
  position: "absolute",
  left: `${(s.col / GRID_COLS) * 100}%`,
  top: `${(s.row / GRID_ROWS) * 100}%`,
  width: `${(s.w / GRID_COLS) * 100}%`,
  height: `${(s.h / GRID_ROWS) * 100}%`,
});

export const parseBody = (body: string | undefined): Value | null => {
  if (!body) return null;
  try {
    const v = JSON.parse(body);
    return Array.isArray(v) ? (v as Value) : null;
  } catch {
    return null;
  }
};

/** One slot's content, clipped to its box. `onOverflow` reports whether the content is taller than the box (shown red on screen, never on paper). */
export function SlotContent({ kind, body, overflow, onOverflow, onClick }: { kind: DocSlotKind; body: string | undefined; overflow?: boolean; onOverflow?: (over: boolean) => void; onClick?: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!onOverflow || kind !== "content" || !box.current || !inner.current) return;
    const check = () => onOverflow(inner.current!.offsetHeight > box.current!.clientHeight + 1);
    const ro = new ResizeObserver(check);
    ro.observe(inner.current);
    ro.observe(box.current);
    check();
    return () => ro.disconnect();
  }, [onOverflow, kind, body]);
  const value = kind === "content" ? parseBody(body) : null;
  return (
    <div ref={box} onClick={onClick} className={cn("h-full w-full overflow-hidden", onClick && "cursor-pointer hover:bg-sky-50/60", overflow && "outline outline-2 outline-red-500 print:outline-none")} style={{ fontSize: "1.9cqw", lineHeight: 1.45 }}>
      {kind === "image" ? (
        body ? <img src={body} alt="" className="h-full w-full object-cover" /> : <Empty label="รูป" onClick={onClick} />
      ) : (
        <div ref={inner}>{value ? <QuestionPromptView value={value} /> : <Empty label="เนื้อหา" onClick={onClick} />}</div>
      )}
    </div>
  );
}

const Empty = ({ label, onClick }: { label: string; onClick?: () => void }) => (onClick ? <span className="block p-1 text-[0.8em] text-neutral-400 print:hidden">คลิกเพื่อใส่{label}</span> : null);
