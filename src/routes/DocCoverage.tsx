import { Fragment, useEffect, useMemo, useState } from "react";
import { useAuth } from "@/auth/AuthProvider";
import {
  AlertTriangle,
  AppsIcon,
  BarChartIcon,
  BookIcon,
  CheckmarkCircleIcon,
  ChevronForward,
  DownloadIcon,
  HelpCircleIcon,
  ListIcon,
  MoreIcon,
  Search,
  TimeIcon,
} from "@/components/icons";
import { Sheet } from "@/components/Sheet";
import { useToast } from "@/components/Toast";
import { Button, EmptyState, Field, Input, Pagination, Select, Spinner } from "@/components/ui";
import { useLearningAreas } from "@/hooks/useCurriculum";
import { useAllGradeLevels, useDocCoverage, useSaveDocTargets, type CoverageRow } from "@/hooks/useDocuments";
import { usePagination } from "@/hooks/usePagination";
import { useDepartments, useProfiles } from "@/hooks/useProfiles";
import { profileFullName, type SubjectType } from "@/lib/database.types";
import { coverageCsv, coverageStats, type CoverageStatus } from "@/lib/docCoverage";
import { cn } from "@/lib/utils";

type Filter = "" | CoverageStatus;
type Tone = "accent" | "success" | "warning" | "destructive";

const STATUS: Record<CoverageStatus, { label: string; cls: string; bar: string }> = {
  empty: { label: "ยังไม่บันทึก", cls: "bg-destructive/15 text-destructive", bar: "bg-destructive" },
  partial: { label: "ไม่ครบ", cls: "bg-warning/15 text-warning", bar: "bg-warning" },
  complete: { label: "ครบถ้วน", cls: "bg-success/15 text-success", bar: "bg-success" },
};
const STATUS_LABELS = { empty: STATUS.empty.label, partial: STATUS.partial.label, complete: STATUS.complete.label };

export const SUBJECT_TYPES: { value: SubjectType; label: string }[] = [
  { value: "basic", label: "พื้นฐาน" },
  { value: "additional", label: "เพิ่มเติม" },
  { value: "activity", label: "กิจกรรม" },
];

/** Select value for "ทั้งหมด" — distinct from "" (nothing picked yet) so the select shows the word instead of its placeholder. */
const ALL = "all";

/** Date on the first line, time under it. */
function DateTime({ iso }: { iso: string | undefined }) {
  if (!iso) return <>—</>;
  const d = new Date(iso);
  return (
    <>
      <div>{thDate(iso)}</div>
      <div className="text-[11px] text-muted-foreground">{d.toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" })}</div>
    </>
  );
}

const thDate = (iso: string) =>
  new Date(iso).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "2-digit" });

const TONE: Record<Tone, { bg: string; fg: string; bar: string; ring: string }> = {
  accent: { bg: "bg-accent/10", fg: "text-accent", bar: "bg-accent", ring: "ring-accent" },
  success: { bg: "bg-success/10", fg: "text-success", bar: "bg-success", ring: "ring-success" },
  warning: { bg: "bg-warning/10", fg: "text-warning", bar: "bg-warning", ring: "ring-warning" },
  destructive: { bg: "bg-destructive/10", fg: "text-destructive", bar: "bg-destructive", ring: "ring-destructive" },
};

function StatCard({ tone, icon, label, value, percent, active, onClick }: { tone: Tone; icon: React.ReactNode; label: string; value: number; percent?: number; active: boolean; onClick: () => void }) {
  const t = TONE[tone];
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn("flex items-center gap-3 rounded-2xl p-3 text-left ring-2 transition-shadow", t.bg, active ? t.ring : "ring-transparent hover:ring-border")}
    >
      <span className={cn("flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-background/80", t.fg)}>{icon}</span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs text-muted-foreground">{label}</p>
        <p>
          <span className="font-heading text-2xl font-semibold">{value.toLocaleString("th-TH")}</span>{" "}
          <span className="text-xs text-muted-foreground">รายวิชา</span>
        </p>
        {percent !== undefined && (
          <div className="mt-1 flex items-center gap-2">
            <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-background/80">
              <div className={cn("h-full", t.bar)} style={{ width: `${percent}%` }} />
            </div>
            <span className="w-10 text-right text-[11px] text-muted-foreground">{percent}%</span>
          </div>
        )}
      </div>
    </button>
  );
}

