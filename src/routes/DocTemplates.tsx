import { useState } from "react";
import { useAuth } from "@/auth/AuthProvider";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { DocPageFrame, type DocFrameInfo } from "@/components/DocPage";
import { DocSlotGrid, SLOT_LABEL, slotTone, TemplateThumb } from "@/components/DocSlotGrid";
import { CopyIcon, DocumentTextIcon, ImageIcon, Plus, TrashIcon } from "@/components/icons";
import { useToast } from "@/components/Toast";
import { Button, Card, EmptyState, Field, Input, PageSpinner } from "@/components/ui";
import { useSchoolSettings } from "@/hooks/useSettings";
import { countSlotContent, useAddDefaultTemplates, useCreateTemplate, useDeleteTemplate, useDocStyle, useDocTemplates, useDuplicateTemplate, useRenameTemplate, useSaveDocStyle, useSaveSlots, type DocTemplateRow, type EditSlot } from "@/hooks/useDocTemplates";
import type { DocSlotKind, DocStyle } from "@/lib/database.types";
import { canPlace, findSpot, GALLERY_TEMPLATES, MATH_TEMPLATES, type Box, type SlotDraft } from "@/lib/docTemplates";
import { canManageAcademic } from "@/lib/roles";
import { cn } from "@/lib/utils";

const err = (e: unknown) => (e instanceof Error ? e.message : "บันทึกไม่สำเร็จ");
const FONTS: DocStyle["font"][] = ["Sarabun", "Noto Sans Thai", "Noto Serif Thai"];
const ACCENTS = ["#1d4ed8", "#0f766e", "#b45309", "#be123c", "#6d28d9", "#334155"];
const box = (s: Box): Box => ({ col: s.col, row: s.row, w: s.w, h: s.h });

/** iOS-style segmented control (same look as the filter sheets). */
function Segmented<T extends string>({ value, onChange, options, label, className }: { value: T; onChange: (v: T) => void; options: [T, string, React.ReactNode?][]; label: string; className?: string }) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("flex rounded-xl bg-secondary p-0.5", className)}>
      {options.map(([id, name, icon]) => (
        <button key={id} type="button" role="radio" aria-checked={value === id} onClick={() => onChange(id)} className={cn("tappable flex min-w-0 flex-1 items-center justify-center gap-1.5 truncate rounded-[10px] px-3 py-1.5 text-[13px] font-medium transition-colors", value === id ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
          {icon}{name}
        </button>
      ))}
    </div>
  );
}

export function DocTemplates() {
  const { profile } = useAuth();
  const [tab, setTab] = useState<"pages" | "style">("pages");
  const { data: style } = useDocStyle();
  const { data: school } = useSchoolSettings();

  if (!profile) return null;
  if (!canManageAcademic(profile.roles)) return <EmptyState title="หน้านี้สำหรับหัวหน้าและผู้บริหารเท่านั้น" />;
  const canStyle = profile.roles.some((r) => r === "super_admin" || r === "director");
  const frame: DocFrameInfo = { style: style ?? { font: "Sarabun", accent: "#1d4ed8", header_note: "" }, schoolName: school?.name_en || school?.name_th || "ชื่อโรงเรียน" };

  return (
    <div className="space-y-4">
      {canStyle && <Segmented label="ส่วนที่แก้" className="w-full sm:w-72" value={tab} onChange={setTab} options={[["pages", "เทมเพลตหน้า"], ["style", "รูปแบบกลาง"]]} />}
      {tab === "pages" || !canStyle ? <Workspace frame={frame} /> : <StyleCard frame={frame} />}
    </div>
  );
}

/* ───────────────────────── templates ───────────────────────── */

