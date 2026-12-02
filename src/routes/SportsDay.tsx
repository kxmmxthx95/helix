import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "@/auth/AuthProvider";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Plus, PrintIcon, TrashIcon } from "@/components/icons";
import { Sheet } from "@/components/Sheet";
import { SportsAthletesTab } from "@/components/SportsAthletesTab";
import { SportsColorsTab } from "@/components/SportsColorsTab";
import { SportsEventsTab } from "@/components/SportsEventsTab";
import { SportsPrintSheet, type SportsPrintMode } from "@/components/SportsPrint";
import { useToast } from "@/components/Toast";
import { Button, EmptyState, Field, Input, PageSpinner, Select } from "@/components/ui";
import { useActiveAcademicYear } from "@/hooks/useAcademicTerms";
import { useGradeLevels } from "@/hooks/useCurriculumStructure";
import { useCreateSportsDay, useDeleteSportsDay, useSportsDayData, useSportsDays, useSportsStudents } from "@/hooks/useSportsDay";
import type { SportsDay } from "@/lib/database.types";
import { cn } from "@/lib/utils";

const TABS = [
  { key: "colors", label: "สี" },
  { key: "events", label: "รายการแข่งขัน" },
  { key: "athletes", label: "นักกีฬา" },
] as const;
type Tab = (typeof TABS)[number]["key"];
const err = (e: unknown) => (e instanceof Error ? e.message : "บันทึกไม่สำเร็จ");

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
  const active: Tab = TABS.find((t) => t.key === params.get("tab"))?.key ?? "colors";

  if (!profile) return null;
  if (!deptId) return <EmptyState title="บัญชีนี้ไม่ได้สังกัดแผนก" />;
  if (isLoading) return <PageSpinner />;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {days.length > 0 && (
          <Select value={day?.id ?? ""} onChange={(e) => setDayId(e.target.value)} aria-label="งานกีฬาสี" className="max-w-xs">
            {days.map((d) => <option key={d.id} value={d.id}>{d.name} (ปี {d.academic_year})</option>)}
          </Select>
        )}
        <Button size="sm" variant={days.length ? "outline" : "default"} onClick={() => setCreating(true)}><Plus className="h-4 w-4" />สร้างงานกีฬาสี</Button>
        {day && (
          <div className="ml-auto flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setPrinting("colors")}><PrintIcon className="h-4 w-4" />พิมพ์รายชื่อสี</Button>
            <Button size="sm" variant="outline" onClick={() => setPrinting("athletes")}><PrintIcon className="h-4 w-4" />พิมพ์รายชื่อนักกีฬา</Button>
            <Button size="icon" variant="ghost" aria-label="ลบงานกีฬาสี" onClick={() => setDeleting(true)}><TrashIcon className="h-4 w-4" /></Button>
          </div>
        )}
      </div>

      {!day ? (
        <EmptyState title="ยังไม่มีงานกีฬาสี" description="สร้างงานของปีการศึกษานี้ แล้วเริ่มจากเพิ่มสี" />
      ) : (
        <>
          <div role="tablist" className="flex gap-1 border-b border-border">
            {TABS.map((t) => (
              <button key={t.key} role="tab" aria-selected={active === t.key} onClick={() => setParams({ tab: t.key }, { replace: true })} className={cn("-mb-px flex-1 border-b-2 px-3 py-2 text-center text-sm", active === t.key ? "border-primary font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
                {t.label}
              </button>
            ))}
          </div>
          {dataLoading || !data ? (
            <PageSpinner inline />
          ) : active === "colors" ? (
            <SportsColorsTab day={day} data={data} students={students} />
          ) : active === "events" ? (
            <SportsEventsTab day={day} data={data} grades={grades} />
          ) : (
            <SportsAthletesTab data={data} students={students} grades={grades} />
          )}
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

function CreateSheet({ open, deptId, days, onClose, onCreated }: { open: boolean; deptId: string; days: SportsDay[]; onClose: () => void; onCreated: (id: string) => void }) {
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
