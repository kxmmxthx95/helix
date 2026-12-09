import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { TElement, Value } from "platejs";
import type { PlateEditor } from "platejs/react";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { useAuth } from "@/auth/AuthProvider";
import type { DocFrame } from "@/components/editor/DocEditor";
import { docHeading } from "@/lib/docHeading";
import { ChevronBack, PrintIcon } from "@/components/icons";
import { useToast } from "@/components/Toast";
import { Button, EmptyState, PageSpinner, Switch } from "@/components/ui";
import { useDocStyle } from "@/hooks/useDocStyle";
import { schoolLogoUrl, useSchoolSettings } from "@/hooks/useSettings";
import { uploadDocImage, useSaveTeachingDoc, useSetDocVisible, useTeachingDoc, type TeachingDoc as Doc } from "@/hooks/useTeachingDoc";
import { ICON } from "@/lib/iconButton";
import { cn } from "@/lib/utils";
import { canManageAcademic } from "@/lib/roles";
import { supabase } from "@/lib/supabase";

// The editor (Plate + tables + docx paste) is large: loaded only on this page.
const DocEditor = lazy(() => import("@/components/editor/DocEditor").then((m) => ({ default: m.DocEditor })));
const DocView = lazy(() => import("@/components/editor/DocEditor").then((m) => ({ default: m.DocView })));

const err = (e: unknown) => (e instanceof Error ? e.message : "บันทึกไม่สำเร็จ");
const AUTOSAVE_MS = 2000;

function useNames(lessonId: string, topicId: string | null) {
  return useQuery({
    queryKey: ["teaching_doc", "names", lessonId],
    queryFn: async () => {
      const { data, error } = await supabase.from("plan_lessons").select("name, plan_subjects(name), plan_topics(id, name)").eq("id", lessonId).maybeSingle();
      if (error) throw error;
      const l = data as unknown as { name: string; plan_subjects: { name: string } | null; plan_topics: { id: string; name: string }[] } | null;
      return l ? { subject: l.plan_subjects?.name ?? null, lesson: l.name, topic: l.plan_topics.find((t) => t.id === topicId)?.name ?? null } : null;
    },
  });
}

export function TeachingDoc() {
  const { lessonId = "" } = useParams();
  const topicId = useSearchParams()[0].get("topic");
  const { profile } = useAuth();
  const { data: names, isLoading: n } = useNames(lessonId, topicId);
  const { data: doc, isLoading: d } = useTeachingDoc(lessonId, topicId);
  const { data: style } = useDocStyle();
  const { data: school } = useSchoolSettings();
  const [reload, setReload] = useState(0);
  if (!profile) return null;
  if (n || d) return <PageSpinner />;
  if (!names) return <EmptyState title="ไม่พบบทเรียนนี้" />;
  const canEdit = profile.roles.some((r) => r === "teacher") || canManageAcademic(profile.roles);
  if (!doc && !canEdit) return <EmptyState title="ครูยังไม่เปิดเอกสารนี้" />;
  const s = style ?? { font: "Sarabun", accent: "#1d4ed8", header_note: "" };
  const frame: DocFrame = { font: s.font, accent: s.accent, note: s.header_note, school: school?.name_en || school?.name_th || "", logo: school ? schoolLogoUrl(school) : null, title: [names.subject, names.lesson, names.topic].filter(Boolean).join(" › ") };
  return <Editor key={`${lessonId}:${topicId}:${reload}`} lessonId={lessonId} topicId={topicId} doc={doc ?? null} frame={frame} canEdit={canEdit} onReload={() => setReload((r) => r + 1)} />;
}

type Status = "saved" | "dirty" | "saving" | "error" | "conflict";
const STATUS: Record<Status, string> = { saved: "บันทึกแล้ว", dirty: "ยังไม่บันทึก", saving: "กำลังบันทึก…", error: "บันทึกไม่สำเร็จ", conflict: "มีคนแก้เอกสารนี้" };

const isEmpty = (v: Value) => v.length === 0 || (v.length === 1 && (v[0] as { type?: string }).type === "p" && JSON.stringify(v[0]!.children) === '[{"text":""}]');

