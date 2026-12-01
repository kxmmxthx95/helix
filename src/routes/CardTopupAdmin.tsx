import { useEffect, useState } from "react";
import { Modal } from "@/components/Modal";
import { useToast } from "@/components/Toast";
import { BarcodeIcon, DesktopIcon, Search } from "@/components/icons";
import { Button, Field, Input, Spinner, Switch } from "@/components/ui";
import {
  useCardSettings,
  useResetCardPin,
  useSaveTerminal,
  useSetTerminalPin,
  useSetPinThreshold,
  useStudentSearch,
  useTerminals,
} from "@/hooks/useCardTopup";
import type { PosTerminal } from "@/lib/database.types";
import { POS_TERMINAL_KEY } from "@/lib/posPin";
import { cn } from "@/lib/utils";

const errMsg = (e: unknown) => (e instanceof Error ? e.message : "บันทึกไม่สำเร็จ");

/** The terminal id this device selected on the sale screen (same key as CardTopupPos). */
function thisDeviceTerminal(): string {
  try {
    return localStorage.getItem(POS_TERMINAL_KEY) ?? "";
  } catch {
    return "";
  }
}

type Form = { id?: string; name: string; active: boolean };

/** เครื่องขาย — terminals (add / rename / on-off) and their sign-in PIN. */
export function TerminalsTab({ onTestScanner, onTestRfid }: { onTestScanner?: () => void; onTestRfid?: () => void } = {}) {
  const toast = useToast();
  const { data: terminals = [], isLoading } = useTerminals();
  const save = useSaveTerminal();
  const [form, setForm] = useState<Form | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"on" | "off" | null>(null);
  const [toggling, setToggling] = useState<string | null>(null);
  const [here, setHere] = useState(thisDeviceTerminal);

  const onCount = terminals.filter((t) => t.active).length;
  const offCount = terminals.length - onCount;
  const q = query.trim().toLowerCase();
  const shown = terminals.filter((t) => {
    if (filter === "on" && !t.active) return false;
    if (filter === "off" && t.active) return false;
    return !q || t.name.toLowerCase().includes(q);
  });
  const canSave = !!form && form.name.trim() !== "" && !save.isPending;


  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!form || !canSave) return;
    try {
      await save.mutateAsync(form.id ? { id: form.id, name: form.name.trim(), active: form.active } : { name: form.name.trim() });
      toast(form.id ? "บันทึกแล้ว" : "เพิ่มเครื่องขายแล้ว");
      setForm(null);
    } catch (err) {
      toast(errMsg(err), "error");
    }
  }

  async function setActive(t: PosTerminal, active: boolean) {
    setToggling(t.id);
    try {
      await save.mutateAsync({ id: t.id, active });
      toast(active ? `เปิดใช้งาน ${t.name}` : `ปิดใช้งาน ${t.name}`);
    } catch (err) {
      toast(errMsg(err), "error");
    } finally {
      setToggling(null);
    }
  }

  const chip = (active: boolean) =>
    cn(
      "tappable flex h-12 shrink-0 items-center rounded-full border px-5 text-lg font-semibold transition-colors",
      active ? "border-foreground bg-foreground text-background" : "border-border bg-card hover:bg-foreground/5",
    );

  return (
    <div className="space-y-8">
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              className="h-14 !pl-12 text-lg"
              placeholder={`ค้นหาชื่อเครื่อง · ${terminals.length} เครื่อง`}
              aria-label="ค้นหาเครื่องขาย"
              autoComplete="off"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <Button className="h-14 px-6 text-lg" onClick={() => setForm({ name: "", active: true })}>
            เพิ่มเครื่องขาย
          </Button>
          {onTestRfid && (
            <Button variant="outline" className="h-14 px-5 text-lg" onClick={onTestRfid}>
              <BarcodeIcon className="mr-2 h-5 w-5" />
              RFID
            </Button>
          )}
          {onTestScanner && (
            <Button variant="outline" className="h-14 px-5 text-lg" onClick={onTestScanner}>
              <BarcodeIcon className="mr-2 h-5 w-5" />
              บาร์โค้ด
            </Button>
          )}
        </div>

        {/* Filter row */}
        <div className="scrollbar-hidden flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="สถานะเครื่องขาย">
          <button type="button" role="tab" aria-selected={filter === null} className={chip(filter === null)} onClick={() => setFilter(null)}>
            ทั้งหมด
          </button>
          {onCount > 0 && (
            <button type="button" role="tab" aria-selected={filter === "on"} className={chip(filter === "on")} onClick={() => setFilter("on")}>
              เปิดใช้งาน ({onCount})
            </button>
          )}
          {offCount > 0 && (
            <button type="button" role="tab" aria-selected={filter === "off"} className={chip(filter === "off")} onClick={() => setFilter("off")}>
              ปิดใช้งาน ({offCount})
            </button>
          )}
        </div>

        {isLoading && <Spinner className="mx-auto size-8" />}
        {!isLoading && terminals.length === 0 && (
          <p className="rounded-2xl border border-dashed border-border px-4 py-12 text-center text-lg text-muted-foreground">ยังไม่มีเครื่องขาย — กด "เพิ่มเครื่องขาย"</p>
        )}
        {!isLoading && terminals.length > 0 && shown.length === 0 && (
          <p className="px-4 py-12 text-center text-lg text-muted-foreground">ไม่พบเครื่องขายที่ตรงกับการค้นหา</p>
        )}

        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {shown.map((t) => (
            <li key={t.id} className="relative flex flex-col overflow-hidden rounded-2xl border border-card-border bg-card">
              <button
                type="button"
                onClick={() => setForm({ id: t.id, name: t.name, active: t.active })}
                aria-label={`แก้ไข ${t.name}`}
                className="tappable flex flex-1 flex-col gap-3 p-4 text-left active:bg-foreground/5"
              >
                <span className={cn("flex h-16 w-16 items-center justify-center rounded-2xl", t.active ? "bg-success text-white" : "bg-muted opacity-50")}>
                  <DesktopIcon className="h-10 w-10" />
                </span>
                <span className="flex flex-col gap-1">
                  <span className={cn("line-clamp-2 text-xl font-semibold leading-snug", !t.active && "text-muted-foreground")}>{t.name}</span>
                  <span className="text-base text-muted-foreground">เพิ่มเมื่อ {new Date(t.created_at).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "numeric" })}</span>
                </span>
                {(t.id === here || !t.active || !t.profile_id) && (
                  <span className="flex flex-wrap gap-2">
                    {t.id === here && <span className="rounded-full bg-foreground px-3 py-1 text-sm font-semibold text-background">เครื่องนี้</span>}
                    {!t.active && <span className="rounded-full bg-destructive px-3 py-1 text-sm font-semibold text-white">ปิดใช้งาน</span>}
                    {!t.profile_id && <span className="rounded-full bg-muted px-3 py-1 text-sm font-semibold text-muted-foreground">ยังไม่ตั้ง PIN · แตะเพื่อตั้ง</span>}
                  </span>
                )}
              </button>
              <div className="flex items-center justify-between gap-2 border-t border-border px-4 py-3">
                <span className={cn("text-base font-semibold", t.active ? "text-success" : "text-muted-foreground")}>{t.active ? "เปิดใช้งาน" : "ปิดใช้งาน"}</span>
                {toggling === t.id ? (
                  <Spinner className="size-6" />
                ) : (
                  <Switch label={`เปิดใช้งาน ${t.name}`} checked={t.active} disabled={save.isPending} onChange={(v) => void setActive(t, v)} />
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>

      <StudentPinAdmin />

      <Modal
        open={!!form}
        onOpenChange={(o) => !o && setForm(null)}
        title={form?.id ? "แก้ไขเครื่องขาย" : "เพิ่มเครื่องขาย"}
        footer={
          <div className="flex gap-3">
            <Button type="button" variant="outline" className="h-14 flex-1 text-lg" onClick={() => setForm(null)}>
              ยกเลิก
            </Button>
            <Button type="submit" form="terminal-form" className="h-14 flex-1 text-lg" disabled={!canSave}>
              {save.isPending ? <Spinner /> : "บันทึก"}
            </Button>
          </div>
        }
      >
        {form && (
          <form id="terminal-form" onSubmit={submit} className="space-y-4">
            <Field label="ชื่อเครื่อง" required>
              <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="เช่น โรงอาหาร 1" />
            </Field>
            {form.id && <Switch label="เปิดใช้งาน" checked={form.active} onChange={(active) => setForm({ ...form, active })} />}
          </form>
        )}
        {form?.id && form.id === here && (
          <Button
            type="button"
            variant="outline"
            className="mt-4 h-14 w-full text-lg"
            onClick={() => {
              try {
                localStorage.removeItem(POS_TERMINAL_KEY);
              } catch {
                /* storage blocked: nothing to clear */
              }
              setHere("");
              toast("เลิกผูกเครื่องนี้แล้ว");
            }}
          >
            เลิกผูกเครื่องนี้กับ {form.name}
          </Button>
        )}
        {form?.id && <TerminalPin terminalId={form.id} hasPin={!!terminals.find((t) => t.id === form.id)?.profile_id} />}
      </Modal>
    </div>
  );
}

/** PIN of the student for big sales: the amount it starts at, and a reset for a forgotten PIN (staff never see or set a PIN). */
function StudentPinAdmin() {
  const toast = useToast();
  const { data: settings } = useCardSettings();
  const setThreshold = useSetPinThreshold();
  const resetPin = useResetCardPin();
  const [text, setText] = useState("");
  useEffect(() => {
    if (settings) setText(String(settings.pin_threshold));
  }, [settings]);
  const value = Number(text);
  const valid = Number.isInteger(value) && value >= 1 && value <= 500;
  const [term, setTerm] = useState("");
  const { data: hits = [] } = useStudentSearch(term);

  return (
    <div className="space-y-4">
      <h2 className="font-ui text-2xl font-semibold">PIN นักเรียน (ยอดสูง)</h2>
      <div className="space-y-3 rounded-2xl border border-card-border bg-card p-4">
        <p className="text-lg text-muted-foreground">ซื้อตั้งแต่ยอดนี้ขึ้นไป ต้องกด PIN ของนักเรียน (เฉพาะนักเรียนที่ตั้ง PIN แล้ว)</p>
        <div className="flex flex-wrap items-center gap-3">
          <Input
            inputMode="numeric"
            className="h-14 w-36 text-lg"
            aria-label="ยอดที่ต้องใช้ PIN (บาท)"
            value={text}
            onChange={(e) => setText(e.target.value.replace(/\D/g, "").slice(0, 3))}
          />
          <span className="text-lg">บาท</span>
          <Button
            className="h-14 px-6 text-lg"
            disabled={!valid || setThreshold.isPending || value === settings?.pin_threshold}
            onClick={() => setThreshold.mutateAsync(value).then(() => toast("บันทึกแล้ว"), (e) => toast(errMsg(e), "error"))}
          >
            บันทึก
          </Button>
          {!valid && text !== "" && <span className="text-base text-destructive">ใส่จำนวนเต็ม 1–500</span>}
        </div>
      </div>

      <div className="space-y-3 rounded-2xl border border-card-border bg-card p-4">
        <p className="text-lg font-semibold">รีเซ็ต PIN นักเรียน</p>
        <p className="text-base text-muted-foreground">ใช้เมื่อนักเรียนลืม PIN หรือ PIN ถูกล็อก — ล้าง PIN แล้วให้นักเรียนหรือผู้ปกครองตั้งใหม่ในพอร์ทัล</p>
        <div className="relative">
          <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" className="h-14 !pl-12 text-lg" placeholder="ค้นหาชื่อหรือรหัสนักเรียน" aria-label="ค้นหานักเรียน" autoComplete="off" value={term} onChange={(e) => setTerm(e.target.value)} />
        </div>
        <ul className="grid gap-2 sm:grid-cols-2">
          {hits.map((h) => (
            <li key={h.id} className="flex items-center justify-between gap-3 rounded-xl border border-card-border p-3 text-lg">
              <span className="min-w-0 truncate">
                <span className="font-semibold">{`${h.prefix ?? ""}${h.first_name} ${h.last_name}`}</span> <span className="text-muted-foreground">{h.student_code}</span>
              </span>
              <Button
                variant="outline"
                className="h-12 shrink-0 px-4 text-base"
                disabled={resetPin.isPending}
                onClick={() => resetPin.mutateAsync(h.id).then(() => toast(`รีเซ็ต PIN ของ ${h.first_name} แล้ว`), (e) => toast(errMsg(e), "error"))}
              >
                รีเซ็ต PIN
              </Button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** Admin sets a terminal's 6-digit sign-in PIN: typed, or random (shown once — it is stored hashed and can't be read back). */
function TerminalPin({ terminalId, hasPin }: { terminalId: string; hasPin: boolean }) {
  const toast = useToast();
  const setPin = useSetTerminalPin();
  const [pin, setPinText] = useState("");
  const [shown, setShown] = useState<string | null>(null);

  async function save(typed?: string) {
    try {
      const r = await setPin.mutateAsync({ terminal_id: terminalId, pin: typed });
      setPinText("");
      setShown(r.pin);
      toast(hasPin ? "เปลี่ยน PIN แล้ว" : "ตั้ง PIN แล้ว");
    } catch (err) {
      toast(errMsg(err), "error");
    }
  }

  return (
    <div className="mt-6 space-y-3 border-t border-border pt-5">
      <p className="text-lg font-semibold">{hasPin ? "เปลี่ยน PIN เข้าเครื่อง" : "ตั้ง PIN เข้าเครื่อง"}</p>
      <div className="flex gap-3">
        <Input
          value={pin}
          onChange={(e) => setPinText(e.target.value.replace(/\D/g, "").slice(0, 6))}
          inputMode="numeric"
          autoComplete="off"
          placeholder="PIN 6 หลัก"
          aria-label="PIN 6 หลัก"
          className="h-14 text-lg tabular-nums"
        />
        <Button type="button" className="h-14 shrink-0 px-5 text-lg" disabled={pin.length !== 6 || setPin.isPending} onClick={() => void save(pin)}>
          ตั้ง PIN
        </Button>
      </div>
      <Button type="button" variant="outline" className="h-14 w-full text-lg" disabled={setPin.isPending} onClick={() => void save()}>
        {setPin.isPending ? <Spinner /> : "สุ่ม PIN ให้"}
      </Button>
      {shown && (
        <p className="rounded-xl bg-muted px-4 py-3 text-center text-lg" role="status">
          PIN ใหม่ <span className="font-mono text-3xl font-semibold tabular-nums tracking-widest">{shown}</span>
          <span className="mt-1 block text-base text-muted-foreground">จดไว้ตอนนี้ — ปิดหน้าต่างแล้วดูอีกไม่ได้</span>
        </p>
      )}
    </div>
  );
}
