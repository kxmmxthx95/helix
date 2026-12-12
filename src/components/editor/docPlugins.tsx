import { BoldPlugin, H1Plugin, H2Plugin, H3Plugin, HighlightPlugin, ItalicPlugin, UnderlinePlugin } from "@platejs/basic-nodes/react";
import { FontBackgroundColorPlugin, FontColorPlugin, FontSizePlugin, LineHeightPlugin, TextAlignPlugin } from "@platejs/basic-styles/react";
import { DocxPlugin } from "@platejs/docx";
import { IndentPlugin } from "@platejs/indent/react";
import { ListPlugin } from "@platejs/list/react";
import { EquationPlugin, InlineEquationPlugin } from "@platejs/math/react";
import { ImagePlugin } from "@platejs/media/react";
import { TableCellHeaderPlugin, TableCellPlugin, TablePlugin, TableRowPlugin } from "@platejs/table/react";
import type { TElement, TImageElement } from "platejs";
import { createPlatePlugin, ParagraphPlugin, PlateElement, useEditorRef, useReadOnly, useSelected, type PlateElementProps } from "platejs/react";
import { useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { EquationElement } from "./EquationElement";
import { headingElement } from "./HeadingElement";
import { BoldLeaf, HighlightLeaf, ItalicLeaf, UnderlineLeaf } from "./marks";

/**
 * The teaching-document editor's node set (Word-like): shared by the editor and the read-only view so a document renders the same in both.
 * Separate from the exam editor's plugins (plateConfig) on purpose: tables, alignment, sizes and page breaks must not reach exam questions.
 * uploadImage turns a pasted / dropped picture (a data URL) into a bucket URL; the read-only view never uploads.
 */
export const PAGE_BREAK = "page_break";
export const TEXT_BOX = "textbox";
const BLOCKS = ["p", "h1", "h2", "h3"];

export function docPlugins(uploadImage: (dataUrl: string) => Promise<string> = () => Promise.reject(new Error("อ่านอย่างเดียว"))) {
  return [
    ParagraphPlugin.withComponent(DocParagraph),
    H1Plugin.withComponent(headingElement("h1")),
    H2Plugin.withComponent(headingElement("h2")),
    H3Plugin.withComponent(headingElement("h3")),
    BoldPlugin.withComponent(BoldLeaf),
    ItalicPlugin.withComponent(ItalicLeaf),
    UnderlinePlugin.withComponent(UnderlineLeaf),
    HighlightPlugin.withComponent(HighlightLeaf),
    FontSizePlugin,
    FontColorPlugin,
    FontBackgroundColorPlugin,
    TextAlignPlugin.configure({ inject: { targetPlugins: [...BLOCKS, "img", TEXT_BOX] } }),
    LineHeightPlugin.configure({ inject: { targetPlugins: BLOCKS } }),
    IndentPlugin.configure({ inject: { targetPlugins: BLOCKS }, options: { offset: 1.5, unit: "em" } }),
    ListPlugin.configure({ inject: { targetPlugins: BLOCKS } }), // draws native <ol>/<ul> markers (numbering via listStart)
    TablePlugin.withComponent(TableElement),
    TableRowPlugin.withComponent(TableRowElement),
    TableCellPlugin.withComponent(TableCellElement),
    TableCellHeaderPlugin.withComponent(TableCellElement),
    EquationPlugin.withComponent(EquationElement),
    InlineEquationPlugin.withComponent(EquationElement),
    ImagePlugin.configure({ options: { uploadImage: (d) => uploadImage(d as string) } }).withComponent(DocImage),
    PageBreakPlugin,
    TextBoxPlugin,
    DocxPlugin,
  ];
}

/** A div, not a p: ListPlugin renders a list item's <ol>/<ul> marker wrapper inside the block, and a <p> cannot hold a list. IndentPlugin adds the left margin. */
function DocParagraph(props: PlateElementProps) {
  return <PlateElement {...props} as="div" className="min-h-[1lh]" />;
}

type FloatProps = { float?: boolean; dx?: number; dy?: number };

/**
 * A table. Inline (default): a block in the text flow. Floating (like a floating picture): zero-height anchor in the flow,
 * the table sits on top of the text and is moved by its grip (`dx`/`dy` px from the anchor), so the text never reflows.
 * The toggle and the grip show while the cursor is in the table (editor only).
 */
function TableElement(props: PlateElementProps<TElement & FloatProps>) {
  const editor = useEditorRef();
  const selected = useSelected();
  const readOnly = useReadOnly();
  const el = props.element;
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const set = (patch: FloatProps) => editor.tf.setNodes(patch as never, { at: editor.api.findPath(el) });
  const x = drag?.x ?? el.dx ?? 0;
  const y = drag?.y ?? el.dy ?? 0;
  const edit = selected && !readOnly;
  const toggle = edit && (
    <button type="button" contentEditable={false} onMouseDown={(e) => e.preventDefault()} onClick={() => set(el.float ? { float: false, dx: 0, dy: 0 } : { float: true, dx: 0, dy: 0 })} className="absolute right-1 top-1 z-20 rounded bg-white/95 px-1.5 text-[12px] shadow hover:bg-neutral-100 print:hidden">{el.float ? "ปกติ" : "ลอย"}</button>
  );
  const table = <table className="w-full border-collapse"><tbody>{props.children}</tbody></table>;

  if (!el.float) {
    return (
      <PlateElement {...props} as="div" className="doc-table relative my-2 overflow-x-auto">
        {table}
        {toggle}
      </PlateElement>
    );
  }

  const onGrip = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const sx = e.clientX - x;
    const sy = e.clientY - y;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    let cur = { x, y };
    const move = (ev: PointerEvent) => { cur = { x: ev.clientX - sx, y: ev.clientY - sy }; setDrag(cur); };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      setDrag(null);
      set({ dx: Math.round(cur.x), dy: Math.round(cur.y) });
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };
  return (
    <PlateElement {...props} as="div" className="doc-table relative h-0">
      <div className="absolute left-0 top-0 z-10 w-full bg-white" style={{ transform: `translate(${x}px, ${y}px)` }}>
        {table}
        {toggle}
        {edit && (
          <div role="presentation" contentEditable={false} onPointerDown={onGrip} style={{ touchAction: "none" }} className="absolute -top-5 left-0 flex h-5 w-10 cursor-move select-none items-center justify-center rounded-t bg-sky-500 text-[11px] leading-none text-white print:hidden">⠿</div>
        )}
      </div>
    </PlateElement>
  );
}

