import { useEffect, useMemo, useState } from "react";
import { ChevronForward, CheckmarkCircleIcon, InfoIcon, Plus, RestaurantIcon, TrashIcon } from "@/components/icons";
import { Collapse } from "@/components/Collapse";
import { Modal } from "@/components/Modal";
import { Sheet } from "@/components/Sheet";
import { useToast } from "@/components/Toast";
import { Button, Field, Input, Select, Skeleton, Spinner, Switch } from "@/components/ui";
import {
  useDepartmentPeriods,
  useDepartmentScheduledSlots,
  useGeneratePeriods,
  useGradesWithPeriodOverride,
  usePeriodsForGrade,
} from "@/hooks/usePeriodDefinitions";
import { useGradeLevels } from "@/hooks/useCurriculumStructure";
import { generatePeriods } from "@/lib/periodGenerator";
import { DAY_LABEL, teachingOrdinal } from "@/lib/periods";
import { type PeriodDefinition, type PeriodType } from "@/lib/database.types";
import { cn } from "@/lib/utils";

type DraftRow = { type: PeriodType; label: string; start: string; end: string };

/** Row name for messages: teaching rows by their คาบ number, breaks by label. */
function rowName(list: DraftRow[], i: number) {
  const r = list[i]!;
  return r.type === "break" ? `ช่วงพัก${r.label ? ` "${r.label}"` : ""}` : `คาบที่ ${list.slice(0, i + 1).filter((x) => x.type === "teaching").length}`;
}