/** Pictures pasted from Word arrive as data: URLs inside the document; they go to the bucket before a save (the server refuses them). */
async function uploadPastedImages(editor: PlateEditor, lessonId: string) {
  const found = editor.api.nodes<TElement & { url?: string }>({ at: [], match: (n) => (n as { type?: string }).type === "img" && ((n as { url?: string }).url ?? "").startsWith("data:") });
  for (const [node, path] of Array.from(found)) {
    const url = await uploadDocImage(await (await fetch(node.url!)).blob(), lessonId);
    editor.tf.setNodes({ url } as never, { at: path });
  }
}

function Editor({ lessonId, topicId, doc, frame, canEdit, onReload }: { lessonId: string; topicId: string | null; doc: Doc | null; frame: DocFrame; canEdit: boolean; onReload: () => void }) {
  const toast = useToast();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const save = useSaveTeachingDoc(lessonId, topicId);
  const setVisible = useSetDocVisible(lessonId, topicId);
  const editor = useRef<PlateEditor | null>(null);
  const version = useRef(doc?.version ?? 0);
  const [status, setStatus] = useState<Status>("saved");
  const dirty = useRef(false);
  const busy = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [printing, setPrinting] = useState(false);
  const [studentVisible, setStudentVisible] = useState(doc?.studentVisible ?? true);
  const [hasDoc, setHasDoc] = useState(!!doc);

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    timer.current = undefined;
    const ed = editor.current;
    if (!ed || !dirty.current || busy.current || status === "conflict") return;
    busy.current = true;
    dirty.current = false;
    setStatus("saving");
    try {
      await uploadPastedImages(ed, lessonId);
      const body = ed.children as Value;
      if (version.current === 0 && isEmpty(body)) { setStatus("saved"); return; } // nothing typed yet: do not create a document
      const r = await save.mutateAsync({ version: version.current, body: isEmpty(body) ? [] : body });
      version.current = r.version;
      setHasDoc(true);
      setStatus(dirty.current ? "dirty" : "saved");
      if (dirty.current && !timer.current) timer.current = setTimeout(() => void flushRef.current(), AUTOSAVE_MS); // typed while saving
    } catch (e) {
      const conflict = err(e).includes("แก้ไขโดยคนอื่น");
      dirty.current = true;
      setStatus(conflict ? "conflict" : "error");
      if (!conflict) toast(err(e), "error");
    } finally {
      busy.current = false;
    }
  }, [lessonId, save, status, toast]);

  const flushRef = useRef(flush);
  flushRef.current = flush;
  const onChange = useCallback(() => {
    dirty.current = true;
    setStatus((s) => (s === "conflict" ? s : "dirty"));
    clearTimeout(timer.current);
    timer.current = setTimeout(() => { timer.current = undefined; void flushRef.current(); }, AUTOSAVE_MS);
  }, []);

  // Leaving the page: save what is pending; closing the tab with unsaved work: the browser asks first.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (dirty.current || busy.current) e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => { window.removeEventListener("beforeunload", warn); void flushRef.current(); };
  }, []);

  const copyMine = async () => {
    const el = document.querySelector<HTMLElement>(".doc-content [data-slate-editor]");
    if (!el) return;
    try {
      await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob([el.innerHTML], { type: "text/html" }), "text/plain": new Blob([el.innerText], { type: "text/plain" }) })]);
      toast("คัดลอกงานของคุณแล้ว วางในเอกสารหลังโหลดใหม่ได้", "success");
    } catch (e) { toast(err(e), "error"); }
  };
  const reload = async () => {
    dirty.current = false;
    await qc.refetchQueries({ queryKey: ["teaching_doc", lessonId, topicId] });
    onReload();
  };

  const bad = status === "error" || status === "conflict";
  const parts = frame.title.split(" › ");
  const topic = parts.pop();
  const header = (
    <div className="flex items-center gap-3 py-2">
      <Button variant="ghost" size="icon" className="h-9 w-9 shrink-0" onClick={() => { void flush(); navigate(-1); }} aria-label="กลับ"><ChevronBack className={ICON} /></Button>
      <div className="min-w-0 flex-1">
        {parts.length > 0 && <p className="truncate text-[12px] leading-tight text-muted-foreground">{parts.join(" › ")}</p>}
        <h1 className="truncate text-[17px] font-semibold leading-snug">{topic}</h1>
      </div>
      <div className="flex shrink-0 items-center gap-3">
        {canEdit && (
          <span role="status" className={cn("flex items-center gap-1.5 text-[12px]", bad ? "font-medium text-destructive" : "text-muted-foreground")}>
            <span aria-hidden className={cn("h-1.5 w-1.5 rounded-full", bad ? "bg-destructive" : status === "saved" ? "bg-emerald-500" : "animate-pulse bg-amber-500")} />
            {STATUS[status]}
          </span>
        )}
        {canEdit && hasDoc && doc && (
          <label className="flex items-center gap-2 text-[13px]">นักเรียนเห็น <Switch size="sm" label="ให้นักเรียนเห็นเอกสารนี้" checked={studentVisible} disabled={setVisible.isPending} onChange={(v) => setVisible.mutate({ docId: doc.id, visible: v }, { onSuccess: () => setStudentVisible(v), onError: (e) => toast(err(e), "error") })} /></label>
        )}
        <Button variant="outline" size="sm" className="h-8" onClick={() => { void flush(); setPrinting(true); }}><PrintIcon className="h-4 w-4" /> พิมพ์</Button>
      </div>
    </div>
  );

  return (
    <div className="space-y-2">
      {!canEdit && header}
      {status === "conflict" && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-[13px]">
          <span className="flex-1">มีคนแก้เอกสารนี้หลังจากที่คุณเปิด การบันทึกอัตโนมัติหยุดไว้ คัดลอกงานของคุณเก็บไว้ก่อน แล้วโหลดฉบับล่าสุด</span>
          <Button size="sm" variant="outline" onClick={() => void copyMine()}>คัดลอกงานของฉัน</Button>
          <Button size="sm" onClick={() => void reload()}>โหลดฉบับล่าสุด</Button>
        </div>
      )}
      <Suspense fallback={<PageSpinner />}>
        {canEdit ? (
          <DocEditor
            initial={doc?.body ?? [{ type: "p", children: [{ text: "" }] }]}
            frame={frame}
            editorRef={editor}
            uploadImage={async (dataUrl) => {
              try { return await uploadDocImage(await (await fetch(dataUrl)).blob(), lessonId); }
              catch (e) { toast(err(e), "error"); throw e; }
            }}
            onChange={onChange}
            onSaveNow={() => void flush()}
            header={header}
          />
        ) : (
          doc && <div className="overflow-x-auto pb-6"><DocView value={doc.body} frame={frame} /></div>
        )}
      </Suspense>
      {printing && createPortal(<PrintDoc value={(editor.current?.children as Value | undefined) ?? doc?.body ?? []} frame={frame} onClose={() => setPrinting(false)} />, document.body)}
    </div>
  );
}

