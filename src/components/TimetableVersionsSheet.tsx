import { useMemo, useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Plus } from "@/components/icons";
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

const thaiDate = (iso: string) => `${Number(iso.slice(8, 10))}/${Number(iso.slice(5, 7))}/${Number(iso.slice(0, 4)) + 543}`;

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

/**
 * Timetable versions of a department: the one in force, the ones set to start, drafts, and the ones that ran before.
 * Make a draft (a copy of today's timetable), open it in the editor, preview what starting it on a date would change, start it, or undo
 * the start until that date. `onOpen(id)` pins the editor to that version ("" = the one in force today).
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

  const running = versionAt(versions, departmentId, today);
  const { scheduled, drafts, past } = useMemo(
    () => ({
      scheduled: versions.filter((v) => v.status === "active" && (v.effective_from as string) > today),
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

  const row = (v: TimetableVersion, note: string, actions: React.ReactNode) => (
    <li key={v.id} className="rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{v.name || "ตารางสอน"}</p>
          <p className="text-xs text-muted-foreground">{note}</p>
        </div>
        {actions}
      </div>
    </li>
  );

  const make = (blank: boolean) =>
    create.mutate(
      { departmentId, name: name.trim(), blank },
      { onSuccess: (id) => { setName(""); toast("สร้างตารางร่างแล้ว"); openEditor(id); }, onError: err },
    );

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="สลับตารางสอน"
      description="เปลี่ยนตารางกลางเทอมโดยไม่กระทบข้อมูลเดิม: สร้างร่าง แก้ในร่าง ดูผลกระทบ แล้วเลือกวันที่เริ่มใช้ ก่อนถึงวันนั้นยกเลิกได้"
      footer={
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            make(false);
          }}
        >
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="ชื่อร่าง เช่น ตารางเทอม 2 ปรับใหม่" aria-label="ชื่อตารางร่าง" />
          <Button type="submit" disabled={create.isPending}>
            <Plus className="h-3.5 w-3.5" />
            สร้างร่างจากตารางที่ใช้อยู่
          </Button>
          <Button type="button" variant="outline" disabled={create.isPending} onClick={() => make(true)}>
            สร้างร่างเปล่า
          </Button>
        </form>
      }
    >
      {isLoading ? (
        <Spinner />
      ) : (
        <div className="space-y-5">
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">ตารางที่ใช้อยู่</h3>
            <ul className="space-y-2">
              {running ? (
                row(
                  running,
                  running.effective_from === "0001-01-01" ? "ใช้มาตั้งแต่ต้น" : `ใช้ตั้งแต่ ${thaiDate(running.effective_from as string)}`,
                  <Button size="sm" variant="outline" onClick={() => openEditor("")}>เปิดดู</Button>,
                )
              ) : (
                <li className="text-sm text-muted-foreground">ยังไม่มีตารางที่ใช้อยู่</li>
              )}
            </ul>
          </section>

          {scheduled.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">ตั้งเวลาเริ่มใช้แล้ว</h3>
              <ul className="space-y-2">
                {scheduled.map((v) =>
                  row(
                    v,
                    `จะเริ่มใช้วันที่ ${thaiDate(v.effective_from as string)} ยกเลิกได้จนถึงก่อนวันนั้น`,
                    <>
                      <Button size="sm" variant="outline" onClick={() => openEditor(v.id)}>เปิดดู</Button>
                      <Button size="sm" variant="outline" onClick={() => setConfirmUndo(v)}>ยกเลิกการสลับ</Button>
                    </>,
                  ),
                )}
              </ul>
            </section>
          )}

          <section className="space-y-2">
            <h3 className="text-sm font-semibold">ตารางร่าง</h3>
            {drafts.length === 0 && <p className="text-sm text-muted-foreground">ยังไม่มีร่าง สร้างจากปุ่มด้านล่าง</p>}
            <ul className="space-y-2">
              {drafts.map((v) => (
                <div key={v.id} className="space-y-2">
                  {row(
                    v,
                    "ร่าง ยังไม่มีผลกับใคร",
                    <>
                      <Button size="sm" onClick={() => openEditor(v.id)}>เปิดแก้ไข</Button>
                      <Button size="sm" variant="outline" onClick={() => startPanel(v)}>เริ่มใช้…</Button>
                      <Button size="sm" variant="outline" aria-label="ลบร่าง" onClick={() => setConfirmDelete(v)}>ลบ</Button>
                    </>,
                  )}
                  {starting === v.id && (
                    <div className="space-y-3 rounded-xl border border-dashed border-border p-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="text-sm" htmlFor={`from-${v.id}`}>เริ่มใช้ตั้งแต่วันที่</label>
                        <Input
                          id={`from-${v.id}`}
                          type="date"
                          className="w-44"
                          min={tomorrow}
                          value={from}
                          onChange={(e) => { setFrom(e.target.value); setShown(null); }}
                        />
                        <Button size="sm" variant="outline" disabled={!from || from < tomorrow || preview.isPending} onClick={() => runPreview(v)}>
                          ดูผลกระทบ
                        </Button>
                      </div>
                      {shown?.versionId === v.id && shown.from === from && (
                        <div className="space-y-3">
                          <ul className="space-y-1 text-sm">
                            {activationLines(shown.summary).map((l) => (
                              <li key={l.text} className={cn("rounded-lg px-2.5 py-1.5", l.warn ? "bg-destructive/10 text-destructive" : "bg-muted/60")}>{l.text}</li>
                            ))}
                          </ul>
                          <Button
                            className="w-full"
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
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </ul>
          </section>

          {past.length > 0 && (
            <section className="space-y-2">
              <h3 className="text-sm font-semibold">ตารางก่อนหน้า</h3>
              <ul className="space-y-2">
                {past.map((v) =>
                  row(
                    v,
                    v.effective_from === "0001-01-01" ? "ใช้มาตั้งแต่ต้นจนถึงตารางถัดไป" : `เริ่ม ${thaiDate(v.effective_from as string)}`,
                    <Button size="sm" variant="outline" onClick={() => openEditor(v.id)}>เปิดดู</Button>,
                  ),
                )}
              </ul>
            </section>
          )}
        </div>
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