function TableRowElement(props: PlateElementProps) {
  return <PlateElement {...props} as="tr" />;
}

function TableCellElement(props: PlateElementProps<TElement & { colSpan?: number; rowSpan?: number }>) {
  const header = props.element.type === "th";
  return (
    <PlateElement {...props} as={header ? "th" : "td"} attributes={{ ...props.attributes, colSpan: props.element.colSpan, rowSpan: props.element.rowSpan } as never} className={cn("border border-neutral-500 px-[0.4em] py-[0.2em] align-top", header && "bg-neutral-100 font-bold")} />
  );
}

const SIZES = [25, 50, 75, 100];

/**
 * A picture. Inline (default): alignment comes from the block (TextAlignPlugin), width in percent of the line.
 * Floating: the picture sits on top of the text, takes no line height and moves freely: `dx`/`dy` px from its anchor paragraph.
 * Dragging a floating picture only changes dx/dy, so the text never reflows. Selected: size picker, inline/floating switch,
 * and round handles at the corners: drag one to resize (keeps the aspect ratio; one undo step per drag).
 */
function DocImage(props: PlateElementProps<TImageElement & { width?: number; float?: boolean; dx?: number; dy?: number }>) {
  const editor = useEditorRef();
  const selected = useSelected();
  const readOnly = useReadOnly();
  const el = props.element;
  const width = el.width ?? 100;
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [live, setLive] = useState<number | null>(null); // width while a corner handle is dragged
  const frame = useRef<HTMLDivElement>(null);
  const setPicture = (patch: Partial<TImageElement & { width?: number; float?: boolean; dx?: number; dy?: number }>) =>
    editor.tf.setNodes(patch as never, { at: editor.api.findPath(el) });
  const shown = live ?? width;
  const pic = (
    <img src={el.url} alt="" loading="lazy" decoding="async" draggable={false} className={cn("block w-full", selected && !readOnly && "outline outline-2 outline-sky-500")} />
  );
  const showHandles = selected && !readOnly;
  const onCorner = (corner: "tl" | "tr" | "bl" | "br") => (e: React.PointerEvent<HTMLDivElement>) => {
    if (readOnly || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const box = frame.current;
    if (!box) return;
    const startPx = box.getBoundingClientRect().width;
    const sign = corner.endsWith("r") ? 1 : -1;
    const startX = e.clientX;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    let cur = shown;
    const move = (ev: PointerEvent) => {
      const ratio = (startPx + sign * (ev.clientX - startX)) / startPx;
      cur = Math.min(100, Math.max(5, Math.round(shown * ratio)));
      setLive(cur);
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      setLive(null);
      if (cur !== width) setPicture({ width: cur });
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };
  const handles = showHandles && (
    <>
      {(["tl", "tr", "bl", "br"] as const).map((c) => (
        <div
          key={c}
          role="presentation"
          onPointerDown={onCorner(c)}
          className={cn(
            "absolute z-20 h-3 w-3 rounded-full border-2 border-sky-500 bg-white shadow",
            c.startsWith("t") ? "-top-1.5" : "-bottom-1.5",
            c.endsWith("l") ? "-left-1.5" : "-right-1.5",
            c.endsWith("l") ? "cursor-nesw-resize" : "cursor-nwse-resize",
          )}
          style={{ touchAction: "none" }}
        />
      ))}
    </>
  );
  const controls = showHandles && (
    <div className="absolute left-1 top-1 flex gap-0.5 rounded bg-white/95 p-0.5 text-[12px] shadow print:hidden" contentEditable={false}>
      {SIZES.map((s) => (
        <button key={s} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setPicture({ width: s })} className={cn("rounded px-1.5", s === width ? "bg-sky-600 text-white" : "hover:bg-neutral-100")}>{s}%</button>
      ))}
      <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setPicture(el.float ? { float: false, dx: 0, dy: 0 } : { float: true, dx: 0, dy: 0 })} className="rounded px-1.5 hover:bg-neutral-100">{el.float ? "ปกติ" : "ลอย"}</button>
    </div>
  );

  if (!el.float) {
    return (
      <PlateElement {...props} as="div" className="my-1">
        <div ref={frame} contentEditable={false} className="relative inline-block max-w-full" style={{ width: `${shown}%` }}>
          {pic}
          {handles}
          {controls}
        </div>
        {props.children}
      </PlateElement>
    );
  }

  // Floating: zero-height anchor in the text flow; the picture is positioned from it. The drag keeps the picture
  // under the pointer and commits the offset once on release (one undo step).
  const x = drag?.x ?? el.dx ?? 0;
  const y = drag?.y ?? el.dy ?? 0;
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (readOnly || e.button !== 0) return;
    e.preventDefault();
    const sx = e.clientX - x;
    const sy = e.clientY - y;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    let cur = { x, y };
    const move = (ev: PointerEvent) => { cur = { x: ev.clientX - sx, y: ev.clientY - sy }; setDrag(cur); };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      setDrag(null);
      setPicture({ dx: Math.round(cur.x), dy: Math.round(cur.y) });
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };
  return (
    <PlateElement {...props} as="div" className="relative h-0">
      <div contentEditable={false} className="absolute left-0 top-0 z-10 max-w-none" style={{ width: `${shown}%`, transform: `translate(${x}px, ${y}px)`, touchAction: "none" }}>
        <div ref={frame} className={cn("relative", !readOnly && "cursor-move")} onPointerDown={onPointerDown}>
          {pic}
          {handles}
        </div>
        {controls}
      </div>
      {props.children}
    </PlateElement>
  );
}

