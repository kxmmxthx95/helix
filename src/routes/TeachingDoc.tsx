import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Value } from "platejs";
import { lazy, Suspense, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useAuth } from "@/auth/AuthProvider";
import { DocPageFrame, parseBody, SlotContent, slotStyle, type DocFrameInfo } from "@/components/DocPage";
import { TemplateThumb } from "@/components/DocSlotGrid";
import { PrintIcon, TrashIcon } from "@/components/icons";
import { ImportDocSheet } from "@/components/ImportDocSheet";
import { Sheet } from "@/components/Sheet";
import { useToast } from "@/components/Toast";
import { Button, EmptyState, PageSpinner, Select, Switch } from "@/components/ui";
import { useCreateTemplate, useDocStyle, useDocTemplates } from "@/hooks/useDocTemplates";
import { useSchoolSettings } from "@/hooks/useSettings";
import { uploadDocImage, useSaveTeachingDoc, useSetDocVisible, useTeachingDoc, type DocPageDraft, type TemplateWithSlots, type TeachingDoc } from "@/hooks/useTeachingDoc";
import type { DocSlotKind } from "@/lib/database.types";
import { GALLERY_TEMPLATES, MATH_TEMPLATES, starterBlocks } from "@/lib/docTemplates";
import { canManageAcademic } from "@/lib/roles";
import { supabase } from "@/lib/supabase";
import { cn } from "@/lib/utils";

// The rich-text engine is ~800 KB: load it only when a teacher opens a text slot.
const QuestionEditor = lazy(() => import("@/components/editor/QuestionEditor").then((m) => ({ default: m.QuestionEditor })));
const err = (e: unknown) => (e instanceof Error ? e.message : "บันทึกไม่สำเร็จ");
const EMPTY: Value = [{ type: "p", children: [{ text: "" }] }];

function useNames(lessonId: string, topicId: string | null) {
  return useQuery({
    queryKey: ["teaching_doc", "names", lessonId],
    queryFn: async () => {
      const { data, error } = await supabase.from("plan_lessons").select("name, plan_topics(id, name)").eq("id", lessonId).maybeSingle();
      if (error) throw error;
      const l = data as unknown as { name: string; plan_topics: { id: string; name: string }[] } | null;
      return l ? { lesson: l.name, topic: l.plan_topics.find((t) => t.id === topicId)?.name ?? null } : null;
    },
  });
}

export function TeachingDoc() {
  const { lessonId = "" } = useParams();
  const topicId = useSearchParams()[0].get("topic");
  const { profile } = useAuth();
  const { data: names, isLoading: n } = useNames(lessonId, topicId);
  const { data: doc, isLoading: d } = useTeachingDoc(lessonId, topicId);
  const { data: templates = [], isLoading: t } = useDocTemplates();
  const { data: style } = useDocStyle();
  const { data: school } = useSchoolSettings();
  if (!profile) return null;
  if (n || d || t) return <PageSpinner />;
  if (!names) return <EmptyState title="ไม่พบบทเรียนนี้" />;
  if (!doc && profile.roles.includes("student")) return <EmptyState title="ครูยังไม่เปิดเอกสารนี้" />;
  const frame: DocFrameInfo = { style: style ?? { font: "Sarabun", accent: "#1d4ed8", header_note: "" }, schoolName: school?.name_en || school?.name_th || "" };
  const canEdit = profile.roles.some((r) => r === "teacher") || canManageAcademic(profile.roles);
  return <Editor key={doc?.version ?? 0} lessonId={lessonId} topicId={topicId} title={[names.lesson, names.topic].filter(Boolean).join(" › ")} doc={doc ?? null} templates={templates} frame={frame} canEdit={canEdit} />;
}

