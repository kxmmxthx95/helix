import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Field, Input, Select, Spinner } from "@/components/ui";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Sheet } from "@/components/Sheet";
import { useToast } from "@/components/Toast";
import { LoadError } from "@/components/LoadError";
import { useLeavePolicy } from "@/hooks/useLeave";
import { supabase } from "@/lib/supabase";
import { cycleNames } from "@/lib/leaveQuota";
import { bangkok, rulesAt, type Audience, type Category, type Defaults, type Policy, type Timing } from "../../shared/leave";

const groups = { staff: "บุคลากร", student: "นักเรียน" };
const modes = { all: "ทุกวัน", weekdays: "จันทร์–ศุกร์", school: "ตามปฏิทินแผนก" };
const labels = { cutoff: "ปิดรับการลาวันนี้", back: "ย้อนหลังสูงสุด (วัน)", min: "ล่วงหน้าขั้นต่ำ (วัน)", ahead: "ล่วงหน้าสูงสุด (วัน)" };
const keys = Object.keys(labels) as (keyof Timing)[];
const empty: Category = { id: "", name: "", code: "", enabled: true, count: "all", max_days_per_year: null, requires_attachment_after_days: null, overrides: {} };
type Rule = Defaults | Category;
type Impact = { revision: number; affected: number; changed: number; over: number; pending: number; incomplete: number };

function describe(rule: Rule, detailsOnly = false) {
  if ("id" in rule && rule.deleted) return `ลบ ${rule.name} (${rule.code})`;
  const fields = "id" in rule ? rule.overrides : rule;
  const parts = "id" in rule ? [
    rule.name + " (" + rule.code + ")", rule.enabled ? "เปิด" : "ปิด", modes[rule.count],
    rule.max_days_per_year === null ? "ไม่จำกัด" : `${rule.max_days_per_year} วัน/รอบ`,
    rule.requires_attachment_after_days === null ? "ไม่บังคับเอกสาร" : `แนบเอกสารเมื่อเกิน ${rule.requires_attachment_after_days} วัน`,
  ] : [cycleNames[rule.cycle]];
  for (const key of keys) if (key in fields) parts.push(`${labels[key]} ${fields[key] ?? "ไม่จำกัด"}`);
  return parts.slice(detailsOnly ? 2 : 0).join(" · ");
}

