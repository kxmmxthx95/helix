import { useState } from "react";
import { PencilIcon } from "@/components/icons";
import { Button, Input } from "@/components/ui";

/** Click-to-edit name — swaps to an Input on click, saves on blur/Enter. Used for both lesson and topic rename. */
export function EditableName({
  value,
  onSave,
  noMotion,
}: {
  value: string;
  onSave: (name: string) => void;
  /** Drops the press-scale animation on the pencil button. */
  noMotion?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);

  function save() {
    setEditing(false);
    const name = draft.trim();
    if (name && name !== value) onSave(name);
  }

  return (
    <>
      <Button
        size="icon"
        variant="ghost"
        aria-label="แก้ไขชื่อ"
        className={noMotion ? "active:scale-100" : undefined}
        onClick={() => {
          setDraft(value);
          setEditing(true);
        }}
      >
        <PencilIcon className="h-3 w-3" />
      </Button>
      {editing && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
          onMouseDown={(e) => e.target === e.currentTarget && setEditing(false)}
          onKeyDown={(e) => e.key === "Escape" && setEditing(false)}
        >
          <form
            role="dialog"
            aria-modal="true"
            aria-label="แก้ไขชื่อ"
            className="flex w-full max-w-md flex-col gap-4 rounded-2xl border border-border bg-card p-5 shadow-xl"
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            <h2 className="text-sm font-bold">แก้ไขชื่อ</h2>
            <Input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} aria-label="ชื่อ" />
            <div className="flex gap-2">
              <Button type="button" variant="outline" className="flex-1" onClick={() => setEditing(false)}>
                ยกเลิก
              </Button>
              <Button type="submit" className="flex-1" disabled={!draft.trim()}>
                บันทึก
              </Button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}
