import { toggleList } from "@platejs/list";
import { indent, outdent } from "@platejs/indent";
import { insertInlineEquation } from "@platejs/math";
import { insertImageFromFiles } from "@platejs/media";
import type { Value } from "platejs";
import { Plate, PlateContent, useEditorRef, useEditorSelector, usePlateEditor, type PlateEditor } from "platejs/react";
import { useLayoutEffect, useRef, useState } from "react";
import { BoldIcon, FormulaIcon, ImageIcon, ItalicIcon, ListIcon, UnderlineIcon } from "@/components/icons";
import { Button, Select } from "@/components/ui";
import { docHeading } from "@/lib/docHeading";
import { cn } from "@/lib/utils";
import { docPlugins, pageBreakNode, TEXT_BOX, textBoxNode } from "./docPlugins";
import { FormulaDrawer } from "./FormulaDrawer";

/**
 * Word-like teaching document: one flowing A4-width sheet. Page lines are drawn every A4 content height and a page break fills
 * up to the next line, so what the teacher sees is where the browser will cut the pages when printing (same mm/pt sizes on paper).
 */

/** School-wide frame: font, accent colour, header texts (doc_style + school name + the lesson's path). */
export type DocFrame = { font: string; accent: string; school: string; title: string; note: string };

// A4 with the print margins of @page teachdoc (index.css): what is left for the text.
export const PAGE_MM = { top: 20, bottom: 20, side: 20 };
const CONTENT_H_MM = 297 - PAGE_MM.top - PAGE_MM.bottom;
const mmToPx = (mm: number) => (mm * 96) / 25.4;

/** The sheet around the text: header, page lines, page-break spacing. `children` is the PlateContent. */
function DocSheet({ frame, value, children }: { frame: DocFrame; value: unknown; children: React.ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [pages, setPages] = useState(1);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const pageH = mmToPx(CONTENT_H_MM);
    const layout = () => {
      if (getComputedStyle(el).getPropertyValue("--doc-paged").trim() === "0") return setPages(1); // phone reflow: no pages
      const top0 = el.getBoundingClientRect().top;
      // In document order: each break pushes what follows to the next page line, which moves every later break.
      for (const b of el.querySelectorAll<HTMLElement>("[data-page-break]")) {
        b.style.height = "0px";
        const top = b.getBoundingClientRect().top - top0;
        b.style.height = `${pageH - (top % pageH)}px`;
      }
      setPages(Math.max(1, Math.ceil((el.scrollHeight - 1) / pageH)));
    };
    layout();
    const ro = new ResizeObserver(() => requestAnimationFrame(layout));
    ro.observe(el.firstElementChild ?? el); // pictures loading, window width
    return () => ro.disconnect();
  }, [value]);

  const title = frame.title ? docHeading(frame.title) : "";
  return (
    <div className="doc-sheet" style={{ fontFamily: `"${frame.font}", system-ui, sans-serif`, "--doc-accent": frame.accent } as React.CSSProperties}>
      <header className="doc-sheet-head">
        <div className="doc-sheet-brand">
          <span className="doc-sheet-name">{frame.school}</span>
        </div>
      </header>
      <div ref={box} className="doc-content" style={{ minHeight: `${CONTENT_H_MM}mm` }}>
        {children}
        {Array.from({ length: pages - 1 }, (_, i) => (
          <div key={i} aria-hidden className="doc-page-line" style={{ top: `${(i + 1) * CONTENT_H_MM}mm` }}><span>หน้า {i + 1} / {pages}</span></div>
        ))}
      </div>
      <footer className="doc-sheet-foot">
        <span className="doc-sheet-page">หน้า {pages} / {pages}</span>
        {title && <span className="doc-sheet-title">{title}</span>}
      </footer>
    </div>
  );
}

/** Read-only render (students, print). Each distinct value gets its own editor: Slate's node→path maps are keyed by object, so shared cached objects must be cloned. */
export function DocView({ value, frame }: { value: Value; frame: DocFrame }) {
  return <ViewInner key={JSON.stringify(value)} value={value} frame={frame} />;
}