/** Hard page break (Ctrl+Enter). On screen it fills up to the next page line (DocSheet sizes it), on paper it starts a new page. */
function PageBreak(props: PlateElementProps) {
  const selected = useSelected();
  return (
    <PlateElement {...props} as="div" className="doc-page-break">
      <div contentEditable={false} data-page-break className={cn("relative select-none print:hidden", selected && "bg-sky-50")}>
        <span className="absolute inset-x-0 top-1 border-t border-dashed border-neutral-400 text-center text-[11px] leading-none text-neutral-400"><span className="relative -top-2 bg-white px-1">ตัวแบ่งหน้า</span></span>
      </div>
      {props.children}
    </PlateElement>
  );
}

const PageBreakPlugin = createPlatePlugin({ key: PAGE_BREAK, node: { isElement: true, isVoid: true, component: PageBreak } });

export const pageBreakNode = () => ({ type: PAGE_BREAK, children: [{ text: "" }] });

/**
 * A text box: a bordered box of text that floats over the page like a floating picture (zero-height anchor in the flow,
 * `dx`/`dy` px from it, text never reflows). Moved by the grip while the cursor is in it. Enter adds a line inside the box
 * (DocEditor), so one box stays one node.
 */
function TextBox(props: PlateElementProps<TElement & FloatProps>) {
  const editor = useEditorRef();
  const selected = useSelected();
  const readOnly = useReadOnly();
  const el = props.element;
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const x = drag?.x ?? el.dx ?? 0;
  const y = drag?.y ?? el.dy ?? 0;
  const edit = selected && !readOnly;
  const onGrip = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const sx = e.clientX - x;
    const sy = e.clientY - y;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    let cur = { x, y };
    const move = (ev: PointerEvent) => { cur = { x: ev.clientX - sx, y: ev.clientY - sy }; setDrag(cur); };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      setDrag(null);
      editor.tf.setNodes({ dx: Math.round(cur.x), dy: Math.round(cur.y) } as never, { at: editor.api.findPath(el) });
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
  };
  return (
    <PlateElement {...props} as="div" className="relative h-0">
      <div className={cn("absolute left-0 top-0 z-10 w-1/2 min-w-[8em] whitespace-pre-wrap break-words border border-neutral-500 bg-white px-[0.5em] py-[0.25em]", edit && "outline outline-2 outline-sky-500")} style={{ transform: `translate(${x}px, ${y}px)` }}>
        {props.children}
        {edit && (
          <div contentEditable={false} className="absolute -top-5 left-0 flex h-5 select-none items-center rounded-t bg-sky-500 text-[11px] leading-none text-white print:hidden">
            <div role="presentation" onPointerDown={onGrip} style={{ touchAction: "none" }} className="flex h-5 w-10 cursor-move items-center justify-center">⠿</div>
            <button type="button" aria-label="ลบกล่องข้อความ" onMouseDown={(e) => e.preventDefault()} onClick={() => editor.tf.removeNodes({ at: editor.api.findPath(el) })} className="h-5 px-1.5 hover:bg-sky-700">✕</button>
          </div>
        )}
      </div>
    </PlateElement>
  );
}

const TextBoxPlugin = createPlatePlugin({ key: TEXT_BOX, node: { isElement: true, component: TextBox } });
export const textBoxNode = () => ({ type: TEXT_BOX, children: [{ text: "" }] });