function Editor({ lessonId, topicId, title, doc, templates, frame, canEdit }: { lessonId: string; topicId: string | null; title: string; doc: TeachingDoc | null; templates: TemplateWithSlots[]; frame: DocFrameInfo; canEdit: boolean }) {
  const toast = useToast();
  const navigate = useNavigate();
  const save = useSaveTeachingDoc(lessonId, topicId);
  const setVisible = useSetDocVisible(lessonId, topicId);
  const [pages, setPages] = useState<DocPageDraft[]>(() => doc?.pages ?? []);
  const [dirty, setDirty] = useState(false);
  const [sel, setSel] = useState(0);
  const [editing, setEditing] = useState<{ slotId: string; kind: DocSlotKind } | null>(null);
  const [over, setOver] = useState<Record<string, boolean>>({});
  const [printing, setPrinting] = useState(false);
  const [picking, setPicking] = useState(false);
  const [importing, setImporting] = useState(false);
  const qc = useQueryClient();
  const createTemplate = useCreateTemplate();
  const canCreate = canManageAcademic(useAuth().profile?.roles ?? []);
  const taken = new Set(templates.map((t) => t.name));
  const layouts = canCreate ? [...MATH_TEMPLATES, ...GALLERY_TEMPLATES].filter((l) => !taken.has(l.name)) : [];
  // A gallery layout becomes a school template first (same as the template page), then the page is added from the refetched copy so starter text lands.
  const pickLayout = async (l: (typeof layouts)[number]) => {
    try {
      const id = await createTemplate.mutateAsync({ name: l.name, sortOrder: templates.reduce((m, t) => Math.max(m, t.sort_order), -1) + 1, slots: l.slots });
      await qc.refetchQueries({ queryKey: ["doc_templates"] });
      const t = qc.getQueryData<TemplateWithSlots[]>(["doc_templates"])?.find((x) => x.id === id);
      change([...pages, { key: crypto.randomUUID(), template_id: id, blocks: starterBlocks(t?.slots ?? []) }]);
      setSel(pages.length);
      setPicking(false);
    } catch (e) { toast(err(e), "error"); }
  };
  const change = (next: DocPageDraft[]) => { setPages(next); setDirty(true); };
  const tpl = (id: string) => templates.find((x) => x.id === id);
  const page = pages[sel];
  const overCount = Object.values(over).filter(Boolean).length;

  const addPage = (templateId: string) => { change([...pages, { key: crypto.randomUUID(), template_id: templateId, blocks: starterBlocks(tpl(templateId)?.slots ?? []) }]); setSel(pages.length); };
  const move = (i: number, d: number) => { const j = i + d; if (j < 0 || j >= pages.length) return; const next = [...pages]; [next[i], next[j]] = [next[j]!, next[i]!]; change(next); setSel(j); };
  const patch = (i: number, p: Partial<DocPageDraft>) => change(pages.map((x, k) => (k === i ? { ...x, ...p } : x)));
  const setBlock = (slotId: string, body: string) => page && patch(sel, { blocks: { ...page.blocks, [slotId]: body } });

  const render = (p: DocPageDraft, i: number, interactive: boolean) => (
    <DocPageFrame frame={frame} pageNo={i + 1} total={pages.length}>
      <div className="relative h-full w-full">
        {tpl(p.template_id)?.slots.map((s) => (
          <div key={s.id} style={slotStyle(s)}>
            <SlotContent
              kind={s.kind}
              body={p.blocks[s.id]}
              overflow={interactive && over[`${p.key}:${s.id}`]}
              onOverflow={interactive ? (o) => setOver((m) => (m[`${p.key}:${s.id}`] === o ? m : { ...m, [`${p.key}:${s.id}`]: o })) : undefined}
              onClick={interactive && canEdit ? () => setEditing({ slotId: s.id, kind: s.kind }) : undefined}
            />
          </div>
        ))}
      </div>
    </DocPageFrame>
  );

  return (
    <div className="space-y-3">
      <div className="toolbar items-center gap-2">
        <button type="button" onClick={() => navigate(-1)} className="text-[13px] text-muted-foreground hover:text-foreground">← กลับ</button>
        <h1 className="min-w-0 flex-1 truncate text-base font-bold">เอกสารการสอน · {title}</h1>
        {overCount > 0 && <span className="rounded bg-red-100 px-2 py-1 text-xs font-medium text-red-700">เนื้อหาล้นช่อง {overCount} ช่อง</span>}
        {canEdit && doc && (
          <label className="flex items-center gap-2 text-[13px]">นักเรียนเห็น <Switch size="sm" label="ให้นักเรียนเห็นเอกสารนี้" checked={doc.studentVisible} disabled={setVisible.isPending} onChange={(v) => setVisible.mutate({ docId: doc.id, visible: v }, { onError: (e) => toast(err(e), "error") })} /></label>
        )}
        <Button variant="outline" disabled={!pages.length} onClick={() => setPrinting(true)}><PrintIcon className="h-4 w-4" /> พิมพ์</Button>
        {canEdit && <Button disabled={!dirty || save.isPending} onClick={() => save.mutate({ version: doc?.version ?? 0, pages }, { onSuccess: () => { setDirty(false); toast("บันทึกแล้ว", "success"); }, onError: (e) => toast(err(e), "error") })}>บันทึก</Button>}
      </div>

      {templates.length === 0 && <EmptyState title="ยังไม่มีเทมเพลต" description="ให้หัวหน้าสร้างที่เมนู “เทมเพลตเอกสาร” ก่อน" />}
      {templates.length > 0 && (
        <div className="grid gap-4 md:grid-cols-[15rem_1fr]">
          <div className="space-y-2">
            {pages.map((p, i) => (
              <div key={p.key} onClick={() => setSel(i)} className={cn("space-y-1 rounded-md border border-input p-2 text-[13px]", i === sel && "border-accent bg-accent-soft")}>
                <div className="flex items-center gap-1">
                  <b className="flex-1">หน้า {i + 1}</b>
                  {canEdit && <>
                    <button aria-label="เลื่อนขึ้น" disabled={i === 0} onClick={(e) => { e.stopPropagation(); move(i, -1); }} className="px-1 disabled:opacity-30">▲</button>
                    <button aria-label="เลื่อนลง" disabled={i === pages.length - 1} onClick={(e) => { e.stopPropagation(); move(i, 1); }} className="px-1 disabled:opacity-30">▼</button>
                    <button aria-label="ลบหน้า" onClick={(e) => { e.stopPropagation(); change(pages.filter((_, k) => k !== i)); setSel(Math.max(0, Math.min(sel, pages.length - 2))); }} className="px-1 text-destructive"><TrashIcon className="h-3.5 w-3.5" /></button>
                  </>}
                </div>
                {canEdit && <Select value={p.template_id} onChange={(e) => patch(i, { template_id: e.target.value })} aria-label="เทมเพลตของหน้า">{templates.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select>}
              </div>
            ))}
            {canEdit && (
              <>
                <Button variant="outline" className="w-full" onClick={() => setPicking(true)}>+ เพิ่มหน้า (เลือกเทมเพลต)</Button>
                <Button variant="outline" className="w-full" onClick={() => setImporting(true)}>นำเข้าจากไฟล์ CSV</Button>
              </>
            )}
          </div>
          <div className="max-w-xl">
            {page ? <div className="shadow-sm ring-1 ring-input">{render(page, sel, true)}</div> : <EmptyState title="ยังไม่มีหน้า" description={canEdit ? "เลือกเทมเพลตเพื่อเพิ่มหน้าแรก" : undefined} />}
          </div>
        </div>
      )}

      {canEdit && <ImportDocSheet open={importing} onOpenChange={setImporting} templates={templates} room={60 - pages.length} onImport={(added) => { change([...pages, ...added.map((p) => ({ ...p, key: crypto.randomUUID() }))]); setSel(pages.length); }} />}
      <Sheet open={picking} onOpenChange={setPicking} title="เลือกเทมเพลต" wide closable>
        <div className="space-y-4">
          {([["เทมเพลตของโรงเรียน", templates.map((x) => ({ key: x.id, name: x.name, slots: x.slots, pick: () => { addPage(x.id); setPicking(false); } }))],
            ["คลังเทมเพลต (เพิ่มเป็นเทมเพลตของโรงเรียนเมื่อเลือก)", layouts.map((l) => ({ key: l.name, name: l.name, slots: l.slots, pick: () => void pickLayout(l) }))]] as const).filter(([, items]) => items.length).map(([label, items]) => (
            <section key={label} aria-label={label} className="space-y-2">
              <h3 className="text-[13px] font-semibold">{label}</h3>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {items.map((x) => (
                  <button key={x.key} type="button" disabled={createTemplate.isPending} onClick={x.pick} className="tappable flex flex-col items-center gap-2 rounded-xl border border-border p-3 text-center text-[13px] font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60">
                    <TemplateThumb slots={x.slots} className="w-full max-w-28 ring-1 ring-slate-400" sketch />
                    <span>{x.name}</span>
                  </button>
                ))}
              </div>
            </section>
          ))}
        </div>
      </Sheet>

      {page && editing && (
        <SlotSheet key={`${page.key}:${editing.slotId}`} kind={editing.kind} body={page.blocks[editing.slotId] ?? ""} lessonId={lessonId} onChange={(b) => setBlock(editing.slotId, b)} onClose={() => setEditing(null)} />
      )}
      {printing && createPortal(
        <div className="print-sheet answer-sheets">
          <div className="print-toolbar">
            <Button size="sm" variant="outline" onClick={() => setPrinting(false)}>ปิด</Button>
            <Button size="sm" onClick={() => window.print()}><PrintIcon className="mr-1 h-4 w-4" />พิมพ์</Button>
          </div>
          {pages.map((p, i) => <div className="paper" key={p.key}>{render(p, i, false)}</div>)}
        </div>,
        document.body,
      )}
    </div>
  );
}

function SlotSheet({ kind, body, lessonId, onChange, onClose }: { kind: DocSlotKind; body: string; lessonId: string; onChange: (body: string) => void; onClose: () => void }) {
  const toast = useToast();
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const noUpload = () => Promise.reject(new Error("ใส่รูปด้วยช่องรูป ไม่ใส่ในข้อความ"));
  return (
    <Sheet open onOpenChange={(o) => !o && onClose()} title={kind === "image" ? "รูปภาพ" : "เนื้อหา"} wide footer={<Button className="w-full" onClick={onClose}>เสร็จ</Button>}>
      {kind === "content" ? (
        <Suspense fallback={<PageSpinner inline />}>
          <QuestionEditor value={parseBody(body) ?? EMPTY} onChange={(v) => onChange(JSON.stringify(v))} ensureQuestionId={noUpload} noImages headings placeholder="พิมพ์เนื้อหา…" />
        </Suspense>
      ) : (
        <div className="space-y-3">
          {body && <img src={body} alt="" className="max-h-80 rounded-md border border-input" />}
          <input ref={file} type="file" accept="image/*" className="hidden" onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            setBusy(true);
            uploadDocImage(f, lessonId).then(onChange).catch((x) => toast(err(x), "error")).finally(() => setBusy(false));
          }} />
          <div className="flex gap-2">
            <Button variant="outline" disabled={busy} onClick={() => file.current?.click()}>{busy ? "กำลังอัปโหลด…" : body ? "เปลี่ยนรูป" : "เลือกรูป"}</Button>
            {body && <Button variant="destructive" onClick={() => onChange("")}>เอารูปออก</Button>}
          </div>
        </div>
      )}
    </Sheet>
  );
}
