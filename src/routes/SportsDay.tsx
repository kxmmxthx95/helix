import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "@/auth/AuthProvider";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { CalendarIcon, MoreIcon, Plus, PrintIcon, TrashIcon } from "@/components/icons";
import { Sheet } from "@/components/Sheet";
import { SportsAthletesTab } from "@/components/SportsAthletesTab";
import { NO_FILTER, type StudentFilter } from "@/components/SportsBalance";
import { SportsColorsTab } from "@/components/SportsColorsTab";
import { SportsEventsTab } from "@/components/SportsEventsTab";
import { SportsStudentsTab } from "@/components/SportsStudentsTab";
import { SportsPrintSheet, type SportsPrintMode } from "@/components/SportsPrint";
import { useToast } from "@/components/Toast";
import { Button, EmptyState, Field, Input, PageSpinner, Select } from "@/components/ui";
import { useActiveAcademicYear } from "@/hooks/useAcademicTerms";
import { useGradeLevels } from "@/hooks/useCurriculumStructure";
import { useCreateSportsDay, useDeleteSportsDay, useSportsDayData, useSportsDays, useSportsStudents } from "@/hooks/useSportsDay";
import type { SportsDay as SportsDayRow } from "@/lib/database.types";
import { cn } from "@/lib/utils";

type Tab = "colors" | "students" | "events" | "athletes";
const TABS: { key: Tab; label: string }[] = [
  { key: "colors", label: "สี" },
  { key: "students", label: "นักเรียน" },
  { key: "events", label: "รายการแข่งขัน" },
  { key: "athletes", label: "นักกีฬา" },
];
const err = (e: unknown) => (e instanceof Error ? e.message : "บันทึกไม่สำเร็จ");
const thaiDate = (iso: string) => new Date(`${iso}T00:00:00`).toLocaleDateString("th-TH", { day: "numeric", month: "long", year: "numeric" });