function ViewInner({ value, frame }: { value: Value; frame: DocFrame }) {
  const [own] = useState(() => structuredClone(value));
  const editor = usePlateEditor({ plugins: docPlugins(), value: own });
  return (
    <Plate editor={editor} readOnly>
      <DocSheet frame={frame} value={own}>
        <PlateContent readOnly className="outline-none" />
      </DocSheet>
    </Plate>
  );
}

export function DocEditor({ initial, frame, uploadImage, onChange, onSaveNow, editorRef, header }: {
  initial: Value;
  frame: DocFrame;
  uploadImage: (dataUrl: string) => Promise<string>;
  onChange: (value: Value) => void;
  /** Ctrl/Cmd+S. */
  onSaveNow: () => void;
  /** Lets the page reach the editor (swap uploaded picture URLs in before saving). */
  editorRef?: React.MutableRefObject<PlateEditor | null>;
  /** Title row above the toolbar; sticks with it. */
  header?: React.ReactNode;
}) {
  const [own] = useState(() => structuredClone(initial));
  const editor = usePlateEditor({ plugins: docPlugins(uploadImage), value: own });
  if (editorRef) editorRef.current = editor;
  const [value, setValue] = useState<Value>(own);

  return (
    <Plate editor={editor} onValueChange={({ value: v }) => { setValue(v); onChange(v); }}>
      <div className="sticky top-0 z-10 -mx-1 mb-4 border-b bg-background px-1">
        {header}
        <Toolbar />
      </div>
      <div className="overflow-x-auto pb-6">
        <DocSheet frame={frame} value={value}>
          <PlateContent
            autoFocus
            className="outline-none"
            placeholder="พิมพ์เนื้อหา…"
            onKeyDown={(e) => {
              const mod = e.ctrlKey || e.metaKey;
              if (e.key === "Enter" && !mod && !e.shiftKey && editor.api.some({ match: { type: TEXT_BOX } })) { e.preventDefault(); editor.tf.insertText("\n"); return; } // a new line inside the box, not a new box
              if (!mod) return;
              if (e.key === "Enter") { e.preventDefault(); insertPageBreak(editor); return; }
              if (e.code === "KeyS" && !e.altKey && !e.shiftKey) { e.preventDefault(); onSaveNow(); return; }
              const n = e.altKey ? ({ Digit1: "h1", Digit2: "h2", Digit3: "h3" } as Record<string, string>)[e.code] : e.shiftKey && e.code === "KeyN" ? "p" : undefined;
              if (!n) return;
              e.preventDefault();
              editor.tf.setNodes({ type: n });
            }}
          />
        </DocSheet>
      </div>
    </Plate>
  );
}

const inTable = (editor: PlateEditor) => editor.api.some({ match: { type: "table" } });

/** Splits the block at the caret and puts a page break between the halves (not inside a table). */
function insertPageBreak(editor: PlateEditor) {
  if (inTable(editor)) return;
  editor.tf.withoutNormalizing(() => {
    editor.tf.insertBreak();
    const path = editor.api.block()?.[1];
    if (path) editor.tf.insertNodes(pageBreakNode() as never, { at: path, select: false });
  });
}

/** A floating text box after the current block (inside a table: after the table). */
function insertTextBox(editor: PlateEditor) {
  const top = editor.selection?.anchor.path[0]; // top-level index: inside a table that is the table's
  editor.tf.insertNodes(textBoxNode() as never, { at: [top === undefined ? editor.children.length : top + 1], select: true });
}

const FONT_SIZES = ["12pt", "14pt", "16pt", "18pt", "20pt", "24pt", "28pt"];
const COLORS = [["ดำ", ""], ["แดง", "#dc2626"], ["ส้ม", "#ea580c"], ["เขียว", "#16a34a"], ["น้ำเงิน", "#1d4ed8"], ["ม่วง", "#7c3aed"], ["เทา", "#6b7280"]] as const;
const MARKERS = [["เหลือง", "#fef08a"], ["เขียว", "#bbf7d0"], ["ชมพู", "#fbcfe8"], ["ฟ้า", "#bae6fd"], ["ส้ม", "#fed7aa"]] as const;
const LINE_HEIGHTS = [1, 1.15, 1.5, 2, 2.5] as const; // 1.5 = the sheet's default
const ALIGNS = [["ชิดซ้าย", "left"], ["กึ่งกลาง", "center"], ["ชิดขวา", "right"], ["เต็มแนว", "justify"]] as const;

