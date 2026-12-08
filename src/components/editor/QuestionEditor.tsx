import { useListToolbarButton, useListToolbarButtonState } from "@platejs/list/react";
import { insertInlineEquation } from "@platejs/math";
import { insertImageFromFiles } from "@platejs/media";
import type { Value } from "platejs";
import { Plate, PlateContent, useEditorRef, useEditorSelector, usePlateEditor } from "platejs/react";
import { useRef, useState } from "react";
import { BoldIcon, FormulaIcon, HighlightIcon, ImageIcon, ItalicIcon, ListIcon, UnderlineIcon } from "@/components/icons";
import { useToast } from "@/components/Toast";
import { Button, Select } from "@/components/ui";
import { examQuestionPlugins } from "./plateConfig";
import { FormulaDrawer } from "./FormulaDrawer";

/**
 * Controlled Plate.js editor for the โจทย์ field —
 * bold/italic/underline/highlight/bullet-list/KaTeX formula/image.
 *
 * ensureQuestionId resolves (creating a draft row on first call if needed)
 * the question id an uploaded image's storage path attaches to — see
 * examQuestionPlugins in plateConfig for why this can't just be a plain id.
 *
 * compact drops every button but formula/image and shrinks the box — for a
 * short field like an answer choice, where a full toolbar + 192px box per
 * option (times 4+ choices) would dwarf the actual question.
 */
export function QuestionEditor({
  value,
  onChange,
  ensureQuestionId,
  compact = false,
  noImages = false,
  headings = false,
  placeholder = "พิมพ์โจทย์…",
}: {
  value: Value;
  onChange: (value: Value) => void;
  ensureQuestionId: () => Promise<string>;
  compact?: boolean;
  /** Hides the image button (teaching documents put pictures in image slots, not in the text). */
  noImages?: boolean;
  /** Word-style paragraph styles (หัวข้อ 1-3) in the toolbar, plus Ctrl/Cmd+Alt+1-3 and Ctrl+Shift+N. */
  headings?: boolean;
  placeholder?: string;
}) {
  const toast = useToast();
  const editor = usePlateEditor({ plugins: examQuestionPlugins(ensureQuestionId, (message) => toast(message, "error")), value });

  return (
    <Plate editor={editor} onChange={({ value: next }) => onChange(next)}>
      {compact ? (
        // One row: text box, then the formula/image buttons.
        <div className="flex items-start gap-1">
          <PlateContent
            className="min-h-9 min-w-0 flex-1 rounded-lg border border-input bg-background px-2.5 py-2 text-xs outline-none transition-colors focus-visible:border-ring"
            placeholder={placeholder}
          />
          <Toolbar compact noImages={noImages} headings={false} />
        </div>
      ) : (
        // Toolbar and text share one bordered box.
        <div className="rounded-lg border border-input bg-background transition-colors focus-within:border-ring">
          <div className="border-b border-border">
            <Toolbar compact={false} noImages={noImages} headings={headings} />
          </div>
          <PlateContent
            className="min-h-40 px-3 py-2.5 text-sm outline-none"
            placeholder={placeholder}
            onKeyDown={headings ? (e) => {
              const mod = e.ctrlKey || e.metaKey;
              const n = mod && e.altKey ? ({ Digit1: "h1", Digit2: "h2", Digit3: "h3" } as Record<string, string>)[e.code] : mod && e.shiftKey && e.code === "KeyN" ? "p" : undefined;
              if (!n) return;
              e.preventDefault();
              editor.tf.setNodes({ type: n });
            } : undefined}
          />
        </div>
      )}
    </Plate>
  );
}

/** useListToolbarButtonState/useEditorRef need the Plate store from context — must render as a child of <Plate>, not alongside it. */
function Toolbar({ compact, noImages, headings }: { compact: boolean; noImages: boolean; headings: boolean }) {
  const editor = useEditorRef();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [formulaOpen, setFormulaOpen] = useState(false);
  const listState = useListToolbarButtonState({ nodeType: "disc" });
  const listButton = useListToolbarButton(listState);
  const style = useEditorSelector((ed) => { const t = ed.api.block()?.[0]?.type; return t === "h1" || t === "h2" || t === "h3" ? t : "p"; }, []);

  return (
    <div className="flex flex-wrap items-center gap-0.5 p-1">
      {!compact && (
        <>
          {headings && (
            <Select value={style} aria-label="สไตล์" className="h-8 w-28 text-xs" onChange={(e) => { editor.tf.setNodes({ type: e.target.value }); editor.tf.focus(); }}>
              <option value="p">ปกติ</option>
              <option value="h1">หัวข้อ 1</option>
              <option value="h2">หัวข้อ 2</option>
              <option value="h3">หัวข้อ 3</option>
            </Select>
          )}
          <Button size="icon" variant="ghost" aria-label="ตัวหนา" onMouseDown={(e) => e.preventDefault()} onClick={() => editor.tf.toggleMark("bold")}>
            <BoldIcon className="h-3 w-3" />
          </Button>
          <Button size="icon" variant="ghost" aria-label="ตัวเอียง" onMouseDown={(e) => e.preventDefault()} onClick={() => editor.tf.toggleMark("italic")}>
            <ItalicIcon className="h-3 w-3" />
          </Button>
          <Button size="icon" variant="ghost" aria-label="ขีดเส้นใต้" onMouseDown={(e) => e.preventDefault()} onClick={() => editor.tf.toggleMark("underline")}>
            <UnderlineIcon className="h-3 w-3" />
          </Button>
          <Button size="icon" variant="ghost" aria-label="ไฮไลต์" onMouseDown={(e) => e.preventDefault()} onClick={() => editor.tf.toggleMark("highlight")}>
            <HighlightIcon className="h-3 w-3" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            aria-label="รายการ"
            aria-pressed={listButton.props.pressed}
            onClick={listButton.props.onClick}
            onMouseDown={listButton.props.onMouseDown}
          >
            <ListIcon className="h-3 w-3" />
          </Button>
        </>
      )}
      <Button
        size="icon"
        variant="ghost"
        aria-label="สูตร"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => setFormulaOpen(true)}
      >
        <FormulaIcon className="h-3 w-3" />
      </Button>
      <FormulaDrawer
        open={formulaOpen}
        onOpenChange={setFormulaOpen}
        onInsert={(latex) => insertInlineEquation(editor, latex)}
      />
      {!noImages && (
        <>
      <Button
        size="icon"
        variant="ghost"
        aria-label="แทรกรูปภาพ"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => fileInputRef.current?.click()}
      >
        <ImageIcon className="h-3 w-3" />
      </Button>
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) insertImageFromFiles(editor, e.target.files);
          e.target.value = "";
        }}
      />
        </>
      )}
    </div>
  );
}
