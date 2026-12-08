import { useMemo, useRef, useState } from "react";
import { AlertTriangle, FileUp } from "@/components/icons";
import { Sheet } from "@/components/Sheet";
import { Button, Card } from "@/components/ui";
import type { TemplateWithSlots } from "@/hooks/useTeachingDoc";
import { readTable, type CsvIssue } from "@/lib/csv";
import { contentSlots, resolveDocRow } from "@/lib/docTemplates";

type Page = { template_id: string; blocks: Record<string, string> };

/** Pick CSV → preview → confirm. One row = one page: `เทมเพลต` + `ช่อง 1…N` (text of the template's content slots, reading order). Pages are appended to the open draft; nothing is saved until the teacher presses บันทึก. */
export function ImportDocSheet({ open, onOpenChange, templates, room, onImport }: { open: boolean; onOpenChange: (open: boolean) => void; templates: TemplateWithSlots[]; room: number; onImport: (pages: Page[]) => void }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [parsed, setParsed] = useState<{ rows: Record<string, string>[]; issues: CsvIssue[] } | null>(null);

  const byName = useMemo(() => new Map(templates.map((t) => [t.name.trim().toLowerCase(), t])), [templates]);
  const slotCount = Math.max(1, ...templates.map((t) => contentSlots(t.slots).length));
  const columns = useMemo(() => [{ key: "template", header: "เทมเพลต", required: true }, ...Array.from({ length: slotCount }, (_, i) => ({ key: `s${i + 1}`, header: `ช่อง ${i + 1}` }))], [slotCount]);

  const resolved = (parsed?.rows ?? []).map((r, i) => ({ row: i + 2, out: resolveDocRow(r, byName) }));
  const ready = resolved.flatMap((r) => ("issue" in r.out ? [] : [r.out]));
  const bad = resolved.flatMap((r) => ("issue" in r.out ? [{ row: r.row, issue: r.out.issue }] : []));
  const tooMany = ready.length > room;

  const reset = () => { setParsed(null); if (fileInput.current) fileInput.current.value = ""; };
  const skipped = [...(parsed?.issues.map((i) => ({ row: i.row, issue: i.message })) ?? []), ...bad];

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => { if (!next) reset(); onOpenChange(next); }}
      title="นำเข้าหน้าเอกสาร"
      description="ไฟล์ CSV — 1 แถว = 1 หน้า ตรวจตัวอย่างก่อนยืนยัน"
      footer={parsed ? (
        <div className="flex gap-2">
          <Button variant="outline" className="flex-1" onClick={reset}>เลือกไฟล์ใหม่</Button>
          <Button className="flex-1" disabled={ready.length === 0 || tooMany} onClick={() => { onImport(ready); reset(); onOpenChange(false); }}>{`เพิ่ม ${ready.length} หน้า`}</Button>
        </div>
      ) : (
        <Button size="lg" className="w-full" onClick={() => fileInput.current?.click()}><FileUp className="h-3 w-3" />เลือกไฟล์ CSV</Button>
      )}
    >
      <div className="space-y-4">
        {!parsed && (
          <Card className="space-y-2">
            <p className="text-sm font-medium">คอลัมน์</p>
            <p data-selectable className="font-mono text-xs text-muted-foreground">{columns.map((c) => c.header).join(",")}</p>
            <p className="text-xs text-muted-foreground">“เทมเพลต” ต้องตรงกับชื่อเทมเพลต ส่วน “ช่อง n” คือข้อความของช่องเนื้อหาลำดับที่ n (บนลงล่าง ซ้ายไปขวา ไม่นับช่องรูป) ขึ้นบรรทัดใหม่ในช่องได้ ช่องรูปใส่ในหน้าแก้ไขเอง</p>
            <ul className="space-y-0.5 text-xs text-muted-foreground">
              {templates.map((t) => <li key={t.id}>{t.name} — {contentSlots(t.slots).length} ช่องข้อความ</li>)}
            </ul>
            <input ref={fileInput} type="file" accept=".csv,text/csv" className="hidden" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setParsed(readTable(await f.text(), columns)); }} />
          </Card>
        )}
        {parsed && (
          <>
            {skipped.length > 0 && (
              <Card className="space-y-1 border-warning/40">
                <p className="flex items-center gap-2 text-sm font-medium text-warning"><AlertTriangle className="h-3 w-3" />ข้ามไป {skipped.length} แถว</p>
                <ul className="space-y-0.5 text-xs text-muted-foreground">
                  {skipped.slice(0, 5).map((s, i) => <li key={i}>บรรทัด {s.row}: {s.issue}</li>)}
                  {skipped.length > 5 && <li>และอีก {skipped.length - 5} แถว</li>}
                </ul>
              </Card>
            )}
            {ready.length === 0 && <Card className="text-sm text-destructive">ไม่มีแถวที่นำเข้าได้</Card>}
            {tooMany && <Card className="text-sm text-destructive">เอกสารมีได้ไม่เกิน 60 หน้า เพิ่มได้อีก {room} หน้า แต่ไฟล์มี {ready.length} หน้า</Card>}
            {ready.length > 0 && !tooMany && <p className="text-sm text-muted-foreground">จะเพิ่มต่อท้ายเอกสาร {ready.length} หน้า (ยังไม่บันทึกจนกว่าจะกด “บันทึก”)</p>}
          </>
        )}
      </div>
    </Sheet>
  );
}