function StatusChip({ status }: { status: CoverageStatus }) {
  const s = STATUS[status];
  return (
    <span className={cn("inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-medium", s.cls)}>
      <span className="h-1.5 w-1.5 rounded-full bg-current" />
      {s.label}
    </span>
  );
}

function ProgressBar({ status, percent }: { status: CoverageStatus; percent: number }) {
  return (
    <div className="flex items-center gap-2">
      <div className="h-2 w-24 overflow-hidden rounded-full bg-muted">
        <div className={cn("h-full", STATUS[status].bar)} style={{ width: `${percent}%` }} />
      </div>
      <span className="w-9 text-right text-[11px] text-muted-foreground">{percent}%</span>
    </div>
  );
}

const ofTarget = (n: number, target: number) => (target ? `${n} / ${target}` : String(n));

/** ติดตามเนื้อหา — per วิชา × ระดับชั้น: เนื้อหาหลัก / เนื้อหาย่อย recorded against the targets, files, and who recorded last. */
export function DocCoverageTab() {
  const { profile: me } = useAuth();
  const toast = useToast();
  const { data: rows = [], isLoading, isError } = useDocCoverage();
  const { data: areas = [] } = useLearningAreas();
  const { data: grades = [] } = useAllGradeLevels();
  const { data: departments = [] } = useDepartments();
  const { data: people = [] } = useProfiles({ search: "", departmentId: "", role: "", active: "" });
  const nameById = new Map(people.map((p) => [p.id, profileFullName(p)]));
  const nameOf = (id: string | null) => (id && nameById.get(id)) || "—";

  const [gradeId, setGradeId] = useState("");
  const [areaId, setAreaId] = useState("");
  const [type, setType] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<Filter>("");
  const [view, setView] = useState<"list" | "grid">("list");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<string | null>(null); // expanded row
  // ⋯ menu: fixed-positioned from the button's rect so the table's overflow-x scroller can't clip it; flips upward near the viewport bottom.
  const [menu, setMenu] = useState<{ key: string; right: number; top?: number; bottom?: number } | null>(null);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [menu]);
  const [targetFor, setTargetFor] = useState<CoverageRow[] | null>(null);
  const [summaryOpen, setSummaryOpen] = useState(false);

  const q = search.trim().toLowerCase();
  // super_admin / director pick a department (none picked = all); everyone else is pinned to their own, and an account with no department sees all.
  const canPickDept = me!.roles.some((r) => r === "super_admin" || r === "director");
  const [deptPick, setDeptPick] = useState("");
  const deptId = canPickDept ? (deptPick === ALL ? "" : deptPick) : (me!.department_id ?? "");
  // Grade options grouped by department (useDepartments order: อนุบาล -> ประถม -> มัธยม), then by level — sort_order alone interleaves departments.
  const deptRank = new Map(departments.map((d, i) => [d.id, i]));
  const gradeOptions = grades
    .filter((g) => !deptId || g.department_id === deptId)
    .sort((a, b) => (deptRank.get(a.department_id) ?? 99) - (deptRank.get(b.department_id) ?? 99) || a.sort_order - b.sort_order);
  const scoped = useMemo(
    () =>
      rows.filter(
        (r) =>
          (!deptId || r.departmentId === deptId) &&
          (!gradeId || gradeId === ALL || r.gradeLevelId === gradeId) &&
          (!areaId || areaId === ALL || r.learningAreaId === areaId) &&
          (!type || type === ALL || r.subjectType === type) &&
          (!q || `${r.code} ${r.nameTh}`.toLowerCase().includes(q)),
      ),
    [rows, deptId, gradeId, areaId, type, q],
  );
  const stats = useMemo(() => new Map(scoped.map((r) => [r.key, coverageStats(r)])), [scoped]);
  const counts = { empty: 0, partial: 0, complete: 0 };
  for (const s of stats.values()) counts[s.status]++;
  const pct = (n: number) => (scoped.length ? Math.round((n / scoped.length) * 1000) / 10 : 0);

  const shown = scoped
    .filter((r) => !filter || stats.get(r.key)!.status === filter)
    .sort((a, b) => a.code.localeCompare(b.code, "th") || a.gradeSort - b.gradeSort);
  const { page, setPage, pageCount, pageRows } = usePagination(shown, [gradeId, areaId, type, search, filter, deptPick]);


  const pageKeys = pageRows.map((r) => r.key);
  const allOnPage = pageKeys.length > 0 && pageKeys.every((k) => selected.has(k));
  const toggle = (keys: string[], on: boolean) =>
    setSelected((prev) => {
      const next = new Set(prev);
      for (const k of keys) on ? next.add(k) : next.delete(k);
      return next;
    });
  const selectedRows = shown.filter((r) => selected.has(r.key));

  function exportCsv() {
    const out = selectedRows.length ? selectedRows : shown;
    const blob = new Blob([coverageCsv(out, nameOf, STATUS_LABELS)], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `doc-coverage-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
    toast(`ส่งออก ${out.length} รายการแล้ว`);
  }

  if (isLoading) return <Spinner />;
  if (isError) return <EmptyState title="โหลดข้อมูลไม่สำเร็จ" description="ลองรีเฟรชหน้านี้อีกครั้ง" icon={AlertTriangle} />;

  const rowMenu = (r: CoverageRow) => (
    <>
      <Button
        size="icon"
        variant="outline"
        aria-label="จัดการ"
        aria-haspopup="menu"
        aria-expanded={menu?.key === r.key}
        onClick={(e) => {
          if (menu?.key === r.key) return setMenu(null);
          const b = e.currentTarget.getBoundingClientRect();
          const right = window.innerWidth - b.right;
          setMenu(b.bottom + 100 > window.innerHeight ? { key: r.key, right, bottom: window.innerHeight - b.top + 4 } : { key: r.key, right, top: b.bottom + 4 });
        }}
      >
        <MoreIcon className="h-3.5 w-3.5" />
      </Button>
      {menu?.key === r.key && (
        <>
          <button type="button" aria-label="ปิดเมนู" className="fixed inset-0 z-30 cursor-default" onClick={() => setMenu(null)} />
          <div
            role="menu"
            style={{ top: menu.top, bottom: menu.bottom, right: menu.right }}
            className="fixed z-40 w-44 overflow-hidden rounded-xl border border-card-border bg-card py-1 text-left text-xs shadow-lg"
          >
            <button
              type="button"
              role="menuitem"
              disabled={r.lessons.length === 0}
              className="block w-full px-3 py-2 text-left hover:bg-muted disabled:opacity-40"
              onClick={() => { setOpen(open === r.key ? null : r.key); setMenu(null); }}
            >
              {open === r.key ? "ซ่อนเนื้อหาหลัก" : "ดูเนื้อหาหลัก"}
            </button>
            <button type="button" role="menuitem" className="block w-full px-3 py-2 text-left hover:bg-muted" onClick={() => { setTargetFor([r]); setMenu(null); }}>
              ตั้งเป้าหมาย
            </button>
          </div>
        </>
      )}
    </>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-56 flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-8" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="ค้นหารหัสวิชา ชื่อวิชา หรือคำสำคัญ..." aria-label="ค้นหา" />
        </div>
        <div className={cn("grid min-w-0 flex-[2] grid-cols-2 gap-3", canPickDept ? "lg:grid-cols-4" : "lg:grid-cols-3")}>
          {canPickDept && (
            <Select aria-label="แผนก" placeholder="เลือกแผนก" value={deptPick} onChange={(e) => { setDeptPick(e.target.value); setGradeId(""); }}>
              <option value={ALL}>ทั้งหมด</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </Select>
          )}
          <Select aria-label="ระดับชั้น" placeholder="เลือกระดับชั้น" value={gradeId} onChange={(e) => setGradeId(e.target.value)}>
            <option value={ALL}>ทั้งหมด</option>
            {gradeOptions.map((g) => (
              <option key={g.id} value={g.id}>{g.name}</option>
            ))}
          </Select>
          <Select aria-label="กลุ่มสาระ" placeholder="เลือกกลุ่มสาระ" value={areaId} onChange={(e) => setAreaId(e.target.value)}>
            <option value={ALL}>ทั้งหมด</option>
            {areas.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </Select>
          <Select aria-label="ประเภทวิชา" placeholder="เลือกประเภทวิชา" value={type} onChange={(e) => setType(e.target.value)}>
            <option value={ALL}>ทั้งหมด</option>
            {SUBJECT_TYPES.map((t) => (
              <option key={t.value} value={t.value}>{t.label}</option>
            ))}
          </Select>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="icon" aria-label="สรุปตามระดับชั้น" onClick={() => setSummaryOpen(true)}>
            <BarChartIcon className="h-3.5 w-3.5" />
          </Button>
          <Button variant="outline" size="icon" aria-label="ส่งออกข้อมูล" disabled={shown.length === 0} onClick={exportCsv}>
            <DownloadIcon className="h-3.5 w-3.5" />
          </Button>
          <div className="flex h-8 rounded-lg border border-card-border bg-card p-0.5">
            {(["list", "grid"] as const).map((v) => (
              <button
                key={v}
                type="button"
                aria-label={v === "grid" ? "มุมมองกริด" : "มุมมองรายการ"}
                aria-pressed={view === v}
                onClick={() => setView(v)}
                className={cn("flex h-full w-8 items-center justify-center rounded-md", view === v ? "bg-foreground text-background" : "text-muted-foreground")}
              >
                {v === "grid" ? <AppsIcon className="h-3.5 w-3.5" /> : <ListIcon className="h-3.5 w-3.5" />}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <StatCard tone="accent" icon={<BookIcon className="h-6 w-6" />} label="ทั้งหมด" value={scoped.length} active={filter === ""} onClick={() => setFilter("")} />
        <StatCard tone="success" icon={<CheckmarkCircleIcon className="h-6 w-6" />} label="ครบถ้วน" value={counts.complete} percent={pct(counts.complete)} active={filter === "complete"} onClick={() => setFilter("complete")} />
        <StatCard tone="warning" icon={<TimeIcon className="h-6 w-6" />} label="ยังไม่ครบ" value={counts.partial} percent={pct(counts.partial)} active={filter === "partial"} onClick={() => setFilter("partial")} />
        <StatCard tone="destructive" icon={<AlertTriangle className="h-6 w-6" />} label="ยังไม่บันทึก" value={counts.empty} percent={pct(counts.empty)} active={filter === "empty"} onClick={() => setFilter("empty")} />
      </div>

      {selected.size > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-card-border bg-muted/50 px-3 py-2 text-xs">
          <span>เลือก {selected.size} รายการ</span>
          <span className="flex gap-2">
            <Button size="sm" variant="outline" onClick={() => setTargetFor(selectedRows)}>ตั้งเป้าหมาย</Button>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>ล้างที่เลือก</Button>
          </span>
        </div>
      )}

      {shown.length === 0 ? (
        <EmptyState title="ไม่พบรายการ" description="วิชาที่อยู่ในหลักสูตรจะแสดงที่นี่" icon={BookIcon} />
      ) : view === "list" ? (
        <div className="overflow-x-auto rounded-xl border border-card-border bg-card">
          <table className="w-full min-w-[64rem] text-xs">
            <thead className="bg-muted/50 text-left text-muted-foreground">
              <tr>
                <th className="w-10 px-3 py-2.5">
                  <input type="checkbox" aria-label="เลือกทั้งหน้า" checked={allOnPage} onChange={(e) => toggle(pageKeys, e.target.checked)} />
                </th>
                <th className="px-3 py-2.5 font-medium">วิชา</th>
                <th className="px-3 py-2.5 font-medium">ระดับชั้น</th>
                <th className="px-3 py-2.5 font-medium">
                  <span className="inline-flex items-center gap-1" title="จำนวนที่บันทึกแล้ว / เป้าหมาย (ตั้งเป้าหมายได้จากเมนูจัดการ)">
                    เนื้อหาหลัก <HelpCircleIcon className="h-3.5 w-3.5" />
                  </span>
                </th>
                <th className="px-3 py-2.5 font-medium">เนื้อหาย่อย</th>
                <th className="px-3 py-2.5 text-right font-medium">ไฟล์</th>
                <th className="px-3 py-2.5 font-medium">อัปโหลดล่าสุด</th>
                <th className="px-3 py-2.5 font-medium">ผู้บันทึกล่าสุด</th>
                <th className="px-3 py-2.5 font-medium">ความคืบหน้า</th>
                <th className="px-3 py-2.5 font-medium">สถานะ</th>
                <th className="px-3 py-2.5 text-right font-medium">จัดการ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {pageRows.map((r) => {
                const s = stats.get(r.key)!;
                const isOpen = open === r.key;
                return (
                  <Fragment key={r.key}>
                    <tr className={cn("hover:bg-muted/40", selected.has(r.key) && "bg-accent/5")}>
                      <td className="px-3 py-2.5">
                        <input type="checkbox" aria-label={`เลือก ${r.code}`} checked={selected.has(r.key)} onChange={(e) => toggle([r.key], e.target.checked)} />
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="text-sm font-medium">{r.code}</div>
                        <div className="text-[11px] text-muted-foreground">{r.nameTh}</div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5">{r.gradeName}</td>
                      <td className="px-3 py-2.5">{ofTarget(s.lessons, r.lessonTarget)}</td>
                      <td className="px-3 py-2.5">{ofTarget(s.topics, r.topicTarget)}</td>
                      <td className="px-3 py-2.5 text-right">{s.files}</td>
                      <td className="whitespace-nowrap px-3 py-2.5"><DateTime iso={s.last?.lastAt} /></td>
                      <td className="px-3 py-2.5">{nameOf(s.last?.lastBy ?? null)}</td>
                      <td className="px-3 py-2.5"><ProgressBar status={s.status} percent={s.progress} /></td>
                      <td className="px-3 py-2.5"><StatusChip status={s.status} /></td>
                      <td className="px-3 py-2.5 text-right">{rowMenu(r)}</td>
                    </tr>
                    {isOpen &&
                      [...r.lessons]
                        .sort((a, b) => a.sortOrder - b.sortOrder)
                        .map((l) => (
                          <tr key={l.id} className="bg-muted/20">
                            <td />
                            <td className="py-2 pl-6 pr-3" colSpan={2}>
                              {l.name}
                              <span className="block text-[11px] text-muted-foreground">ผู้สร้าง: {nameOf(l.createdBy)}</span>
                            </td>
                            <td />
                            <td className="px-3 py-2">{l.topicCount}</td>
                            <td className={cn("px-3 py-2 text-right", l.fileCount === 0 && "text-destructive")}>{l.fileCount}</td>
                            <td className="whitespace-nowrap px-3 py-2"><DateTime iso={l.lastAt} /></td>
                            <td className="px-3 py-2">{nameOf(l.lastBy)}</td>
                            <td />
                            <td className="px-3 py-2 text-[11px] text-destructive">{l.fileCount === 0 ? "ยังไม่มีไฟล์" : ""}</td>
                            <td />
                          </tr>
                        ))}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {pageRows.map((r) => {
            const s = stats.get(r.key)!;
            const isOpen = open === r.key;
            const canOpen = r.lessons.length > 0;
            return (
              <div
                key={r.key}
                onClick={(e) => {
                  // Whole card toggles its เนื้อหาหลัก list; controls inside keep their own behaviour.
                  if (!canOpen || (e.target as HTMLElement).closest("input, button, [role=menu]")) return;
                  setOpen(isOpen ? null : r.key);
                }}
                className={cn(
                  "space-y-3 self-start rounded-xl border border-card-border bg-card p-3",
                  canOpen && "cursor-pointer",
                  selected.has(r.key) && "border-accent",
                )}
              >
                <div className="flex items-start gap-2">
                  <input type="checkbox" className="mt-1" aria-label={`เลือก ${r.code}`} checked={selected.has(r.key)} onChange={(e) => toggle([r.key], e.target.checked)} />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-medium">{r.code} · {r.gradeName}</div>
                    <div className="truncate text-[11px] text-muted-foreground">{r.nameTh}</div>
                  </div>
                  {rowMenu(r)}
                </div>
                <ProgressBar status={s.status} percent={s.progress} />
                <dl className="grid grid-cols-3 gap-2 text-center text-[11px] text-muted-foreground">
                  <div><dt>เนื้อหาหลัก</dt><dd className="text-sm font-medium text-foreground">{ofTarget(s.lessons, r.lessonTarget)}</dd></div>
                  <div><dt>เนื้อหาย่อย</dt><dd className="text-sm font-medium text-foreground">{ofTarget(s.topics, r.topicTarget)}</dd></div>
                  <div><dt>ไฟล์</dt><dd className="text-sm font-medium text-foreground">{s.files}</dd></div>
                </dl>
                <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                  <span className="truncate">{s.last ? `${thDate(s.last.lastAt)} · ${nameOf(s.last.lastBy)}` : "ยังไม่มีการบันทึก"}</span>
                  <StatusChip status={s.status} />
                </div>
                <button
                  type="button"
                  disabled={!canOpen}
                  aria-expanded={isOpen}
                  onClick={() => setOpen(isOpen ? null : r.key)}
                  className="flex w-full items-center justify-between rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-40"
                >
                  {isOpen ? "ซ่อนเนื้อหาหลัก" : `ดูเนื้อหาหลัก (${r.lessons.length})`}
                  <ChevronForward className={cn("h-3 w-3 transition-transform", isOpen && "rotate-90")} />
                </button>
                {isOpen && (
                  <ul className="divide-y divide-border rounded-lg border border-card-border text-xs">
                    {[...r.lessons]
                      .sort((a, b) => a.sortOrder - b.sortOrder)
                      .map((l) => (
                        <li key={l.id} className="space-y-0.5 px-3 py-2">
                          <p className="font-medium text-foreground">{l.name}</p>
                          <p className="text-[11px] text-muted-foreground">
                            ผู้สร้าง: {nameOf(l.createdBy)} · เนื้อหาย่อย {l.topicCount} ·{" "}
                            <span className={cn(l.fileCount === 0 && "text-destructive")}>
                              {l.fileCount === 0 ? "ยังไม่มีไฟล์" : `${l.fileCount} ไฟล์`}
                            </span>
                          </p>
                        </li>
                      ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}

      <Pagination page={page} pageCount={pageCount} onChange={setPage} />

      <TargetSheet rows={targetFor} onClose={() => setTargetFor(null)} onSaved={() => setSelected(new Set())} />
      <GradeSummarySheet open={summaryOpen} onClose={() => setSummaryOpen(false)} rows={scoped} />
    </div>
  );
}

/** Sets the เนื้อหาหลัก / เนื้อหาย่อย targets for one or many (subject x grade) rows. Blank keeps nothing — 0 clears the target. */
function TargetSheet({ rows, onClose, onSaved }: { rows: CoverageRow[] | null; onClose: () => void; onSaved: () => void }) {
  const save = useSaveDocTargets();
  const toast = useToast();
  const [lesson, setLesson] = useState("");
  const [topic, setTopic] = useState("");
  const [seed, setSeed] = useState<CoverageRow[] | null>(null);
  // Re-seed the fields from the row when a single one is opened (render-time reset, no effect needed).
  if (rows !== seed) {
    setSeed(rows);
    setLesson(rows?.length === 1 ? String(rows[0]!.lessonTarget) : "");
    setTopic(rows?.length === 1 ? String(rows[0]!.topicTarget) : "");
  }
  const valid = (v: string) => /^\d+$/.test(v) && Number(v) <= 999;
  const ok = valid(lesson) && valid(topic);

  return (
    <Sheet
      open={rows !== null}
      onOpenChange={(o) => !o && onClose()}
      title="ตั้งเป้าหมายเนื้อหา"
      description={rows?.length === 1 ? `${rows[0]!.code} ${rows[0]!.nameTh} · ${rows[0]!.gradeName}` : `${rows?.length ?? 0} รายวิชาที่เลือก`}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose}>ยกเลิก</Button>
          <Button
            disabled={!ok || save.isPending}
            onClick={() =>
              save.mutate(
                { pairs: rows!.map((r) => ({ subjectId: r.subjectId, gradeLevelId: r.gradeLevelId })), lessonTarget: Number(lesson), topicTarget: Number(topic) },
                {
                  onSuccess: () => { toast("บันทึกเป้าหมายแล้ว"); onSaved(); onClose(); },
                  onError: () => toast("บันทึกไม่สำเร็จ", "error"),
                },
              )
            }
          >
            บันทึก
          </Button>
        </div>
      }
    >
      <div className="space-y-4">
        <Field label="เป้าหมายเนื้อหาหลัก (รายการ)">
          <Input inputMode="numeric" value={lesson} onChange={(e) => setLesson(e.target.value)} placeholder="เช่น 12" />
        </Field>
        <Field label="เป้าหมายเนื้อหาย่อย (รายการ)">
          <Input inputMode="numeric" value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="เช่น 36" />
        </Field>
        <p className="text-[11px] text-muted-foreground">ใส่ 0 เพื่อไม่กำหนดเป้าหมาย — ความคืบหน้าจะคิดจากสัดส่วนเนื้อหาหลักที่มีไฟล์แทน</p>
      </div>
    </Sheet>
  );
}

/** สรุปตามระดับชั้น — roll-up of the currently filtered rows per grade level. */
function GradeSummarySheet({ open, onClose, rows }: { open: boolean; onClose: () => void; rows: CoverageRow[] }) {
  const byGrade = useMemo(() => {
    const m = new Map<string, { name: string; sort: number; subjects: number; complete: number; partial: number; empty: number; lessons: number; files: number; progress: number }>();
    for (const r of rows) {
      const s = coverageStats(r);
      const e = m.get(r.gradeLevelId) ?? { name: r.gradeName, sort: r.gradeSort, subjects: 0, complete: 0, partial: 0, empty: 0, lessons: 0, files: 0, progress: 0 };
      e.subjects++;
      e[s.status]++;
      e.lessons += s.lessons;
      e.files += s.files;
      e.progress += s.progress;
      m.set(r.gradeLevelId, e);
    }
    return [...m.values()].sort((a, b) => a.sort - b.sort);
  }, [rows]);

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()} title="สรุปตามระดับชั้น" description="ตามตัวกรองที่เลือกอยู่">
      {byGrade.length === 0 ? (
        <p className="text-xs text-muted-foreground">ไม่มีข้อมูล</p>
      ) : (
        <ul className="space-y-3">
          {byGrade.map((g) => {
            const avg = Math.round(g.progress / g.subjects);
            return (
              <li key={g.name} className="space-y-2 rounded-xl border border-card-border p-3">
                <div className="flex items-center justify-between text-sm font-medium">
                  <span>{g.name}</span>
                  <span className="text-xs font-normal text-muted-foreground">{g.subjects} รายวิชา</span>
                </div>
                <div className="flex h-2 overflow-hidden rounded-full bg-muted">
                  <div className="bg-success" style={{ width: `${(g.complete / g.subjects) * 100}%` }} />
                  <div className="bg-warning" style={{ width: `${(g.partial / g.subjects) * 100}%` }} />
                  <div className="bg-destructive" style={{ width: `${(g.empty / g.subjects) * 100}%` }} />
                </div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                  <span>ครบถ้วน {g.complete}</span>
                  <span>ไม่ครบ {g.partial}</span>
                  <span>ยังไม่บันทึก {g.empty}</span>
                  <span>เนื้อหาหลัก {g.lessons}</span>
                  <span>ไฟล์ {g.files}</span>
                  <span>ความคืบหน้าเฉลี่ย {avg}%</span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Sheet>
  );
}
