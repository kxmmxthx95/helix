import { useState } from "react";
import { useAuth } from "@/auth/AuthProvider";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import type { DocFrameInfo } from "@/components/DocPage";
import { DocSlotGrid } from "@/components/DocSlotGrid";
import { Plus, TrashIcon } from "@/components/icons";
import { useToast } from "@/components/Toast";
import { Button, Card, EmptyState, Field, Input, PageSpinner, Select } from "@/components/ui";
import { useLearningAreas } from "@/hooks/useCurriculum";
import { useSchoolSettings } from "@/hooks/useSettings";
import { countSlotContent, useAddDefaultTemplates, useCreateTemplate, useDeleteTemplate, useDocStyle, useDocTemplates, useRenameTemplate, useSaveDocStyle, useSaveSlots, type DocTemplateRow, type EditSlot } from "@/hooks/useDocTemplates";
import type { DocSlotKind, DocStyle } from "@/lib/database.types";
import { findSpot } from "@/lib/docTemplates";
import { canManageAcademic } from "@/lib/roles";
import { cn } from "@/lib/utils";

const err = (e: unknown) => (e instanceof Error ? e.message : "บันทึกไม่สำเร็จ");
const FONTS: DocStyle["font"][] = ["Sarabun", "Noto Sans Thai", "Noto Serif Thai"];

export function DocTemplates() {
  const { profile } = useAuth();
  const toast = useToast();
  const { data: areas = [], isLoading } = useLearningAreas();
  const [areaId, setAreaId] = useState("");
  const area = areas.find((a) => a.id === areaId) ?? areas.find((a) => a.id === profile?.learning_area_id) ?? areas[0] ?? null;
  const { data: templates = [], isLoading: loadingTemplates } = useDocTemplates(area?.id ?? null);
  const [templateId, setTemplateId] = useState("");
  const template = templates.find((t) => t.id === templateId) ?? templates[0] ?? null;
  const add = useCreateTemplate();
  const addDefaults = useAddDefaultTemplates();
  const { data: style } = useDocStyle();
  const { data: school } = useSchoolSettings();
  const frame: DocFrameInfo = { style: style ?? { font: "Sarabun", accent: "#1d4ed8", header_note: "" }, schoolName: school?.name_th || "ชื่อโรงเรียน" };

  if (!profile) return null;
  if (!canManageAcademic(profile.roles)) return <EmptyState title="หน้านี้สำหรับหัวหน้าและผู้บริหารเท่านั้น" />;
  if (isLoading) return <PageSpinner />;
  if (!area) return <EmptyState title="ยังไม่มีกลุ่มสาระ" />;
  const run = (p: Promise<unknown>) => p.catch((e) => toast(err(e), "error"));

  return (
    <div className="space-y-4">
      <div className="toolbar items-end gap-3">
        <Field label="กลุ่มสาระ">
          <Select value={area.id} onChange={(e) => { setAreaId(e.target.value); setTemplateId(""); }} className="max-w-xs">
            {areas.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </Select>
        </Field>
        <Button variant="outline" disabled={add.isPending} onClick={() => run(add.mutateAsync({ areaId: area.id, name: `หน้าใหม่ ${templates.length + 1}`, sortOrder: templates.length }).then(() => setTemplateId("")))}><Plus className="h-4 w-4" /> เพิ่มเทมเพลต</Button>
        <Button variant="outline" disabled={addDefaults.isPending} onClick={() => run(addDefaults.mutateAsync({ areaId: area.id, existing: templates }))}>เพิ่มชุดเริ่มต้น</Button>
      </div>

      {loadingTemplates ? <PageSpinner inline /> : templates.length === 0 ? (
        <EmptyState title="กลุ่มสาระนี้ยังไม่มีเทมเพลต" description="กด “เพิ่มชุดเริ่มต้น” เพื่อได้ 5 แบบ แล้วปรับเอง" />
      ) : (
        <div className="grid gap-4 md:grid-cols-[14rem_1fr]">
          <div className="space-y-1">
            {templates.map((t) => (
              <button key={t.id} onClick={() => setTemplateId(t.id)} className={cn("w-full rounded-md px-3 py-2 text-left text-[13px] hover:bg-muted", t.id === template?.id && "bg-accent-soft font-semibold text-accent")}>{t.name}</button>
            ))}
          </div>
          {template && <TemplateEditor frame={frame} key={`${template.id}:${template.slots.map((s) => `${s.id}${s.col}${s.row}${s.w}${s.h}${s.kind}`).join()}`} template={template} onDeleted={() => setTemplateId("")} />}
        </div>
      )}

      {profile.roles.some((r) => r === "super_admin" || r === "director") && <StyleCard />}
    </div>
  );
}

function TemplateEditor({ template, frame, onDeleted }: { template: DocTemplateRow; frame: DocFrameInfo; onDeleted: () => void }) {
  const toast = useToast();
  const [slots, setSlots] = useState<EditSlot[]>(() => template.slots.map(({ id, kind, col, row, w, h }) => ({ id, kind, col, row, w, h })));
  const [sel, setSel] = useState<number | null>(null);
  const [name, setName] = useState(template.name);
  const [confirm, setConfirm] = useState(false);
  const [dropping, setDropping] = useState<number | null>(null); // pages holding content in slots about to be deleted
  const save = useSaveSlots();
  const rename = useRenameTemplate();
  const del = useDeleteTemplate();
  const dirty = slots.length !== template.slots.length || slots.some((s) => { const o = template.slots.find((x) => x.id === s.id); return !o || o.kind !== s.kind || o.col !== s.col || o.row !== s.row || o.w !== s.w || o.h !== s.h; });

  const doSave = () => save.mutate({ templateId: template.id, saved: template.slots, next: slots }, { onSuccess: () => { setDropping(null); toast("บันทึกแล้ว", "success"); }, onError: (e) => { setDropping(null); toast(err(e), "error"); } });
  const addSlot = (kind: DocSlotKind) => {
    const spot = findSpot(slots, 4, 3) ?? findSpot(slots, 2, 2);
    if (!spot) return toast("หน้าเต็มแล้ว ไม่มีที่ว่างสำหรับช่องใหม่", "error");
    setSlots([...slots, { kind, ...spot }]);
    setSel(slots.length);
  };
  const flip = () => sel !== null && setSlots(slots.map((s, i) => (i === sel ? { ...s, kind: s.kind === "image" ? "content" : "image" } : s)));
  const remove = () => { if (sel === null) return; setSlots(slots.filter((_, i) => i !== sel)); setSel(null); };

  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-end gap-2">
        <Field label="ชื่อเทมเพลต"><Input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name.trim() !== template.name && rename.mutate({ id: template.id, name: name.trim() }, { onError: (e) => { toast(err(e), "error"); setName(template.name); } })} /></Field>
        <Button variant="destructive" onClick={() => setConfirm(true)}><TrashIcon className="h-4 w-4" /> ลบเทมเพลต</Button>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => addSlot("content")}><Plus className="h-4 w-4" /> ช่องเนื้อหา</Button>
        <Button variant="outline" onClick={() => addSlot("image")}><Plus className="h-4 w-4" /> ช่องรูป</Button>
        <Button variant="outline" disabled={sel === null} onClick={flip}>สลับเนื้อหา/รูป</Button>
        <Button variant="destructive" disabled={sel === null} onClick={remove}>ลบช่อง</Button>
      </div>
      <DocSlotGrid frame={frame} slots={slots} selected={sel} onSelect={setSel} onChange={setSlots} />
      <Button disabled={!dirty || save.isPending} onClick={() => {
        const removed = template.slots.filter((o) => !slots.some((s) => s.id === o.id)).map((o) => o.id);
        countSlotContent(removed).then((n) => (n > 0 ? setDropping(n) : doSave()), (e) => toast(err(e), "error"));
      }}>บันทึก layout</Button>
      <ConfirmDialog open={dropping !== null} title="ช่องที่ลบมีเนื้อหาอยู่" description={`มีเนื้อหาใน ${dropping} หน้า เนื้อหาจะถูกซ่อนไว้ ไม่ถูกลบ และกลับมาเมื่อเพิ่มช่องนั้นอีก`} confirmLabel="บันทึกต่อ" pending={save.isPending} onCancel={() => setDropping(null)} onConfirm={doSave} />
      <ConfirmDialog open={confirm} title={`ลบเทมเพลต “${template.name}”`} description="เอกสารที่ใช้เทมเพลตนี้จะเสียช่องไปด้วย" pending={del.isPending} onCancel={() => setConfirm(false)} onConfirm={() => del.mutate(template.id, { onSuccess: () => { setConfirm(false); onDeleted(); }, onError: (e) => { toast(err(e), "error"); setConfirm(false); } })} />
    </Card>
  );
}

