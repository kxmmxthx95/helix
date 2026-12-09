import type { Value } from "platejs";
import { lazy, Suspense, useState } from "react";
import { useAuth } from "@/auth/AuthProvider";
import { useToast } from "@/components/Toast";
import { Button, Card, EmptyState, Field, Input, PageSpinner } from "@/components/ui";
import { useDocStyle, useSaveDocStyle } from "@/hooks/useDocStyle";
import { schoolLogoUrl, useSchoolSettings } from "@/hooks/useSettings";
import type { DocStyle as Style } from "@/lib/database.types";
import { cn } from "@/lib/utils";

const DocView = lazy(() => import("@/components/editor/DocEditor").then((m) => ({ default: m.DocView })));

const err = (e: unknown) => (e instanceof Error ? e.message : "บันทึกไม่สำเร็จ");
const FONTS: Style["font"][] = ["Sarabun", "Noto Sans Thai", "Noto Serif Thai"];
const ACCENTS = ["#1d4ed8", "#0f766e", "#b45309", "#be123c", "#6d28d9", "#334155"];
const SAMPLE: Value = [
  { type: "h1", children: [{ text: "บทที่ 1 ชื่อบทเรียน" }] },
  { type: "p", children: [{ text: "ตัวอย่างข้อความเนื้อหาในเอกสารการสอน ใช้ฟอนต์และสีหลักตามที่เลือก เพื่อให้ทุกเอกสารของโรงเรียนหน้าตาเหมือนกัน" }] },
  { type: "h2", children: [{ text: "1.1 หัวข้อย่อย" }] },
];

/** School-wide look every teaching document shares (font, accent, footer text). Only super_admin / director may save (the DB policy says the same). */
export function DocStyle() {
  const { profile } = useAuth();
  const toast = useToast();
  const { data: style } = useDocStyle();
  const { data: school } = useSchoolSettings();
  const save = useSaveDocStyle();
  if (!profile) return null;
  if (!profile.roles.some((r) => r === "super_admin" || r === "director")) return <EmptyState title="หน้านี้สำหรับผู้บริหารเท่านั้น" />;
  if (!style) return <PageSpinner />;
  const schoolName = school?.name_en || school?.name_th || "ชื่อโรงเรียน";
  const logo = school ? schoolLogoUrl(school) : null;
  return <StyleForm key={style.updated_at} style={style} schoolName={schoolName} logo={logo} pending={save.isPending} onSave={(p) => save.mutate(p, { onSuccess: () => toast("บันทึกแล้ว", "success"), onError: (e) => toast(err(e), "error") })} />;
}

function StyleForm({ style, schoolName, logo, pending, onSave }: { style: Style; schoolName: string; logo: string | null; pending: boolean; onSave: (p: Pick<Style, "font" | "accent" | "header_note">) => void }) {
  const [font, setFont] = useState(style.font);
  const [accent, setAccent] = useState(style.accent);
  const [note, setNote] = useState(style.header_note);
  const dirty = font !== style.font || accent.toLowerCase() !== style.accent.toLowerCase() || note.trim() !== style.header_note;
  return (
    <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_auto]">
      <Card className="space-y-6 p-5">
        <div>
          <h2 className="text-[15px] font-semibold">รูปแบบเอกสารการสอน</h2>
          <p className="text-[13px] text-muted-foreground">ทุกเอกสารของโรงเรียนใช้ร่วมกัน ครูเปลี่ยนเองไม่ได้ เอกสารเก่าเปลี่ยนตามทันที</p>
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
        <Field label="ข้อความท้ายกระดาษ (มุมซ้ายล่างทุกหน้าเมื่อพิมพ์)"><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="เช่น เอกสารประกอบการสอน ปีการศึกษา 2569" /></Field>
        <div className="flex gap-2">
          <Button disabled={pending || !dirty} onClick={() => onSave({ font, accent, header_note: note.trim() })}>บันทึกรูปแบบ</Button>
          {dirty && <Button variant="ghost" onClick={() => { setFont(style.font); setAccent(style.accent); setNote(style.header_note); }}>ยกเลิก</Button>}
        </div>
      </Card>
      <div className="overflow-hidden xl:sticky xl:top-4">
        <p className="mb-2 text-xs font-medium text-muted-foreground">ตัวอย่างสด</p>
        <div className="h-[24rem] w-[calc(210mm*0.5)] overflow-hidden">
          <div className="origin-top-left scale-50">
            <Suspense fallback={<PageSpinner inline />}>
              <DocView value={SAMPLE} frame={{ font, accent, school: schoolName, logo, title: "วิชา › บทที่ 1", note }} />
            </Suspense>
          </div>
        </div>
      </div>
    </div>
  );
}