export function SportsDay() {
  const { profile } = useAuth();
  const toast = useToast();
  const deptId = profile?.department_id ?? null;
  const [params, setParams] = useSearchParams();
  const { data: days = [], isLoading } = useSportsDays(deptId);
  const [dayId, setDayId] = useState("");
  const day = days.find((d) => d.id === dayId) ?? days[0] ?? null;
  const { data, isLoading: dataLoading } = useSportsDayData(day?.id ?? null);
  const { data: students = [] } = useSportsStudents(deptId, day?.academic_year ?? null);
  const { data: grades = [] } = useGradeLevels(deptId);
  const del = useDeleteSportsDay();
  const [creating, setCreating] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [printing, setPrinting] = useState<SportsPrintMode | null>(null);
  const [filter, setFilter] = useState<StudentFilter>(NO_FILTER);
  const active: Tab = TABS.find((t) => t.key === params.get("tab"))?.key ?? "colors";
  const go = (tab: Tab, event?: string) => setParams(event ? { tab, event } : { tab }, { replace: true });

  if (!profile) return null;
  if (!deptId) return <EmptyState title="บัญชีนี้ไม่ได้สังกัดแผนก" />;
  if (isLoading) return <PageSpinner />;

  const counts: Record<Tab, number | null> = { colors: data?.colors.length ?? null, students: data ? students.length : null, events: data?.events.length ?? null, athletes: data?.athletes.length ?? null };

  return (
    <div className="space-y-4">
      <div className="toolbar items-end gap-y-3">
        <div className="min-w-0 flex-1">
          {days.length > 0 ? (
            <>
              <Select value={day?.id ?? ""} onChange={(e) => setDayId(e.target.value)} aria-label="งานกีฬาสี" className="max-w-sm !text-[15px] font-semibold">
                {days.map((d) => <option key={d.id} value={d.id}>{d.name} (ปี {d.academic_year})</option>)}
              </Select>
              {day && (
                <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                  <span>ปีการศึกษา {day.academic_year}</span>
                  {day.event_date && <><span aria-hidden>·</span><span className="inline-flex items-center gap-1"><CalendarIcon className="h-3.5 w-3.5" />จัดวันที่ {thaiDate(day.event_date)}</span></>}
                  {data && <><span aria-hidden>·</span><span className="tabular-nums">{students.length} คนในงาน</span></>}
                </p>
              )}
            </>
          ) : (
            <h1 className="text-lg font-semibold">กีฬาสี</h1>
          )}
        </div>
        <Button size="sm" variant={days.length ? "outline" : "default"} onClick={() => setCreating(true)}><Plus className="h-4 w-4" />สร้างงานกีฬาสี</Button>
        {day && <ActionsMenu onPrint={setPrinting} onDelete={() => setDeleting(true)} />}
      </div>

      {!day ? (
        <EmptyState title="ยังไม่มีงานกีฬาสี" description="สร้างงานของปีการศึกษานี้ แล้วเริ่มจากเพิ่มสี" />
      ) : (
        <>
          <div role="tablist" aria-label="ส่วนของงานกีฬาสี" className="flex gap-1 border-b border-border">
            {TABS.map((t) => (
              <button key={t.key} id={`sd-tab-${t.key}`} role="tab" aria-selected={active === t.key} aria-controls="sd-panel" onClick={() => go(t.key)} className={cn("-mb-px flex flex-1 items-center justify-center gap-1.5 border-b-2 px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring", active === t.key ? "border-foreground font-semibold text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
                {t.label}
                {counts[t.key] != null && <span className={cn("rounded-full px-1.5 text-xs tabular-nums", active === t.key ? "bg-secondary" : "bg-muted")}>{counts[t.key]}</span>}
              </button>
            ))}
          </div>
          <div id="sd-panel" role="tabpanel" aria-labelledby={`sd-tab-${active}`}>
            {dataLoading || !data ? (
              <PageSpinner inline />
            ) : active === "colors" ? (
              <SportsColorsTab day={day} data={data} students={students} onPick={(f) => { setFilter({ ...NO_FILTER, ...f }); go("students"); }} />
            ) : active === "students" ? (
              <SportsStudentsTab day={day} data={data} students={students} filter={filter} onFilter={setFilter} />
            ) : active === "events" ? (
              <SportsEventsTab day={day} data={data} grades={grades} onOpen={(id) => go("athletes", id)} />
            ) : (
              <SportsAthletesTab data={data} students={students} grades={grades} eventId={params.get("event") ?? ""} onEvent={(id) => go("athletes", id)} />
            )}
          </div>
          {printing && data && <SportsPrintSheet mode={printing} day={day} data={data} students={students} grades={grades} onDone={() => setPrinting(null)} />}
          <ConfirmDialog
            open={deleting}
            title={`ลบงาน "${day.name}"?`}
            description="สี รายชื่อนักเรียนในสี รายการแข่งขัน และนักกีฬาของงานนี้จะถูกลบทั้งหมด"
            pending={del.isPending}
            onCancel={() => setDeleting(false)}
            onConfirm={() => del.mutate(day.id, { onSuccess: () => { setDeleting(false); setDayId(""); }, onError: (e) => { toast(err(e), "error"); setDeleting(false); } })}
          />
        </>
      )}
      <CreateSheet open={creating} deptId={deptId} days={days} onClose={() => setCreating(false)} onCreated={(id) => { setDayId(id); setCreating(false); }} />
    </div>
  );
}

/** Print and delete live in one menu: they are rare next to the work on the tabs. */
function ActionsMenu({ onPrint, onDelete }: { onPrint: (m: SportsPrintMode) => void; onDelete: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const item = "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] outline-none hover:bg-muted focus-visible:bg-muted";
  const pick = (fn: () => void) => () => { setOpen(false); fn(); };
  return (
    <div ref={box} className="relative">
      <Button size="icon" variant="outline" aria-haspopup="menu" aria-expanded={open} aria-label="พิมพ์และตัวเลือกอื่น" onClick={() => setOpen((o) => !o)}><MoreIcon className="h-4 w-4" /></Button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-30 mt-1 w-56 rounded-xl bg-raised p-1 shadow-float animate-in fade-in zoom-in-95 duration-100 motion-reduce:animate-none">
          <button role="menuitem" className={item} onClick={pick(() => onPrint("colors"))}><PrintIcon className="h-4 w-4" />พิมพ์รายชื่อนักเรียนแต่ละสี</button>
          <button role="menuitem" className={item} onClick={pick(() => onPrint("athletes"))}><PrintIcon className="h-4 w-4" />พิมพ์รายชื่อนักกีฬา</button>
          <div role="separator" className="mx-2 my-1 h-px bg-border" />
          <button role="menuitem" className={cn(item, "text-destructive")} onClick={pick(onDelete)}><TrashIcon className="h-4 w-4" />ลบงานนี้</button>
        </div>
      )}
    </div>
  );
}

function CreateSheet({ open, deptId, days, onClose, onCreated }: { open: boolean; deptId: string; days: SportsDayRow[]; onClose: () => void; onCreated: (id: string) => void }) {
  const toast = useToast();
  const create = useCreateSportsDay();
  const { data: activeYear } = useActiveAcademicYear(deptId);
  const [year, setYear] = useState(0);
  const [name, setName] = useState("");
  const [date, setDate] = useState("");
  const [copyFrom, setCopyFrom] = useState("");
  const y = year || activeYear || new Date().getFullYear() + 543;
  useEffect(() => { if (open) { setYear(0); setName(""); setDate(""); setCopyFrom(days[0]?.id ?? ""); } }, [open, days]);
  return (
    <Sheet
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title="สร้างงานกีฬาสี"
      footer={<Button className="w-full" disabled={create.isPending} onClick={() => create.mutate({ departmentId: deptId, academicYear: y, name: name.trim() || `กีฬาสี ${y}`, eventDate: date || null, copyColorsFrom: copyFrom || undefined }, { onSuccess: onCreated, onError: (e) => toast(err(e), "error") })}>สร้าง</Button>}
    >
      <div className="space-y-3">
        <Field label="ปีการศึกษา" required><Input type="number" value={y} onChange={(e) => setYear(Number(e.target.value))} /></Field>
        <Field label="ชื่องาน"><Input value={name} onChange={(e) => setName(e.target.value)} placeholder={`กีฬาสี ${y}`} /></Field>
        <Field label="วันที่จัด"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        {days.length > 0 && (
          <Field label="คัดลอกสีจาก">
            <Select value={copyFrom} onChange={(e) => setCopyFrom(e.target.value)}>
              <option value="">ไม่คัดลอก</option>
              {days.map((d) => <option key={d.id} value={d.id}>{d.name} (ปี {d.academic_year})</option>)}
            </Select>
          </Field>
        )}
      </div>
    </Sheet>
  );
}