/** School-wide look every document shares; only super_admin / director reach this (the DB policy says the same). */
function StyleCard() {
  const toast = useToast();
  const { data: style } = useDocStyle();
  const save = useSaveDocStyle();
  if (!style) return null;
  return <StyleForm key={style.updated_at} style={style} pending={save.isPending} onSave={(p) => save.mutate(p, { onSuccess: () => toast("บันทึกแล้ว", "success"), onError: (e) => toast(err(e), "error") })} />;
}

function StyleForm({ style, pending, onSave }: { style: DocStyle; pending: boolean; onSave: (p: Pick<DocStyle, "font" | "accent" | "header_note">) => void }) {
  const [font, setFont] = useState(style.font);
  const [accent, setAccent] = useState(style.accent);
  const [note, setNote] = useState(style.header_note);
  return (
    <Card className="space-y-3 p-4">
      <h2 className="text-[15px] font-semibold">รูปแบบกลางของโรงเรียน (ทุกกลุ่มสาระใช้ร่วมกัน)</h2>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="ฟอนต์"><Select value={font} onChange={(e) => setFont(e.target.value as DocStyle["font"])}>{FONTS.map((f) => <option key={f}>{f}</option>)}</Select></Field>
        <Field label="สีหลัก"><Input type="color" value={accent} onChange={(e) => setAccent(e.target.value)} /></Field>
        <Field label="ข้อความใต้ชื่อโรงเรียนในหัวกระดาษ"><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      </div>
      <Button disabled={pending} onClick={() => onSave({ font, accent, header_note: note.trim() })}>บันทึก</Button>
    </Card>
  );
}