function Editor({ policy, effective, original, close }: { policy: Policy; effective: string; original: Rule; close: () => void }) {
  const [rule, set] = useState(original);
  const deleting = "id" in original && original.deleted;
  const [latest] = useState(() => Math.max(0, ...policy.versions.map(v => v.revision)));
  const [impact, setImpact] = useState<Impact>();
  const qc = useQueryClient();
  const toast = useToast();
  const main = rulesAt(policy, effective).defaults;
  const preview = "cycle" in rule && rule.cycle !== main.cycle && !impact;
  const timing = "id" in rule ? rule.overrides : rule;
  const save = useMutation({
    mutationFn: async () => {
      const { data, error } = await supabase.rpc("leave_policy", {
        audience: policy.audience, effective, value: deleting ? original.id : rule, latest,
        action: deleting ? "delete" : preview ? "preview" : "save", preview: impact?.revision,
      });
      if (error) throw new Error(error.message);
      return preview ? data as Impact : null;
    },
    onSuccess: result => {
      if (result) return setImpact(result);
      void qc.invalidateQueries({ queryKey: ["leave_types", policy.audience] });
      toast(deleting ? "ลบประเภทการลาแล้ว" : "บันทึกกฎการลาแล้ว");
      close();
    },
    onError: error => {
      if (deleting) {
        toast(error.message, "error");
        close();
      }
      setImpact(undefined);
      void qc.invalidateQueries({ queryKey: ["leave_types", policy.audience] });
    },
  });
  if (deleting) return (
    <ConfirmDialog open title={`ลบประเภท “${original.name}” ของ${groups[policy.audience]}?`}
      description={`มีผลตั้งแต่ ${effective} รวมถึงกฎที่ตั้งไว้หลังจากนั้น ใบลาที่ส่งแล้วและประวัติจะยังอยู่`}
      pending={save.isPending} onConfirm={() => save.mutate()} onCancel={() => !save.isPending && close()} />
  );

  function changeTiming(key: keyof Timing, value: string | number | null | undefined) {
    const next = { ...timing, [key]: value };
    if (value === undefined) delete next[key];
    set("id" in rule ? { ...rule, overrides: next } : { ...rule, ...next });
  }
  return (
    <Sheet open onOpenChange={o => !o && !save.isPending && close()}
      title={"id" in rule ? rule.id ? "แก้ไขประเภทการลา" : "เพิ่มประเภทการลา" : "กฎการยื่นลา"}
      description={`${groups[policy.audience]} · มีผลตั้งแต่ ${effective}`}>
      <form className="space-y-4" onSubmit={e => { e.preventDefault(); save.mutate(); }}>
        <fieldset disabled={save.isPending} className="space-y-4">
          {"id" in rule ? (
            <>
              <Field label="รหัส"><Input required maxLength={60} value={rule.code} onChange={e => set({ ...rule, code: e.target.value })} /></Field>
              <Field label="ชื่อ"><Input required maxLength={150} value={rule.name} onChange={e => set({ ...rule, name: e.target.value })} /></Field>
              <label className="flex gap-2 text-sm"><input type="checkbox" checked={rule.enabled} onChange={e => set({ ...rule, enabled: e.target.checked })} />เปิดให้ยื่นลา</label>
              <Field label="โควตาต่อรอบ (วัน)">
                <Input type="number" min={0} placeholder="ไม่จำกัด" value={rule.max_days_per_year ?? ""}
                  onChange={e => set({ ...rule, max_days_per_year: e.target.value ? Number(e.target.value) : null })} />
              </Field>
              <Field label="บังคับแนบเอกสารเมื่อลาเกิน (วัน)">
                <Input type="number" min={0} placeholder="ไม่บังคับ" value={rule.requires_attachment_after_days ?? ""}
                  onChange={e => set({ ...rule, requires_attachment_after_days: e.target.value ? Number(e.target.value) : null })} />
              </Field>
              <Field label="วิธีนับวันลา">
                <Select value={rule.count} onChange={e => set({ ...rule, count: e.target.value as Category["count"] })}>
                  {Object.entries(modes).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
                </Select>
              </Field>
              <p className="text-sm font-semibold">เลือกเฉพาะข้อที่ต้องการใช้แทนกฎหลัก</p>
            </>
          ) : (
            <Field label="รอบโควตา">
              <Select value={rule.cycle} onChange={e => { setImpact(undefined); set({ ...rule, cycle: e.target.value as Defaults["cycle"] }); }}>
                {Object.entries(cycleNames).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
              </Select>
            </Field>
          )}
          {keys.map(k => (
            <div className="space-y-1" key={k}>
              {"id" in rule ? (
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={k in timing} onChange={e => changeTiming(k, e.target.checked ? main[k] : undefined)} />
                  {labels[k]} {!(k in timing) && <span className="text-muted-foreground">· {main[k] ?? "ไม่จำกัด"}</span>}
                </label>
              ) : <label className="text-sm" htmlFor={k}>{labels[k]}</label>}
              {k in timing && <Input id={k} aria-label={labels[k]} type={k === "cutoff" ? "time" : "number"}
                min={k === "cutoff" ? undefined : 0} required={k === "min"} placeholder="ไม่จำกัด" value={timing[k] ?? ""}
                onChange={e => changeTiming(k, !e.target.value ? null : k === "cutoff" ? e.target.value : Number(e.target.value))} />}
            </div>
          ))}
          <p className="text-xs text-muted-foreground">เว้นเวลาว่างเพื่อรับได้ตลอดวัน · ย้อนหลัง 0 วันคือห้ามลาย้อนหลัง · ล่วงหน้าขั้นต่ำ 0 วันคือยื่นวันเดียวกันได้</p>
        </fieldset>
        {impact && (
          <div role="status" className="space-y-1 rounded-lg bg-muted p-3 text-sm">
            <h3 className="font-semibold">ผลกระทบในรอบที่เปลี่ยน</h3>
            <p>มีใบลาในช่วงนี้ {impact.affected} คน · ยอดคงเหลือเปลี่ยน {impact.changed} คน</p>
            <p>เกินโควตาใหม่ {impact.over} คน · รออนุมัติ {impact.pending} ใบ</p>
            {impact.incomplete > 0 && <p className="text-warning">ข้อมูลปฏิทินไม่ครบ {impact.incomplete} คน ระบบจะระงับการยื่นที่ต้องใช้ข้อมูลนี้</p>}
          </div>
        )}
        {save.error && <p role="alert" className="text-sm text-destructive">{save.error.message}</p>}
        <Button className="w-full" type="submit" disabled={save.isPending}>
          {save.isPending ? <Spinner /> : preview ? "ตรวจผลกระทบก่อนบันทึก" : impact ? "ยืนยันเปลี่ยนรอบโควตา" : "บันทึก"}
        </Button>
      </form>
    </Sheet>
  );
}

export function LeaveTypesCard() {
  const [group, setGroup] = useState<Audience>("staff");
  const [effective, setEffective] = useState(bangkok().date);
  const [editing, edit] = useState<Rule>();
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState("name");
  const query = useLeavePolicy(group, true);
  const policy = query.data;
  const today = bangkok().date;
  const active = policy && rulesAt(policy, effective || today);
  const types = [...(active?.types.values() ?? [])].filter(t => (t.name + " " + t.code).toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a,b) => sort === "quota" ? (b.max_days_per_year ?? Infinity) - (a.max_days_per_year ?? Infinity) : a.name.localeCompare(b.name, "th"));
  const versions = policy?.versions.filter(v => v.revision).sort((a,b) => b.revision - a.revision) ?? [];
  return (
    <section className="space-y-4">
      <div className="flex gap-2">
        {(["staff","student"] as const).map(g => <Button key={g} aria-pressed={g === group} variant={g === group ? "default" : "outline"}
          onClick={() => { setGroup(g); setSearch(""); }}>{groups[g]}</Button>)}
      </div>
      {query.isError && <LoadError onRetry={() => void query.refetch()} />}
      {query.isLoading && <Spinner />}
      {policy && active && (
        <>
          <div className="space-y-3 rounded-lg border border-border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex flex-wrap items-center gap-2 text-sm font-medium">แสดงกฎและเริ่มใช้ตั้งแต่
                <Input className="w-44" type="date" value={effective} onChange={e => setEffective(e.target.value)} />
              </label>
              <Button variant="outline" disabled={effective < today} onClick={() => edit(active.defaults)}>แก้ไขกฎหลัก</Button>
            </div>
            <p className="text-sm">{describe(active.defaults)}</p>
            {effective < today && <p className="text-sm text-muted-foreground">ดูย้อนหลังได้เท่านั้น เลือกวันนี้หรือวันถัดไปเพื่อแก้ไข</p>}
            {group === "student" && <p className="text-xs text-muted-foreground">ครูยื่นแทนได้โดยไม่จำกัดเวลาและช่วงวันที่ ยังตรวจโควตา วันซ้ำ และเอกสาร</p>}
          </div>
          <div className="flex flex-wrap gap-2">
            <Input className="min-w-36 flex-1" type="search" aria-label="ค้นหาประเภทการลา" placeholder="ค้นหาชื่อหรือรหัส" value={search} onChange={e => setSearch(e.target.value)} />
            <Select className="w-36" aria-label="เรียงตาม" value={sort} onChange={e => setSort(e.target.value)}>
              <option value="name">เรียงตามชื่อ</option><option value="quota">เรียงตามโควตา</option>
            </Select>
            <Button disabled={effective < today} onClick={() => edit(empty)}>เพิ่มประเภทการลา</Button>
          </div>
          <div className="divide-y divide-border rounded-lg border border-border bg-card">
            {!types.length && <p className="p-4 text-sm text-muted-foreground">ไม่พบประเภทการลา</p>}
            {types.map(t => (
              <div key={t.id} className="flex items-center justify-between gap-3 p-3">
                <div className="min-w-0 break-words">
                  <h3 className="text-sm font-semibold">{t.name} · {t.code}{!t.enabled && " · ปิดใช้งาน"}</h3>
                  <p className="mt-1 text-xs text-muted-foreground">{describe(t, true)}</p>
                </div>
                <div className="flex shrink-0 gap-2">
                  <Button variant="outline" size="sm" disabled={effective < today} aria-label={`แก้ไข ${t.name}`} onClick={() => edit(t)}>แก้ไข</Button>
                  <Button variant="outline" size="sm" className="text-destructive" disabled={effective < today}
                    aria-label={`ลบ ${t.name}`} onClick={() => edit({ ...t, deleted: true })}>ลบ</Button>
                </div>
              </div>
            ))}
          </div>
          <details className="text-sm">
            <summary className="cursor-pointer font-medium">ประวัติและกฎที่ตั้งไว้ล่วงหน้า ({versions.length})</summary>
            {versions.map(v => (
              <div key={v.revision} className="space-y-1 border-b border-border py-3">
                <p>เริ่ม {v.effective} · {v.actor_name || v.actor} · {new Date(v.saved!).toLocaleString("th-TH", { timeZone: "Asia/Bangkok" })}</p>
                {v.previous && <p className="text-muted-foreground">เดิม · {describe(v.previous)}</p>}
                <p>ใหม่ · {describe(v.value)}</p>
              </div>
            ))}
          </details>
          {editing && <Editor policy={policy} effective={effective} original={editing} close={() => edit(undefined)} />}
        </>
      )}
    </section>
  );
}