/** A CSS string literal: quotes and backslashes escaped, no line breaks, no "<" (this text sits inside a <style> element). */
const cssText = (s: string) => `"${s.replace(/[\\"]/g, "\\$&").replace(/[\r\n]+/g, " ").replace(/</g, "\\3c ")}"`;

/** Print: the browser paginates; @page margin boxes repeat the school header and "หน้า X / Y" on every sheet. */
function PrintDoc({ value, frame, onClose }: { value: Value; frame: DocFrame; onClose: () => void }) {
  const font = `9pt "${frame.font.replace(/[^\w ]/g, "")}", sans-serif`;
  const edge = `border-bottom: 3px double #000; vertical-align: bottom; padding-bottom: 1mm; margin-bottom: 4mm;`;
  return (
    <div className="print-sheet teaching-doc">
      <style>{`@page teachdoc {
        @top-left { content: ${cssText(frame.school)}; font: bold ${font}; color: #000; text-transform: uppercase; letter-spacing: 0.12em; ${edge} }
        @top-center { content: ""; ${edge} }
        @top-right { content: ${cssText(docHeading(frame.title))}; font: ${font}; font-size: 8pt; color: #525252; text-align: right; ${edge} }
        @bottom-left { content: ${cssText(frame.note)}; font: ${font}; color: #555; }
        @bottom-right { content: "หน้า " counter(page) " / " counter(pages); font: ${font}; color: #555; }
      }`}</style>
      <div className="print-toolbar">
        <Button size="sm" variant="outline" onClick={onClose}>ปิด</Button>
        <Button size="sm" onClick={() => window.print()}><PrintIcon className="mr-1 h-4 w-4" />พิมพ์</Button>
      </div>
      <Suspense fallback={<PageSpinner />}>
        <DocView value={value} frame={frame} />
      </Suspense>
    </div>
  );
}
