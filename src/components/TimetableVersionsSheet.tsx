import { useMemo, useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { CalendarIcon, ChevronDown, Plus, TrashIcon } from "@/components/icons";
import { Collapse } from "@/components/Collapse";
import { Sheet } from "@/components/Sheet";
import { useToast } from "@/components/Toast";
import { Button, Input, Spinner } from "@/components/ui";
import {
  useActivateTimetable,
  useCreateTimetableDraft,
  useDeleteTimetableDraft,
  usePreviewTimetableActivation,
  useTimetableVersions,
  useUndoTimetableActivation,
} from "@/hooks/useTimetableVersions";
import type { TimetableActivationSummary, TimetableVersion } from "@/lib/database.types";
import { addDays } from "@/lib/planGrid";
import { versionAt } from "@/lib/timetableVersion";
import { cn, todayIso } from "@/lib/utils";

export const thaiDate = (iso: string) => `${Number(iso.slice(8, 10))}/${Number(iso.slice(5, 7))}/${Number(iso.slice(0, 4)) + 543}`;

/** The lines of a preview, worst first: what the manager must look at before saying yes. */
export function activationLines(x: TimetableActivationSummary): { text: string; warn?: boolean }[] {
  const out: { text: string; warn?: boolean }[] = [];
  if (x.dropped_topics > 0) out.push({ text: `หัวข้อแผนการสอน ${x.dropped_topics} รายการ (${x.dropped_slots} คาบ) ไม่มีคาบรองรับในตารางใหม่ จะถูกตัดออกและแจ้งครู`, warn: true });
  if (x.confirmed_covers_on_removed_slots > 0) out.push({ text: `มีการเช็คชื่อแทนที่ยืนยันแล้ว ${x.confirmed_covers_on_removed_slots} รายการ ที่คาบนั้นไม่มีในตารางใหม่ ต้องจัดการเอง`, warn: true });
  if (x.skipped > 0) out.push({ text: `ข้ามแผนการสอนของ ${x.skipped} วิชา เพราะภาคเรียนถูกล็อกหรือยังไม่ตั้งวันที่`, warn: true });
  out.push({ text: x.moved > 0 ? `แผนการสอนเลื่อน ${x.moved} คาบ (${x.assignments} วิชาที่มีแผนล่วงหน้า)` : "ไม่มีแผนการสอนที่ต้องเลื่อน" });
  out.push({ text: x.covers_cancelled > 0 ? `ยกเลิกการเช็คชื่อแทนที่รออยู่ ${x.covers_cancelled} รายการ และแจ้งผู้เกี่ยวข้อง` : "ไม่มีการเช็คชื่อแทนที่ต้องยกเลิก" });
  out.push({ text: `แจ้งครู ${x.teachers} คน` });
  return out;
}


/** whole days from today to an ISO date (Bangkok dates are plain YYYY-MM-DD, so UTC maths is exact) */
const daysUntil = (iso: string, today: string) => Math.round((Date.parse(iso) - Date.parse(today)) / 86_400_000);

/** A section heading: label left, count right. */
const Heading = ({ children, count }: { children: React.ReactNode; count?: number }) => (
  <h3 className="mb-2 flex items-baseline justify-between px-1 text-[13px] font-medium text-muted-foreground">
    <span>{children}</span>
    {count != null && <span className="tabular-nums">{count}</span>}
  </h3>
);

/** Status as colour AND a word (DESIGN.md): green dot "ใช้อยู่", blue "ตั้งเวลาแล้ว", grey "ร่าง". */
const Status = ({ tone, children }: { tone: "success" | "accent" | "muted"; children: React.ReactNode }) => (
  <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium", tone === "success" && "text-success", tone === "accent" && "text-accent", tone === "muted" && "text-muted-foreground")}>
    <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-current" />
    {children}
  </span>
);

/**
 * Timetable versions of a department, read top to bottom as a story: what runs now, what is queued to take over, drafts being prepared,
 * then history. Make a draft (a copy of today's timetable, or blank), open it in the editor, preview what starting it on a date would
 * change, start it, or undo the start until that date. `onOpen(id)` pins the editor to that version ("" = the one in force today).
 */
export function TimetableVersionsSheet({
  open,
  onOpenChange,
  departmentId,
  onOpen,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  departmentId: string;
  onOpen: (versionId: string) => void;
}) {
  const toast = useToast();
  const { data: versions = [], isLoading } = useTimetableVersions(departmentId);
  const create = useCreateTimetableDraft();
  const remove = useDeleteTimetableDraft();
  const preview = usePreviewTimetableActivation();
  const activate = useActivateTimetable();
  const undo = useUndoTimetableActivation();
  const today = todayIso();
  const tomorrow = addDays(today, 1);

  const [name, setName] = useState("");
  const [starting, setStarting] = useState<string | null>(null); // the draft whose "start from" panel is open
  const [from, setFrom] = useState(tomorrow);
  const [shown, setShown] = useState<{ versionId: string; from: string; summary: TimetableActivationSummary } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<TimetableVersion | null>(null);
  const [confirmUndo, setConfirmUndo] = useState<TimetableVersion | null>(null);
  const [showPast, setShowPast] = useState(false);

  const running = versionAt(versions, departmentId, today);
  const { scheduled, drafts, past } = useMemo(
    () => ({
      scheduled: versions.filter((v) => v.status === "active" && (v.effective_from as string) > today).sort((a, b) => (a.effective_from as string).localeCompare(b.effective_from as string)),
      drafts: versions.filter((v) => v.status === "draft"),
      past: versions.filter((v) => v.status === "active" && (v.effective_from as string) <= today && v.id !== running?.id).sort((a, b) => (b.effective_from as string).localeCompare(a.effective_from as string)),
    }),
    [versions, today, running?.id],
  );
  const err = (e: Error) => toast(e.message, "error");
  const openEditor = (id: string) => {
    onOpen(id);
    onOpenChange(false);
  };
  const startPanel = (v: TimetableVersion) => {
    setStarting(starting === v.id ? null : v.id);
    setShown(null);
    setFrom(tomorrow);
  };
  const runPreview = (v: TimetableVersion) => preview.mutate({ versionId: v.id, from }, { onSuccess: (summary) => setShown({ versionId: v.id, from, summary }), onError: err });
  const make = (blank: boolean) =>
    create.mutate(
      { departmentId, name: name.trim(), blank },
      { onSuccess: (id) => { setName(""); toast("สร้างตารางร่างแล้ว"); openEditor(id); }, onError: err },
    );

  /** a plain row inside a grouped list: name + note left, actions right */
  const line = (v: TimetableVersion, note: string, actions: React.ReactNode) => (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3.5 py-3">
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{v.name || "ตารางสอน"}</p>
        <p className="text-xs text-muted-foreground">{note}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">{actions}</div>
    </div>
  );

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="สลับตารางสอน"
      description="เปลี่ยนตารางกลางเทอมโดยไม่กระทบข้อมูลเดิม: สร้างร่าง แก้ในร่าง ดูผลกระทบ แล้วเลือกวันที่เริ่มใช้ ก่อนถึงวันนั้นยกเลิกได้"
      bodyClassName="space-y-6"
      footer={
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            make(!running);
          }}
        >
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="ชื่อร่าง เช่น ตารางเทอม 2 ปรับใหม่" aria-label="ชื่อตารางร่าง" />
          <div className={cn("grid gap-2", running && "grid-cols-2")}>
            {running && (
              <Button type="submit" disabled={create.isPending}>
                <Plus className="h-3.5 w-3.5" />
                สร้างร่างจากตารางที่ใช้อยู่
              </Button>
            )}
            <Button type={running ? "button" : "submit"} variant={running ? "outline" : "default"} disabled={create.isPending} onClick={running ? () => make(true) : undefined}>
              {!running && <Plus className="h-3.5 w-3.5" />}
              สร้างร่างเปล่า
            </Button>
          </div>
        </form>
      }
    >
      {isLoading ? (
        <Spinner />
      ) : (
        <>
          {/* NOW: the timetable in force */}
          <section>
            <Heading>กำลังใช้</Heading>
            {running ? (
              <div className="rounded-xl bg-card shadow-card">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3.5">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <Status tone="success">ใช้อยู่</Status>
                    <p className="truncate text-[17px] font-semibold leading-snug">{running.name || "ตารางสอน"}</p>
                    <p className="text-xs text-muted-foreground">{running.effective_from === "0001-01-01" ? "ใช้มาตั้งแต่ต้น" : `ใช้ตั้งแต่ ${thaiDate(running.effective_from as string)}`}</p>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => openEditor("")}>เปิดดู</Button>
                </div>
              </div>
            ) : (
              <p className="rounded-xl border border-dashed border-border px-3.5 py-3 text-sm text-muted-foreground">ยังไม่มีตารางที่ใช้อยู่ สร้างร่างแล้วตั้งวันเริ่มใช้ได้เลย</p>
            )}
          </section>

          {/* NEXT: switches already set */}
          {scheduled.length > 0 && (
            <section>
              <Heading count={scheduled.length}>ตั้งเวลาเริ่มใช้แล้ว</Heading>
              <ul className="space-y-2">
                {scheduled.map((v) => {
                  const days = daysUntil(v.effective_from as string, today);
                  return (
                    <li key={v.id} className="rounded-xl bg-accent-soft p-3.5">
                      <div className="flex items-start gap-3">
                        <CalendarIcon className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-semibold">{v.name || "ตารางสอน"}</p>
                          <p className="text-sm">
                            เริ่มใช้ <span className="font-medium tabular-nums">{thaiDate(v.effective_from as string)}</span>
                            <span className="text-muted-foreground"> · อีก <span className="tabular-nums">{days}</span> วัน</span>
                          </p>
                          <p className="mt-0.5 text-xs text-muted-foreground">ยกเลิกได้จนถึงก่อนวันนั้น</p>
                        </div>
                      </div>
                      <div className="mt-3 flex gap-2">
                        <Button size="sm" variant="outline" className="flex-1" onClick={() => openEditor(v.id)}>เปิดดู</Button>
                        <Button size="sm" variant="outline" className="flex-1" onClick={() => setConfirmUndo(v)}>ยกเลิกการสลับ</Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {/* DRAFTS */}
          <section>
            <Heading count={drafts.length}>ตารางร่าง</Heading>
            {drafts.length === 0 ? (
              <div className="rounded-xl border border-dashed border-border px-4 py-5 text-center">
                <p className="text-sm font-medium">ยังไม่มีร่าง</p>
                <p className="mx-auto mt-1 max-w-[18rem] text-xs text-muted-foreground">สร้างร่างด้านล่าง แก้ในร่างได้อิสระ ยังไม่มีผลกับใครจนกว่าจะตั้งวันเริ่มใช้</p>
              </div>
            ) : (
              <ul className="divide-y divide-border overflow-hidden rounded-xl bg-muted">
                {drafts.map((v) => (
                  <li key={v.id}>
                    <div className="px-3.5 pb-3 pt-3.5">
                      <div className="flex items-start gap-3">
                        <button
                          type="button"
                          aria-expanded={starting === v.id}
                          onClick={() => startPanel(v)}
                          className="flex min-w-0 flex-1 items-start gap-2 rounded-lg text-left"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[15px] font-semibold leading-tight">{v.name || "ตารางสอน"}</span>
                            <span className="mt-0.5 block text-xs text-muted-foreground">ร่าง · ยังไม่มีผลกับใคร</span>
                          </span>
                          <ChevronDown className={cn("mt-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform", starting === v.id && "rotate-180")} />
                        </button>
                        <Button size="icon" variant="ghost" aria-label="ลบร่าง" className="-mr-1.5 -mt-1 text-destructive" onClick={() => setConfirmDelete(v)}>
                          <TrashIcon className="h-4 w-4" />
                        </Button>
                      </div>
                      <Button className="mt-3 h-10 w-full" onClick={() => openEditor(v.id)}>เปิดแก้ไข</Button>
                    </div>
                    <Collapse open={starting === v.id}>
                      <div className="border-t border-border bg-card px-3.5 py-4">
                        <ol className="relative space-y-5 before:absolute before:bottom-2 before:left-[0.6rem] before:top-2 before:w-px before:bg-border">
                          <li className="relative pl-8">
                            <span aria-hidden className="absolute left-0 top-0 flex h-5 w-5 items-center justify-center rounded-full bg-accent text-[11px] font-semibold tabular-nums text-accent-foreground">1</span>
                            <label className="block text-sm font-medium" htmlFor={`from-${v.id}`}>เลือกวันที่เริ่มใช้</label>
                            <div className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-2">
                              <Input id={`from-${v.id}`} type="date" min={tomorrow} value={from} onChange={(e) => { setFrom(e.target.value); setShown(null); }} />
                              <Button variant="outline" disabled={!from || from < tomorrow || preview.isPending} onClick={() => runPreview(v)}>
                                ดูผลกระทบ
                              </Button>
                            </div>
                          </li>
                          {shown?.versionId === v.id && shown.from === from && (
                            <li className="relative pl-8">
                              <span aria-hidden className="absolute left-0 top-0 flex h-5 w-5 items-center justify-center rounded-full bg-accent text-[11px] font-semibold tabular-nums text-accent-foreground">2</span>
                              <p className="text-sm font-medium">ตรวจผลกระทบ</p>
                              <ul className="mt-2 space-y-1.5">
                                {activationLines(shown.summary).map((l) => (
                                  <li key={l.text} className={cn("rounded-xl px-3 py-2 text-[13px] leading-snug", l.warn ? "bg-destructive/10 text-destructive" : "bg-muted text-foreground")}>
                                    {l.text}
                                  </li>
                                ))}
                              </ul>
                            </li>
                          )}
                        </ol>
                        {shown?.versionId === v.id && shown.from === from && (
                          <Button
                            variant="accent"
                            className="mt-5 h-11 w-full"
                            disabled={activate.isPending}
                            onClick={() =>
                              activate.mutate(
                                { versionId: v.id, from },
                                { onSuccess: () => { toast(`ตั้งตารางใหม่เริ่มใช้วันที่ ${thaiDate(from)} แล้ว`); setStarting(null); setShown(null); }, onError: err },
                              )
                            }
                          >
                            ยืนยัน เริ่มใช้ตารางนี้ตั้งแต่ {thaiDate(from)}
                          </Button>
                        )}
                      </div>
                    </Collapse>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* HISTORY: folded away, it is rarely needed */}
          {past.length > 0 && (
            <section>
              <button
                type="button"
                aria-expanded={showPast}
                onClick={() => setShowPast((v) => !v)}
                className="mb-2 flex w-full items-center justify-between rounded-lg px-1 text-[13px] font-medium text-muted-foreground hover:text-foreground"
              >
                <span>ตารางก่อนหน้า</span>
                <span className="flex items-center gap-1 tabular-nums">
                  {past.length}
                  <ChevronDown className={cn("h-3.5 w-3.5 transition-transform motion-reduce:transition-none", showPast && "rotate-180")} />
                </span>
              </button>
              <Collapse open={showPast}>
                <ul className="divide-y divide-border overflow-hidden rounded-xl bg-muted">
                  {past.map((v) => (
                    <li key={v.id}>
                      {line(
                        v,
                        v.effective_from === "0001-01-01" ? "ใช้มาตั้งแต่ต้นจนถึงตารางถัดไป" : `เริ่ม ${thaiDate(v.effective_from as string)}`,
                        <Button size="sm" variant="outline" onClick={() => openEditor(v.id)}>เปิดดู</Button>,
                      )}
                    </li>
                  ))}
                </ul>
              </Collapse>
            </section>
          )}
        </>
      )}

      <ConfirmDialog
        open={!!confirmDelete}
        title="ลบตารางร่างนี้?"
        description="ตารางร่างและคาบที่จัดไว้ในร่างจะหายไป ตารางที่ใช้อยู่ไม่เปลี่ยน"
        confirmLabel="ลบร่าง"
        pending={remove.isPending}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => confirmDelete && remove.mutate(confirmDelete.id, { onSuccess: () => { setConfirmDelete(null); toast("ลบร่างแล้ว"); }, onError: (e) => { setConfirmDelete(null); err(e); } })}
      />
      <ConfirmDialog
        open={!!confirmUndo}
        title="ยกเลิกการสลับตาราง?"
        description="แผนการสอนและการเช็คชื่อแทนที่ถูกเลื่อนหรือยกเลิกจะกลับมาเหมือนเดิม ตารางนี้กลับเป็นร่าง และแจ้งครู"
        confirmLabel="ยกเลิกการสลับ"
        pending={undo.isPending}
        onCancel={() => setConfirmUndo(null)}
        onConfirm={() => confirmUndo && undo.mutate(confirmUndo.id, { onSuccess: () => { setConfirmUndo(null); toast("ยกเลิกการสลับแล้ว"); }, onError: (e) => { setConfirmUndo(null); err(e); } })}
      />
    </Sheet>
  );
}