const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};
const toHHMM = (mins: number) =>
  `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;

function formatDuration(mins: number) {
  if (mins <= 0) return "—";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return [h ? `${h} ชั่วโมง` : "", m ? `${m} นาที` : ""].filter(Boolean).join(" ");
}

/** period_definitions are per day; the editor works on one day's template and writes it to every day of the scope. */
function templateFrom(periods: PeriodDefinition[]): { rows: DraftRow[]; days: number[]; uniform: boolean } {
  const days = [...new Set(periods.map((p) => p.day_of_week))].sort((a, b) => a - b);
  const rowsOf = (d: number): DraftRow[] =>
    periods
      .filter((p) => p.day_of_week === d)
      .sort((a, b) => a.period_no - b.period_no)
      .map((p) => ({ type: p.period_type, label: p.label, start: p.start_time.slice(0, 5), end: p.end_time.slice(0, 5) }));
  const rows = days.length ? rowsOf(days[0]!) : [];
  const key = JSON.stringify(rows);
  return { rows, days, uniform: days.every((d) => JSON.stringify(rowsOf(d)) === key) };
}

const DEFAULT_ROWS: DraftRow[] = generatePeriods({
  startTime: "08:30",
  periodsPerDay: 7,
  minutesPerPeriod: 60,
  lunch: { enabled: true, afterPeriod: 3, minutes: 90, label: "พักกลางวัน" },
  days: [1],
}).map((r) => ({ type: r.period_type, label: r.label, start: r.start_time, end: r.end_time }));

export const ALL_DAYS = [1, 2, 3, 4, 5, 6];
const WEEKDAYS = [1, 2, 3, 4, 5];

export function PeriodSettingsSheet({
  open,
  onOpenChange,
  departmentId,
  academicYear,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  departmentId: string;
  academicYear: number;
}) {
  const toast = useToast();
  const generate = useGeneratePeriods();
  const { data: gradeLevels = [] } = useGradeLevels(departmentId || null);
  const [gradeTab, setGradeTab] = useState<string | null>(null);
  const [mode, setMode] = useState<"custom" | "inherit">("custom");
  const [rows, setRows] = useState<DraftRow[]>(DEFAULT_ROWS);
  const [breaksOpen, setBreaksOpen] = useState(false);
  const [days, setDays] = useState<number[]>(WEEKDAYS);
  const [confirmMixed, setConfirmMixed] = useState(false); // days had different times; saving flattens them

  const defaultQuery = useDepartmentPeriods(departmentId);
  const gradeQuery = usePeriodsForGrade(gradeTab ? departmentId : null, gradeTab);
  const scoped = gradeTab === null ? defaultQuery : gradeQuery;
  const scopePeriods = scoped.data ?? [];
  const scopeTpl = useMemo(() => templateFrom(scopePeriods), [scopePeriods]);
  const defaultTpl = useMemo(() => templateFrom(defaultQuery.data ?? []), [defaultQuery.data]);
  const hasOverride = scopePeriods.length > 0;
  const slotsQuery = useDepartmentScheduledSlots(departmentId, academicYear);
  const overrideGrades = useGradesWithPeriodOverride(departmentId).data;

  useEffect(() => {
    setGradeTab(null);
  }, [departmentId]);

  /** Seed the editor: this scope's rows, else the department default, else a stock day. */
  function reset() {
    const seed = hasOverride ? scopeTpl.rows : defaultTpl.rows.length ? defaultTpl.rows : DEFAULT_ROWS;
    setRows(seed.map((r) => ({ ...r })));
    setMode(gradeTab !== null && !hasOverride ? "inherit" : "custom");
    const seedDays = hasOverride ? scopeTpl.days : defaultTpl.days;
    setDays(seedDays.length ? seedDays : WEEKDAYS);
  }

  useEffect(() => {
    if (open && !scoped.isLoading && !defaultQuery.isLoading) reset();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, gradeTab, scoped.isLoading, scoped.dataUpdatedAt, defaultQuery.dataUpdatedAt]);

  const teaching = rows.filter((r) => r.type === "teaching");
  const breaks = rows.filter((r) => r.type === "break");
  const breakAfter = new Map<number, number>();
  rows.forEach((r, i) => {
    if (r.type === "break") breakAfter.set(i, rows.slice(0, i).filter((x) => x.type === "teaching").length);
  });
  const sum = (list: DraftRow[]) => list.reduce((t, r) => t + Math.max(0, toMin(r.end) - toMin(r.start)), 0);
  const first = rows[0];
  const last = rows[rows.length - 1];

  const error = (() => {
    if (rows.length === 0) return "ต้องมีอย่างน้อย 1 คาบ";
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i]!;
      if (toMin(r.end) <= toMin(r.start)) return `${rowName(rows, i)}: เวลาสิ้นสุดต้องหลังเวลาเริ่ม`;
      if (i > 0 && toMin(r.start) < toMin(rows[i - 1]!.end)) return `${rowName(rows, i)}: เวลาเริ่มทับซ้อนกับแถวก่อนหน้า`;
      if (r.type === "break" && !r.label.trim()) return `${rowName(rows, i)}: กรุณาตั้งชื่อช่วงพัก`;
    }
    return "";
  })();

  function patch(i: number, change: Partial<DraftRow>) {
    setRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...change } : r)));
  }

  /** Move every row from index i on by delta minutes. */
  function shiftFrom(list: DraftRow[], i: number, delta: number) {
    return list.map((r, idx) =>
      idx < i ? r : { ...r, start: toHHMM(toMin(r.start) + delta), end: toHHMM(toMin(r.end) + delta) },
    );
  }

  function appendTeaching() {
    setRows((prev) => {
      const lastRow = prev[prev.length - 1];
      const lastTeaching = [...prev].reverse().find((r) => r.type === "teaching");
      const minutes = lastTeaching ? toMin(lastTeaching.end) - toMin(lastTeaching.start) : 50;
      const start = lastRow ? toMin(lastRow.end) : toMin("08:30");
      return [...prev, { type: "teaching", label: "", start: toHHMM(start), end: toHHMM(start + minutes) }];
    });
  }

  function setCount(n: number) {
    const target = Math.min(12, Math.max(1, n));
    if (target > teaching.length) {
      for (let i = teaching.length; i < target; i++) appendTeaching();
    } else if (target < teaching.length) {
      let remove = teaching.length - target;
      setRows((prev) => {
        const next = [...prev];
        for (let i = next.length - 1; i >= 0 && remove > 0; i--) {
          if (next[i]!.type === "teaching") {
            next.splice(i, 1);
            remove--;
          }
        }
        return next;
      });
    }
  }

  /** Insert a break right after the n-th teaching period (after any break already there), pushing later rows down. */
  function insertBreak(afterTeaching: number, minutes: number, label: string) {
    setRows((prev) => {
      let seen = 0;
      let at = 0;
      for (let i = 0; i < prev.length; i++) {
        if (prev[i]!.type === "teaching" && ++seen === afterTeaching) {
          at = i + 1;
          while (prev[at]?.type === "break") at++;
          break;
        }
        at = i + 1;
      }
      const start = at > 0 ? prev[at - 1]!.end : "12:00";
      const next = shiftFrom(prev, at, minutes);
      next.splice(at, 0, { type: "break", label, start, end: toHHMM(toMin(start) + minutes) });
      return next;
    });
  }

  function removeBreak(i: number) {
    setRows((prev) => {
      const r = prev[i]!;
      return shiftFrom(prev.filter((_, idx) => idx !== i), i, -(toMin(r.end) - toMin(r.start)));
    });
  }

  function setBreakMinutes(i: number, minutes: number) {
    setRows((prev) => {
      const r = prev[i]!;
      const delta = Math.max(1, minutes) - (toMin(r.end) - toMin(r.start));
      return shiftFrom(prev, i, delta).map((row, idx) => (idx === i ? { ...row, start: r.start } : row));
    });
  }

  function moveBreak(i: number, afterTeaching: number) {
    const r = rows[i]!;
    const minutes = toMin(r.end) - toMin(r.start);
    const label = r.label;
    setRows((prev) => shiftFrom(prev.filter((_, idx) => idx !== i), i, -minutes));
    insertBreak(afterTeaching, minutes, label);
  }

  function toggleLunch(on: boolean) {
    if (on) insertBreak(Math.min(4, teaching.length), 60, "พักกลางวัน");
    else for (let i = rows.length - 1; i >= 0; i--) if (rows[i]!.type === "break") removeBreak(i);
  }

  function addBreak() {
    const taken = new Set(breakAfter.values());
    const slot = Array.from({ length: teaching.length }, (_, k) => k + 1).find((n) => !taken.has(n)) ?? teaching.length;
    insertBreak(slot, 15, "พักเบรก");
  }

  function toggleDay(d: number) {
    setDays((prev) => (prev.includes(d) ? prev.filter((x) => x !== d) : [...prev, d].sort()));
  }

  const inheriting = gradeTab !== null && mode === "inherit";

  /** Placed schedule entries this save would strand (block) or retime (notice). Scope = rooms that actually use this table. */
  const impact = useMemo(() => {
    const blocked = new Map<string, number>();
    let retimed = 0;
    if (inheriting && !hasOverride) return { blocked, retimed };
    const newRows = inheriting ? defaultTpl.rows : rows;
    const newDays = inheriting ? defaultTpl.days : days;
    const oldPeriods = gradeTab && hasOverride ? scopePeriods : (defaultQuery.data ?? []);
    const slots = (slotsQuery.data ?? [])
      .filter((sl) => (gradeTab ? sl.grade_level_id === gradeTab : !overrideGrades?.has(sl.grade_level_id)))
      .sort((a, b) => a.day_of_week - b.day_of_week || a.period_no - b.period_no);
    for (const sl of slots) {
      const next = newDays.includes(sl.day_of_week) ? newRows[sl.period_no - 1] : undefined;
      if (!next || next.type !== "teaching") {
        const key = `${DAY_LABEL[sl.day_of_week]} คาบ ${teachingOrdinal(oldPeriods, sl.day_of_week, sl.period_no)}`;
        blocked.set(key, (blocked.get(key) ?? 0) + 1);
        continue;
      }
      const old = oldPeriods.find((p) => p.day_of_week === sl.day_of_week && p.period_no === sl.period_no);
      if (old && (old.start_time.slice(0, 5) !== next.start || old.end_time.slice(0, 5) !== next.end)) retimed++;
    }
    return { blocked, retimed };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slotsQuery.data, overrideGrades, rows, days, mode, gradeTab, hasOverride, scopePeriods, defaultQuery.data, defaultTpl]);
  const blockedCount = [...impact.blocked.values()].reduce((a, b) => a + b, 0);

  function save(confirmed = false) {
    if (blockedCount > 0) return;
    if (inheriting && !hasOverride) return onOpenChange(false);
    if (!inheriting && days.length === 0) return;
    if (!inheriting && !scopeTpl.uniform && !confirmed) return setConfirmMixed(true);
    // Rows only for the chosen days, but clear every day this scope had before — unticking a day removes it.
    const clearDays = inheriting ? ALL_DAYS : [...new Set([...days, ...scopeTpl.days])];
    const newRows = inheriting
      ? []
      : days.flatMap((day) =>
          rows.map((r, i) => ({
            department_id: departmentId,
            grade_level_id: gradeTab,
            day_of_week: day,
            period_no: i + 1,
            period_type: r.type,
            label: r.type === "break" ? r.label.trim() : "",
            start_time: r.start,
            end_time: r.end,
          })),
        );
    generate.mutate(
      { departmentId, gradeLevelId: gradeTab, days: clearDays, rows: newRows },
      {
        onSuccess: () => {
          toast("บันทึกสำเร็จ");
          onOpenChange(false);
        },
        onError: (err) => toast(err instanceof Error ? err.message : "บันทึกไม่สำเร็จ", "error"),
      },
    );
  }

  const editable = mode === "custom";
  const ready = editable && !scoped.isLoading;
  const chip = (on: boolean) =>
    cn(
      "inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[13px] transition-colors",
      on ? "bg-accent-soft font-medium text-accent" : "bg-muted text-muted-foreground hover:text-foreground",
    );
  const small = "ui-control-compact h-8 px-2.5 pr-7 text-[13px] sm:pr-8 min-w-0";

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="ตั้งค่าคาบเวลา"
      description="กำหนดเวลาเริ่ม-สิ้นสุดของแต่ละคาบและช่วงพักในตารางเรียน"
      wide
      bodyClassName="space-y-5"
      footer={
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {/* the running total stays in view while the rows above are edited */}
          <p className="min-w-0 flex-1 text-xs tabular-nums text-muted-foreground">
            {ready && first && last ? (
              <>
                <span className="font-medium text-foreground">{formatDuration(sum(teaching))}</span> เรียน {teaching.length} คาบ · พัก {formatDuration(sum(breaks))} · {first.start}–{last.end}
              </>
            ) : null}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              ยกเลิก
            </Button>
            <Button onClick={() => save()} disabled={(editable && (!!error || days.length === 0)) || blockedCount > 0 || slotsQuery.isLoading || slotsQuery.isError || generate.isPending}>
              {generate.isPending ? <Spinner className="h-3 w-3" /> : (
                <>
                  <CheckmarkCircleIcon className="h-3.5 w-3.5" />
                  บันทึกการตั้งค่า
                </>
              )}
            </Button>
          </div>
        </div>
      }
    >
      {/* 1 · which level the times apply to; a dot marks levels that already have their own times */}
      <section className="space-y-2">
        <h3 className="text-[13px] font-medium text-muted-foreground">ใช้กับ</h3>
        <div className="scrollbar-hidden -mx-1 flex gap-2 overflow-x-auto px-1 pb-1" role="tablist">
          {[{ id: null as string | null, name: "ทั้งแผนก" }, ...gradeLevels].map((g) => (
            <button key={g.id ?? "default"} type="button" role="tab" aria-selected={gradeTab === g.id} onClick={() => setGradeTab(g.id)} className={chip(gradeTab === g.id)}>
              {g.name}
              {g.id !== null && overrideGrades?.has(g.id) && (
                <>
                  <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-accent" />
                  <span className="sr-only">ตั้งเวลาเฉพาะระดับนี้</span>
                </>
              )}
            </button>
          ))}
        </div>
        {gradeTab !== null && (
          <div className="flex w-fit rounded-lg bg-muted p-0.5" role="group" aria-label="รูปแบบการตั้งค่า">
            {([["custom", "กำหนดเวลาเอง"], ["inherit", "ใช้ค่าของทั้งแผนก"]] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={mode === key}
                onClick={() => setMode(key)}
                className={cn("h-7 rounded-md px-3 text-[13px] font-medium transition-colors", mode === key ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
              >
                {label}
              </button>
            ))}
          </div>
        )}
        {!editable && (
          <p className="text-xs text-muted-foreground">ระดับชั้นนี้ใช้ตารางเวลาของทั้งแผนก บันทึกเพื่อลบตารางเฉพาะระดับชั้นที่เคยตั้งไว้</p>
        )}
      </section>

      {/* 2 · which weekdays */}
      {editable && (
        <section className="space-y-2">
          <h3 className="text-[13px] font-medium text-muted-foreground">วันที่ใช้ตารางนี้</h3>
          <div className="flex flex-wrap gap-2">
            {Object.entries(DAY_LABEL).map(([d, label]) => (
              <button key={d} type="button" aria-pressed={days.includes(Number(d))} onClick={() => toggleDay(Number(d))} className={chip(days.includes(Number(d)))}>
                {label}
              </button>
            ))}
          </div>
          {days.length === 0 ? (
            <p className="text-xs text-destructive">เลือกอย่างน้อย 1 วัน</p>
          ) : (
            <p className="text-xs text-muted-foreground">มีผลกับตารางเรียนของ{gradeTab ? "ระดับชั้นที่เลือก" : "ทั้งแผนก"}</p>
          )}
        </section>
      )}

      {blockedCount > 0 && (
        <div className="space-y-1 rounded-xl bg-destructive/10 px-3 py-2.5 text-xs text-destructive">
          <p className="font-medium">บันทึกไม่ได้ มี {blockedCount} รายการในตารางสอนที่จะอยู่ในคาบที่ไม่ใช่คาบสอน</p>
          <p>{[...impact.blocked].map(([k, n]) => `${k} (${n})`).join(", ")}</p>
          <p className="text-destructive/80">ย้ายหรือลบรายการเหล่านี้ในตารางเรียนก่อน แล้วกลับมาบันทึกอีกครั้ง</p>
        </div>
      )}
      {blockedCount === 0 && impact.retimed > 0 && (
        <p className="flex items-start gap-2 rounded-xl bg-warning/10 px-3 py-2 text-xs text-warning">
          <InfoIcon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          มี {impact.retimed} รายการในตารางสอนที่เวลาจะเปลี่ยน
        </p>
      )}
      {slotsQuery.isError && (
        <p className="rounded-xl bg-destructive/10 px-3 py-2 text-xs text-destructive">ตรวจสอบตารางสอนที่จัดไว้ไม่ได้ จึงบันทึกไม่ได้ในตอนนี้ ลองเปิดใหม่อีกครั้ง</p>
      )}

      {editable && scoped.isLoading && (
        <div className="space-y-1.5" role="status" aria-label="กำลังโหลด">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      )}

      {ready && (
        <>
          {!scopeTpl.uniform && (
            <p className="rounded-xl bg-warning/10 px-3 py-2 text-xs text-warning">
              แต่ละวันมีเวลาต่างกัน ตารางด้านล่างเป็นของวัน{DAY_LABEL[scopeTpl.days[0]!]} การบันทึกจะใช้กับทุกวัน
            </p>
          )}

          {/* 3 · the two settings that shape the day; the rows below follow them */}
          <section className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-xl bg-muted px-3.5 py-3">
            <div className="flex items-center gap-3">
              <span className="text-sm font-medium">จำนวนคาบเรียน</span>
              <div className="flex items-center gap-1.5">
                <Button variant="outline" size="icon" aria-label="ลดจำนวนคาบ" onClick={() => setCount(teaching.length - 1)} disabled={teaching.length <= 1}>
                  −
                </Button>
                <Input
                  type="number"
                  min={1}
                  max={12}
                  className="ui-control-compact h-8 w-14 px-1 text-center text-[13px] tabular-nums"
                  value={teaching.length}
                  onChange={(e) => setCount(Number(e.target.value))}
                  aria-label="จำนวนคาบเรียน (1 ถึง 12)"
                />
                <Button variant="outline" size="icon" aria-label="เพิ่มจำนวนคาบ" onClick={() => setCount(teaching.length + 1)} disabled={teaching.length >= 12}>
                  <Plus className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <span className="text-sm font-medium">พักกลางวัน</span>
              <Switch size="xs" checked={breaks.length > 0} onChange={toggleLunch} label="เปิดใช้ช่วงพักกลางวัน" />
              <Button size="sm" variant="ghost" aria-expanded={breaksOpen} onClick={() => setBreaksOpen((v) => !v)}>
                ช่วงพักทั้งหมด
                <ChevronForward className={cn("h-3 w-3 transition-transform motion-reduce:transition-none", breaksOpen && "rotate-90")} />
              </Button>
            </div>
          </section>

          <Collapse open={breaksOpen}>
            <div className="space-y-2 rounded-xl border border-border p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-semibold">ช่วงพักทั้งหมด</p>
                <Button size="sm" variant="outline" onClick={addBreak} disabled={teaching.length === 0}>
                  <Plus className="h-3.5 w-3.5" />
                  เพิ่มช่วงพัก
                </Button>
              </div>
              {breaks.length === 0 && <p className="py-2 text-xs text-muted-foreground">ยังไม่มีช่วงพัก</p>}
              {[...breakAfter.keys()].map((i) => {
                const r = rows[i]!;
                return (
                  <div key={i} className="grid grid-cols-[minmax(0,1fr)_5.5rem_5rem_auto] items-end gap-2">
                    <Field label="ชื่อ">
                      <Input value={r.label} onChange={(e) => patch(i, { label: e.target.value })} />
                    </Field>
                    <Field label="หลังคาบที่">
                      <Select value={breakAfter.get(i)} onChange={(e) => moveBreak(i, Number(e.target.value))}>
                        {Array.from({ length: teaching.length }, (_, k) => k + 1).map((n) => (
                          <option key={n} value={n}>
                            {n}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="นาที">
                      <Input type="number" min={1} value={toMin(r.end) - toMin(r.start)} onChange={(e) => setBreakMinutes(i, Number(e.target.value) || 1)} />
                    </Field>
                    <Button variant="ghost" size="icon" aria-label="ลบช่วงพัก" onClick={() => removeBreak(i)}>
                      <TrashIcon className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                );
              })}
            </div>
          </Collapse>

          {/* 4 · the day, row by row */}
          <section className="space-y-2">
            <div className="overflow-x-auto rounded-xl border border-border bg-card">
              <table className="w-full min-w-[36rem] border-collapse text-xs">
                <thead className="bg-muted/60 text-muted-foreground">
                  <tr>
                    <th className="w-12 px-2 py-2 text-center font-medium">คาบ</th>
                    <th className="px-2 py-2 text-left font-medium">ประเภท</th>
                    <th className="px-2 py-2 text-left font-medium">เริ่ม</th>
                    <th className="px-2 py-2 text-left font-medium">สิ้นสุด</th>
                    <th className="px-2 py-2 text-right font-medium">ระยะเวลา</th>
                    <th className="w-10 px-1 py-2">
                      <span className="sr-only">ลบ</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => {
                    const isBreak = r.type === "break";
                    return (
                      <tr key={i} className={cn("border-t border-border", isBreak && "bg-warning/10")}>
                        <td className="px-2 py-1.5 text-center text-sm font-semibold tabular-nums">
                          {isBreak ? <RestaurantIcon className="mx-auto h-4 w-4 text-warning" /> : rows.slice(0, i + 1).filter((x) => x.type === "teaching").length}
                        </td>
                        <td className="px-2 py-1.5">
                          <div className="flex items-center gap-2">
                            <Select
                              className={cn(small, "w-auto min-w-[6.5rem]")}
                              value={r.type}
                              onChange={(e) => {
                                const type = e.target.value as PeriodType;
                                patch(i, { type, label: type === "break" ? r.label || "พัก" : "" });
                              }}
                              aria-label={`ประเภทของ${rowName(rows, i)}`}
                            >
                              <option value="teaching">คาบเรียน</option>
                              <option value="break">ช่วงพัก</option>
                            </Select>
                            {isBreak && (
                              <Input className="ui-control-compact h-8 min-w-[6rem] text-[13px]" value={r.label} onChange={(e) => patch(i, { label: e.target.value })} aria-label="ชื่อช่วงพัก" />
                            )}
                          </div>
                        </td>
                        <td className="px-2 py-1.5">
                          <Input type="time" className="ui-control-compact h-8 text-[13px]" value={r.start} onChange={(e) => patch(i, { start: e.target.value })} aria-label={`เวลาเริ่มของ${rowName(rows, i)}`} />
                        </td>
                        <td className="px-2 py-1.5">
                          <Input type="time" className="ui-control-compact h-8 text-[13px]" value={r.end} onChange={(e) => patch(i, { end: e.target.value })} aria-label={`เวลาสิ้นสุดของ${rowName(rows, i)}`} />
                        </td>
                        <td className={cn("whitespace-nowrap px-2 py-1.5 text-right tabular-nums", isBreak && "text-warning")}>{formatDuration(toMin(r.end) - toMin(r.start))}</td>
                        <td className="px-1 py-1.5 text-center">
                          <Button variant="ghost" size="icon" aria-label={`ลบ${rowName(rows, i)}`} onClick={() => setRows((prev) => prev.filter((_, idx) => idx !== i))}>
                            <TrashIcon className="h-3.5 w-3.5" />
                          </Button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {error && <p className="text-xs text-destructive">{error}</p>}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button variant="outline" size="sm" onClick={appendTeaching} disabled={teaching.length >= 12}>
                <Plus className="h-3.5 w-3.5" />
                เพิ่มคาบเรียน
              </Button>
              <Button variant="plain" size="sm" onClick={reset}>
                รีเซ็ตเป็นค่าเริ่มต้น
              </Button>
            </div>
          </section>
        </>
      )}

      <Modal
        open={confirmMixed}
        onOpenChange={(o) => !o && setConfirmMixed(false)}
        title="ใช้ตารางนี้กับทุกวัน?"
        description="ตอนนี้แต่ละวันมีเวลาต่างกัน การบันทึกจะทำให้ทุกวันที่เลือกใช้เวลาเดียวกับตารางนี้"
        centered
        footer={
          <div className="flex gap-2">
            <Button variant="outline" className="flex-1" onClick={() => setConfirmMixed(false)}>
              ยกเลิก
            </Button>
            <Button
              className="flex-1"
              disabled={generate.isPending}
              onClick={() => {
                setConfirmMixed(false);
                save(true);
              }}
            >
              บันทึก
            </Button>
          </div>
        }
      >
        {null}
      </Modal>
    </Sheet>
  );
}