const keep = (e: React.MouseEvent) => e.preventDefault(); // a toolbar click must not take the selection out of the text

function Tool({ label, onClick, active, disabled, children }: { label: string; onClick: () => void; active?: boolean; disabled?: boolean; children: React.ReactNode }) {
  return (
    <Button size="icon" variant="ghost" title={label} aria-label={label} aria-pressed={active} disabled={disabled} onMouseDown={keep} onClick={onClick} className={cn("h-8 w-8", active && "bg-accent-soft text-accent")}>
      {children}
    </Button>
  );
}

const Sep = () => <span aria-hidden className="mx-0.5 h-5 w-px bg-border" />;

function Toolbar() {
  const editor = useEditorRef();
  const file = useRef<HTMLInputElement>(null);
  const [formulaOpen, setFormulaOpen] = useState(false);
  const [colorOpen, setColorOpen] = useState(false);
  const [markerOpen, setMarkerOpen] = useState(false);
  const st = useEditorSelector((ed) => {
    const block = ed.api.block()?.[0] as { type?: string; align?: string; listStyleType?: string; lineHeight?: number } | undefined;
    const marks = (ed.api.marks() ?? {}) as Record<string, unknown>;
    return {
      style: block && ["h1", "h2", "h3"].includes(block.type ?? "") ? block.type! : "p",
      align: block?.align ?? "left",
      lineHeight: block?.lineHeight ?? 1.5,
      list: block?.listStyleType ?? "",
      size: (marks.fontSize as string) ?? "",
      color: (marks.color as string) ?? "",
      marker: (marks.backgroundColor as string) ?? "",
      bold: !!marks.bold, italic: !!marks.italic, underline: !!marks.underline, highlight: !!marks.highlight,
      table: inTable(ed),
      canUndo: ed.history.undos.length > 0, canRedo: ed.history.redos.length > 0,
    };
  }, []);
  const run = (f: () => void) => { f(); editor.tf.focus(); };
  const t = editor.tf as unknown as {
    insert: { table: (o: object, s?: object) => void; tableRow: () => void; tableColumn: () => void };
    remove: { table: () => void; tableRow: () => void; tableColumn: () => void };
    table: { merge: () => void; split: () => void };
    textAlign: { setNodes: (v: string) => void };
    lineHeight: { setNodes: (v: number) => void };
  };

  return (
    <div role="toolbar" aria-label="เครื่องมือจัดรูปแบบ" className="flex flex-wrap items-center justify-center gap-0.5 pb-1.5">
      <Tool label="เลิกทำ (Ctrl+Z)" disabled={!st.canUndo} onClick={() => run(() => editor.undo())}><Svg d="M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11" /></Tool>
      <Tool label="ทำซ้ำ (Ctrl+Y)" disabled={!st.canRedo} onClick={() => run(() => editor.redo())}><Svg d="m15 14 5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13" /></Tool>
      <Sep />
      <Select value={st.style} aria-label="รูปแบบย่อหน้า" className="h-8 w-28 text-xs" onChange={(e) => run(() => editor.tf.setNodes({ type: e.target.value }))}>
        <option value="p">ปกติ</option>
        <option value="h1">หัวข้อ 1</option>
        <option value="h2">หัวข้อ 2</option>
        <option value="h3">หัวข้อ 3</option>
      </Select>
      <Select value={st.size} aria-label="ขนาดตัวอักษร" className="h-8 w-20 text-xs" onChange={(e) => run(() => (e.target.value ? editor.tf.addMarks({ fontSize: e.target.value }) : editor.tf.removeMarks("fontSize")))}>
        <option value="">16</option>
        {FONT_SIZES.filter((s) => s !== "16pt").map((s) => <option key={s} value={s}>{parseInt(s)}</option>)}
      </Select>
      <Sep />
      <Tool label="ตัวหนา (Ctrl+B)" active={st.bold} onClick={() => run(() => editor.tf.toggleMark("bold"))}><BoldIcon className="h-3 w-3" /></Tool>
      <Tool label="ตัวเอียง (Ctrl+I)" active={st.italic} onClick={() => run(() => editor.tf.toggleMark("italic"))}><ItalicIcon className="h-3 w-3" /></Tool>
      <Tool label="ขีดเส้นใต้ (Ctrl+U)" active={st.underline} onClick={() => run(() => editor.tf.toggleMark("underline"))}><UnderlineIcon className="h-3 w-3" /></Tool>
      <div className="relative">
        <Tool label="สีตัวอักษร" onClick={() => setColorOpen((o) => !o)}>
          <span className="flex flex-col items-center text-[13px] font-bold leading-none">A<span className="mt-0.5 h-1 w-4 rounded-sm" style={{ background: st.color || "#000" }} /></span>
        </Tool>
        {colorOpen && (
          <div className="absolute left-0 top-9 z-20 flex gap-1 rounded-lg border border-input bg-background p-1.5 shadow-lg" onMouseLeave={() => setColorOpen(false)}>
            {COLORS.map(([name, c]) => (
              <button key={name} type="button" title={name} aria-label={`สี${name}`} onMouseDown={keep} onClick={() => { run(() => (c ? editor.tf.addMarks({ color: c }) : editor.tf.removeMarks("color"))); setColorOpen(false); }} className={cn("h-6 w-6 rounded-full border border-neutral-300", st.color === c && "ring-2 ring-ring ring-offset-1")} style={{ background: c || "#000" }} />
            ))}
          </div>
        )}
      </div>
      <div className="relative">
        <Tool label="ไฮไลต์ข้อความ" active={!!st.marker || st.highlight} onClick={() => setMarkerOpen((o) => !o)}>
          <span className="flex flex-col items-center"><Svg d="m9 11-6 6v3h9l3-3M22 12l-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" /><span className="-mt-0.5 h-1 w-4 rounded-sm" style={{ background: st.marker || "#fef08a" }} /></span>
        </Tool>
        {markerOpen && (
          <div className="absolute left-0 top-9 z-20 flex items-center gap-1 rounded-lg border border-input bg-background p-1.5 shadow-lg" onMouseLeave={() => setMarkerOpen(false)}>
            {MARKERS.map(([name, c]) => (
              <button key={name} type="button" title={name} aria-label={`ไฮไลต์สี${name}`} onMouseDown={keep} onClick={() => { run(() => { editor.tf.removeMarks("highlight"); editor.tf.addMarks({ backgroundColor: c }); }); setMarkerOpen(false); }} className={cn("h-6 w-6 rounded-full border border-neutral-300", st.marker === c && "ring-2 ring-ring ring-offset-1")} style={{ background: c }} />
            ))}
            <button type="button" title="ไม่ไฮไลต์" aria-label="ลบไฮไลต์" onMouseDown={keep} onClick={() => { run(() => { editor.tf.removeMarks("highlight"); editor.tf.removeMarks("backgroundColor"); }); setMarkerOpen(false); }} className="h-6 rounded-full border border-neutral-300 px-2 text-[11px]">ลบ</button>
          </div>
        )}
      </div>
      <Sep />
      {ALIGNS.map(([label, a]) => (
        <Tool key={a} label={label} active={st.align === a || (a === "left" && st.align === "start")} onClick={() => run(() => t.textAlign.setNodes(a === "left" ? "start" : a))}><Svg d={ALIGN_PATHS[a]} /></Tool>
      ))}
      <Sep />
      <Tool label="รายการสัญลักษณ์" active={st.list === "disc"} onClick={() => run(() => toggleList(editor, { listStyleType: "disc" }))}><ListIcon className="h-3 w-3" /></Tool>
      <Tool label="รายการตัวเลข" active={st.list === "decimal"} onClick={() => run(() => toggleList(editor, { listStyleType: "decimal" }))}><Svg d="M10 6h11M10 12h11M10 18h11M4 6h1v4M4 10h2M6 18H4c0-1 2-2 2-3s-1-1.5-2-1" /></Tool>
      <Select value={String(st.lineHeight)} aria-label="ระยะห่างระหว่างบรรทัด" title="ระยะห่างระหว่างบรรทัด" className="h-8 w-20 text-xs" onChange={(e) => run(() => t.lineHeight.setNodes(Number(e.target.value)))}>
        {LINE_HEIGHTS.map((h) => <option key={h} value={h}>↕ {h}</option>)}
      </Select>
      <Tool label="ลดการเยื้อง" onClick={() => run(() => outdent(editor))}><Svg d="M21 6H11M21 12H11M21 18H11M7 8l-4 4 4 4" /></Tool>
      <Tool label="เพิ่มการเยื้อง" onClick={() => run(() => indent(editor))}><Svg d="M21 6H11M21 12H11M21 18H11M3 8l4 4-4 4" /></Tool>
      <Sep />
      <Tool label="แทรกตาราง" disabled={st.table} onClick={() => run(() => t.insert.table({ rowCount: 3, colCount: 3 }, { select: true }))}><Svg d="M3 3h18v18H3zM3 9h18M3 15h18M9 3v18M15 3v18" /></Tool>
      <Tool label="แทรกรูปภาพ" onClick={() => file.current?.click()}><ImageIcon className="h-3 w-3" /></Tool>
      <input ref={file} type="file" accept="image/*" className="hidden" onChange={(e) => { if (e.target.files?.length) insertImageFromFiles(editor, e.target.files); e.target.value = ""; }} />
      <Tool label="แทรกกล่องข้อความ" onClick={() => run(() => insertTextBox(editor))}><Svg d="M3 5h18v14H3zM8 10h8M12 10v5" /></Tool>
      <Tool label="สูตร" onClick={() => setFormulaOpen(true)}><FormulaIcon className="h-3 w-3" /></Tool>
      <Tool label="ตัวแบ่งหน้า (Ctrl+Enter)" disabled={st.table} onClick={() => run(() => insertPageBreak(editor))}><Svg d="M4 4v5h16V4M4 20v-5h16v5M2 12h3M9 12h2M13 12h2M19 12h3" /></Tool>
      <FormulaDrawer open={formulaOpen} onOpenChange={setFormulaOpen} onInsert={(latex) => insertInlineEquation(editor, latex)} />
      {st.table && (
        <>
          <Sep />
          <span className="px-1 text-[12px] text-muted-foreground">ตาราง:</span>
          <TextTool onClick={() => run(() => t.insert.tableRow())}>+แถว</TextTool>
          <TextTool onClick={() => run(() => t.insert.tableColumn())}>+คอลัมน์</TextTool>
          <TextTool onClick={() => run(() => t.remove.tableRow())}>ลบแถว</TextTool>
          <TextTool onClick={() => run(() => t.remove.tableColumn())}>ลบคอลัมน์</TextTool>
          <TextTool onClick={() => run(() => t.table.merge())}>รวมเซลล์</TextTool>
          <TextTool onClick={() => run(() => t.table.split())}>แยกเซลล์</TextTool>
          <TextTool danger onClick={() => run(() => t.remove.table())}>ลบตาราง</TextTool>
        </>
      )}
    </div>
  );
}

function TextTool({ onClick, danger, children }: { onClick: () => void; danger?: boolean; children: React.ReactNode }) {
  return <Button size="sm" variant="ghost" onMouseDown={keep} onClick={onClick} className={cn("h-8 px-2 text-[12px]", danger && "text-destructive")}>{children}</Button>;
}

const ALIGN_PATHS = { left: "M3 6h18M3 12h12M3 18h15", center: "M3 6h18M6 12h12M4 18h16", right: "M3 6h18M9 12h12M6 18h15", justify: "M3 6h18M3 12h18M3 18h18" } as const;

function Svg({ d }: { d: string }) {
  return <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>;
}