function Workspace({ frame }: { frame: DocFrameInfo }) {
  const toast = useToast();
  const { data: templates = [], isLoading } = useDocTemplates();
  const [templateId, setTemplateId] = useState("");
  const [showGallery, setShowGallery] = useState(false);
  const template = templates.find((t) => t.id === templateId) ?? templates[0] ?? null;
  const add = useCreateTemplate();
  const addDefaults = useAddDefaultTemplates();
  const dup = useDuplicateTemplate();
  const run = (p: Promise<unknown>) => p.catch((e) => toast(err(e), "error"));
  const sortOrder = templates.reduce((max, t) => Math.max(max, t.sort_order), -1) + 1;
  const create = (layout?: { name: string; slots: SlotDraft[] }) => {
    const base = layout?.name ?? "หน้าใหม่";
    const names = new Set(templates.map((t) => t.name));
    let name = layout ? base : `${base} ${sortOrder + 1}`;
    for (let n = layout ? 2 : sortOrder + 2; names.has(name); n++) name = `${base} ${n}`;
    return run(add.mutateAsync({ name, sortOrder, slots: layout?.slots }).then((id) => {
      setTemplateId(id);
      setShowGallery(false);
    }));
  };
  const defaults = () => run(addDefaults.mutateAsync({ existing: templates }));
  const adding = add.isPending || addDefaults.isPending;
  const galleryOpen = !template || showGallery;

  if (isLoading) return <PageSpinner inline />;
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {template && <Button variant="tinted" aria-expanded={galleryOpen} aria-controls={galleryOpen ? "doc-template-gallery" : undefined} onClick={() => setShowGallery(!showGallery)}>{galleryOpen ? "ปิดคลังเทมเพลต" : "เลือกจากคลังเทมเพลต"}</Button>}
        <Button variant="outline" disabled={adding} onClick={() => create()}><Plus className="h-4 w-4" /> สร้างเทมเพลตเปล่า</Button>
        <Button variant="ghost" disabled={adding} onClick={defaults}>{template ? "เติมชุดเริ่มต้นที่ยังไม่มี" : "เพิ่มชุดเริ่มต้น 5 แบบ"}</Button>
      </div>
      {galleryOpen && (
        <Card id="doc-template-gallery" className="space-y-3 p-4">
          <h2 className="text-[15px] font-semibold">คลังเทมเพลตหน้า</h2>
          <p className="text-[13px] text-muted-foreground">เลือกแบบเพื่อเพิ่มเป็นเทมเพลตของโรงเรียน ทุกกลุ่มสาระใช้ร่วมกัน</p>
          {([
            ["โจทย์คณิตศาสตร์พร้อมตัวเลข", MATH_TEMPLATES],
            ["รูปแบบจัดหน้าทั่วไป", GALLERY_TEMPLATES],
          ] as const).map(([label, layouts]) => (
            <section key={label} aria-label={label} className="space-y-2">
              <h3 className="text-[13px] font-semibold">{label}</h3>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
                {layouts.map((layout) => (
                  <button key={layout.name} type="button" disabled={adding} onClick={() => create(layout)} className="tappable flex flex-col items-center gap-2 rounded-xl border border-border p-3 text-center text-[13px] font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60">
                    <TemplateThumb slots={layout.slots} className="w-full max-w-28 ring-1 ring-slate-400" sketch />
                    <span>{layout.name}</span>
                  </button>
                ))}
              </div>
            </section>
          ))}
        </Card>
      )}
      {template && <div className="grid items-start gap-4 xl:grid-cols-[14.5rem_minmax(0,1fr)_19rem]">
      <aside aria-label="รายการเทมเพลต" className="space-y-2 xl:sticky xl:top-4">
        <div className="flex items-center justify-between px-1">
          <h2 className="text-[13px] font-semibold">เทมเพลต <span className="font-normal text-muted-foreground">{templates.length}</span></h2>
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1 xl:flex-col xl:overflow-visible xl:pb-0">
          {templates.map((t) => {
            const on = t.id === template.id;
            return (
              <button key={t.id} type="button" aria-current={on} onClick={() => setTemplateId(t.id)} className={cn("tappable flex w-44 shrink-0 items-center gap-3 rounded-xl p-2 text-left transition-colors xl:w-full", on ? "bg-accent-soft shadow-[inset_0_0_0_1.5px_hsl(var(--accent))]" : "bg-card shadow-card hover:bg-muted")}>
                <TemplateThumb slots={t.slots} className="w-11 shrink-0" />
                <span className="min-w-0">
                  <span className={cn("block truncate text-[13px] font-semibold", on && "text-accent")}>{t.name}</span>
                  <span className="block text-xs text-muted-foreground">{t.slots.length} ช่อง</span>
                </span>
              </button>
            );
          })}
        </div>
      </aside>
      <Editor key={`${template.id}:${template.slots.map((s) => `${s.id}${s.col}${s.row}${s.w}${s.h}${s.kind}`).join()}`} frame={frame} template={template} onDeleted={() => setTemplateId("")} onDuplicate={() => run(dup.mutateAsync({ source: template, existing: templates }).then(setTemplateId))} duplicating={dup.isPending} />
      </div>}
    </>
  );
}

/** Canvas (middle) and inspector (right) of one template; they share the slot list being edited. */
function Editor({ template, frame, onDeleted, onDuplicate, duplicating }: { template: DocTemplateRow; frame: DocFrameInfo; onDeleted: () => void; onDuplicate: () => void; duplicating: boolean }) {
  const toast = useToast();
  const original: EditSlot[] = template.slots.map(({ id, kind, col, row, w, h }) => ({ id, kind, col, row, w, h }));
  const [slots, setSlots] = useState<EditSlot[]>(original);
  const [sel, setSel] = useState<number | null>(null);
  const [name, setName] = useState(template.name);
  const [confirm, setConfirm] = useState(false);
  const [dropping, setDropping] = useState<number | null>(null); // pages holding content in slots about to be deleted
  const save = useSaveSlots();
  const rename = useRenameTemplate();
  const del = useDeleteTemplate();
  const dirty = slots.length !== template.slots.length || slots.some((s) => { const o = template.slots.find((x) => x.id === s.id); return !o || o.kind !== s.kind || o.col !== s.col || o.row !== s.row || o.w !== s.w || o.h !== s.h; });
  const cur = sel !== null ? slots[sel] : undefined;

  const doSave = () => save.mutate({ templateId: template.id, saved: template.slots, next: slots }, { onSuccess: () => { setDropping(null); toast("บันทึกแล้ว", "success"); }, onError: (e) => { setDropping(null); toast(err(e), "error"); } });
  const trySave = () => {
    const removed = template.slots.filter((o) => !slots.some((s) => s.id === o.id)).map((o) => o.id);
    countSlotContent(removed).then((n) => (n > 0 ? setDropping(n) : doSave()), (e) => toast(err(e), "error"));
  };
  const addSlot = (kind: DocSlotKind) => {
    const spot = findSpot(slots, 4, 3) ?? findSpot(slots, 2, 2);
    if (!spot) return toast("หน้าเต็มแล้ว ไม่มีที่ว่างสำหรับช่องใหม่", "error");
    setSlots([...slots, { kind, ...spot }]);
    setSel(slots.length);
  };
  const removeAt = (i: number) => { setSlots(slots.filter((_, j) => j !== i)); setSel(null); };
  const setKind = (kind: DocSlotKind) => sel !== null && setSlots(slots.map((s, i) => (i === sel ? { ...s, kind } : s)));
  /** Nudge one number of the selected box; null when it would leave the page or hit a neighbour. */
  const nudge = (k: keyof Box, d: number): EditSlot[] | null => {
    if (sel === null || !cur) return null;
    const next = { ...box(cur), [k]: cur[k] + d };
    return canPlace(next, slots.filter((_, j) => j !== sel).map(box)) ? slots.map((s, i) => (i === sel ? { ...s, ...next } : s)) : null;
  };

  return (
    <>
      <section aria-label="กระดาษ" className="relative min-w-0">
        <div className="rounded-2xl bg-muted p-3 sm:p-6" style={{ backgroundImage: "radial-gradient(hsl(var(--border) / 0.7) 1px, transparent 1px)", backgroundSize: "16px 16px" }}>
          <div className="mx-auto mb-4 flex max-w-[32rem] flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => addSlot("content")}><Plus className="h-4 w-4" /> ช่องเนื้อหา</Button>
            <Button size="sm" variant="outline" onClick={() => addSlot("image")}><Plus className="h-4 w-4" /> ช่องรูป</Button>
            <span className="ml-auto hidden text-xs text-muted-foreground sm:block">ลากเพื่อย้าย · ลากจุดมุมเพื่อปรับขนาด · ลูกศรขยับทีละช่อง</span>
          </div>
          <div className="mx-auto max-w-[32rem]"><DocSlotGrid frame={frame} slots={slots} selected={sel} onSelect={setSel} onChange={setSlots} onRemove={removeAt} /></div>
        </div>
        {dirty && (
          <div role="status" className="sticky bottom-3 z-20 mx-auto mt-3 flex max-w-xl items-center gap-2 rounded-2xl bg-foreground p-2 pl-4 text-background shadow-drawer animate-in fade-in slide-in-from-bottom-2">
            <span className="min-w-0 flex-1 truncate text-[13px]">มีการเปลี่ยนแปลงที่ยังไม่บันทึก</span>
            <Button size="sm" variant="ghost" className="text-background hover:bg-background/15" onClick={() => { setSlots(original); setSel(null); }}>ยกเลิก</Button>
            <Button size="sm" variant="accent" disabled={save.isPending} onClick={trySave}>บันทึก layout</Button>
          </div>
        )}
      </section>

      <Card className="space-y-5 p-4 xl:sticky xl:top-4">
        <Field label="ชื่อเทมเพลต">
          <Input value={name} onChange={(e) => setName(e.target.value)} onBlur={() => name.trim() && name.trim() !== template.name && rename.mutate({ id: template.id, name: name.trim() }, { onError: (e) => { toast(err(e), "error"); setName(template.name); } })} />
        </Field>

        <section aria-label="ช่องในหน้านี้" className="space-y-2">
          <h3 className="text-[13px] font-semibold">ช่องในหน้านี้ <span className="font-normal text-muted-foreground">{slots.length}</span></h3>
          {slots.length === 0 ? <p className="rounded-lg bg-muted p-3 text-xs text-muted-foreground">ยังไม่มีช่อง กด “ช่องเนื้อหา” หรือ “ช่องรูป” เหนือกระดาษ</p> : (
            <ul className="space-y-1">
              {slots.map((s, i) => (
                <li key={s.id ?? `n${i}`}>
                  <button type="button" onClick={() => setSel(i)} aria-pressed={sel === i} className={cn("tappable flex w-full items-center gap-2 rounded-lg border px-2 py-1.5 text-left text-[13px]", sel === i ? slotTone(s.kind) : "border-transparent hover:bg-muted")}>
                    <span className="grid h-5 w-5 shrink-0 place-items-center rounded-full bg-current text-[11px] font-semibold"><b className="text-white">{i + 1}</b></span>
                    {s.kind === "image" ? <ImageIcon className="h-4 w-4" /> : <DocumentTextIcon className="h-4 w-4" />}
                    <span className="flex-1 font-medium">{SLOT_LABEL[s.kind]}</span>
                    <span className="text-xs tabular-nums opacity-70">{s.w} × {s.h}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        {cur && sel !== null ? (
          <section aria-label={`ช่องที่ ${sel + 1}`} className="space-y-3 border-t border-border pt-4">
            <h3 className="text-[13px] font-semibold">ช่องที่ {sel + 1}</h3>
            <Segmented label="ชนิดช่อง" value={cur.kind} onChange={setKind} options={[["content", "เนื้อหา", <DocumentTextIcon key="c" className="h-4 w-4" />], ["image", "รูป", <ImageIcon key="i" className="h-4 w-4" />]]} />
            <div className="grid grid-cols-2 gap-2">
              {([["col", "ซ้าย"], ["row", "บน"], ["w", "กว้าง"], ["h", "สูง"]] as [keyof Box, string][]).map(([k, label]) => {
                const less = nudge(k, -1);
                const more = nudge(k, 1);
                return <Stepper key={k} label={label} value={cur[k]} onLess={less && (() => setSlots(less))} onMore={more && (() => setSlots(more))} />;
              })}
            </div>
            <p className="text-xs text-muted-foreground">หน่วยเป็นช่องตาราง (กระดาษกว้าง 12 สูง 16)</p>
            <Button variant="destructive" className="w-full" onClick={() => removeAt(sel)}><TrashIcon className="h-4 w-4" /> ลบช่องนี้</Button>
          </section>
        ) : slots.length > 0 && <p className="border-t border-border pt-4 text-xs text-muted-foreground">คลิกช่องบนกระดาษหรือในรายการ เพื่อแก้ชนิด ตำแหน่ง และขนาด</p>}

        <div className="flex gap-2 border-t border-border pt-4">
          <Button variant="outline" className="flex-1" disabled={duplicating} onClick={onDuplicate}><CopyIcon className="h-4 w-4" /> ทำสำเนา</Button>
          <Button variant="destructive" className="flex-1" onClick={() => setConfirm(true)}><TrashIcon className="h-4 w-4" /> ลบเทมเพลต</Button>
        </div>
      </Card>

      <ConfirmDialog open={dropping !== null} title="ช่องที่ลบมีเนื้อหาอยู่" description={`มีเนื้อหาใน ${dropping} หน้า เนื้อหาจะถูกซ่อนไว้ ไม่ถูกลบ และกลับมาเมื่อเพิ่มช่องนั้นอีก`} confirmLabel="บันทึกต่อ" pending={save.isPending} onCancel={() => setDropping(null)} onConfirm={doSave} />
      <ConfirmDialog open={confirm} title={`ลบเทมเพลต “${template.name}”`} description="เอกสารที่ใช้เทมเพลตนี้จะเสียช่องไปด้วย" pending={del.isPending} onCancel={() => setConfirm(false)} onConfirm={() => del.mutate(template.id, { onSuccess: () => { setConfirm(false); onDeleted(); }, onError: (e) => { toast(err(e), "error"); setConfirm(false); } })} />
    </>
  );
}

/** − value + ; a button is disabled when that step would leave the page or overlap another box (its handler is null). */
function Stepper({ label, value, onLess, onMore }: { label: string; value: number; onLess: (() => void) | null | undefined; onMore: (() => void) | null | undefined }) {
  const btn = "tappable grid h-8 w-8 place-items-center rounded-md text-base font-medium hover:bg-fill-strong disabled:pointer-events-none disabled:opacity-30";
  return (
    <div className="rounded-lg bg-muted p-1.5">
      <div className="px-1 pb-0.5 text-[11px] text-muted-foreground">{label}</div>
      <div className="flex items-center justify-between">
        <button type="button" aria-label={`ลด${label}`} disabled={!onLess} onClick={onLess ?? undefined} className={btn}>−</button>
        <output className="text-[15px] font-semibold tabular-nums">{value}</output>
        <button type="button" aria-label={`เพิ่ม${label}`} disabled={!onMore} onClick={onMore ?? undefined} className={btn}>+</button>
      </div>
    </div>
  );
}

/* ───────────────────────── school-wide style ───────────────────────── */

/** School-wide look every document shares; only super_admin / director reach this (the DB policy says the same). */
function StyleCard({ frame }: { frame: DocFrameInfo }) {
  const toast = useToast();
  const { data: style } = useDocStyle();
  const save = useSaveDocStyle();
  if (!style) return <PageSpinner inline />;
  return <StyleForm key={style.updated_at} style={style} schoolName={frame.schoolName} pending={save.isPending} onSave={(p) => save.mutate(p, { onSuccess: () => toast("บันทึกแล้ว", "success"), onError: (e) => toast(err(e), "error") })} />;
}

function StyleForm({ style, schoolName, pending, onSave }: { style: DocStyle; schoolName: string; pending: boolean; onSave: (p: Pick<DocStyle, "font" | "accent" | "header_note">) => void }) {
  const [font, setFont] = useState(style.font);
  const [accent, setAccent] = useState(style.accent);
  const [note, setNote] = useState(style.header_note);
  const dirty = font !== style.font || accent.toLowerCase() !== style.accent.toLowerCase() || note.trim() !== style.header_note;
  const live: DocFrameInfo = { style: { font, accent, header_note: note }, schoolName };
  return (
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <Card className="space-y-6 p-5">
        <div>
          <h2 className="text-[15px] font-semibold">รูปแบบกลางของโรงเรียน</h2>
          <p className="text-[13px] text-muted-foreground">ทุกกลุ่มสาระและทุกเอกสารใช้ร่วมกัน ครูเปลี่ยนเองไม่ได้ เอกสารเก่าเปลี่ยนตามทันที</p>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-[13px] font-semibold">ฟอนต์</legend>
          <div className="grid gap-2 sm:grid-cols-3">
            {FONTS.map((f) => (
              <button key={f} type="button" aria-pressed={font === f} onClick={() => setFont(f)} className={cn("tappable rounded-xl p-3 text-left transition-colors", font === f ? "bg-accent-soft shadow-[inset_0_0_0_1.5px_hsl(var(--accent))]" : "bg-card shadow-card hover:bg-muted")}>
                <span className="block text-2xl leading-tight" style={{ fontFamily: `"${f}", sans-serif` }}>กขค Abc</span>
                <span className={cn("mt-1 block text-xs", font === f ? "text-accent" : "text-muted-foreground")}>{f}</span>
              </button>
            ))}
          </div>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-[13px] font-semibold">สีหลัก</legend>
          <div className="flex flex-wrap items-center gap-2">
            {ACCENTS.map((c) => (
              <button key={c} type="button" aria-label={c} aria-pressed={accent.toLowerCase() === c} onClick={() => setAccent(c)} className={cn("tappable h-8 w-8 rounded-full ring-offset-2 ring-offset-card", accent.toLowerCase() === c && "ring-2 ring-foreground")} style={{ background: c }} />
            ))}
            <label className="ml-1 flex items-center gap-2 text-xs text-muted-foreground">เลือกเอง<Input type="color" value={accent} onChange={(e) => setAccent(e.target.value)} className="h-8 w-12 p-1" /></label>
          </div>
        </fieldset>
        <Field label="ข้อความใต้ชื่อโรงเรียนในหัวกระดาษ"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="เช่น เอกสารประกอบการสอน ปีการศึกษา 2569" /></Field>
        <div className="flex gap-2">
          <Button disabled={pending || !dirty} onClick={() => onSave({ font, accent, header_note: note.trim() })}>บันทึกรูปแบบ</Button>
          {dirty && <Button variant="ghost" onClick={() => { setFont(style.font); setAccent(style.accent); setNote(style.header_note); }}>ยกเลิก</Button>}
        </div>
      </Card>
      <div className="lg:sticky lg:top-4">
        <p className="mb-2 text-xs font-medium text-muted-foreground">ตัวอย่างสด</p>
        <div className="max-w-xs shadow-float ring-1 ring-black/10">
          <DocPageFrame frame={live} pageNo={1} total={3}>
            <div className="space-y-[2cqw] pt-[2cqw]" style={{ fontSize: "1.9cqw" }}>
              <p className="font-bold" style={{ fontSize: "3.4cqw", color: accent }}>บทที่ 1 ชื่อบทเรียน</p>
              <p>ตัวอย่างข้อความเนื้อหาในเอกสารการสอน ใช้ฟอนต์และสีหลักตามที่เลือก เพื่อให้ทุกเอกสารของโรงเรียนหน้าตาเหมือนกัน</p>
              <div className="h-[18cqw] rounded-[0.8cqw] border-[0.25cqw] border-dashed" style={{ borderColor: accent }} />
            </div>
          </DocPageFrame>
        </div>
      </div>
    </div>
  );
}
