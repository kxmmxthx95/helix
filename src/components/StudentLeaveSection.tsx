import { useRef, useState } from "react";
import { Button, Field, FormSection, Input, Select, Spinner } from "@/components/ui";
import { useToast } from "@/components/Toast";
import { useLeaveTypes } from "@/hooks/useLeave";
import { cn } from "@/lib/utils";
import type { Student, StudentLeaveStatus } from "@/lib/database.types";
import { LoadError } from "@/components/LoadError";
import { leaveFormQuota, LeaveQuotaHistory } from "@/components/LeaveQuota";
import { typeName } from "@/lib/leaveQuota";
import { chargedDays } from "../../shared/leave";
import {
  useCancelStudentLeaveRequest,
  useRequestStudentLeave,
  useStudentLeaveRequests,
} from "@/hooks/useStudentLeave";

const LEAVE_STATUS_LABEL: Record<StudentLeaveStatus, string> = {
  pending: "รออนุมัติ",
  approved: "อนุมัติแล้ว",
  rejected: "ไม่อนุมัติ",
  cancelled: "ยกเลิกแล้ว",
};

const LEAVE_STATUS_STYLE: Record<StudentLeaveStatus, string> = {
  pending: "bg-warning/15 text-warning",
  approved: "bg-success/15 text-success",
  rejected: "bg-destructive/15 text-destructive",
  cancelled: "bg-muted text-muted-foreground",
};

/** ISO yyyy-mm-dd → "14 ต.ค." (parsed and formatted in UTC so the day never shifts). */
const leaveDate = (iso: string) =>
  new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));

export function StudentLeaveSection({ student, submittedBy, showName = true, onBehalf = false }: { student: Student; submittedBy: string; showName?: boolean; onBehalf?: boolean }) {
  const toast = useToast();
  const history = useStudentLeaveRequests(student.id);
  const { data, isLoading, isError } = history;
  const requests = data ?? [];
  const request = useRequestStudentLeave();
  const cancel = useCancelStudentLeaveRequest();
  const [tab, setTab] = useState<"form" | "history">("form");
  const [leaveTypeId, setLeaveTypeId] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [reason, setReason] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [attempted, setAttempted] = useState(false);
  const { data: types, policy, isError: policyError, refetch } = useLeaveTypes("student", startDate);
  const quota = leaveFormQuota(policy, student.department_id, leaveTypeId, history, startDate, endDate, onBehalf);
  const { days, threshold } = quota;
  const needsAttachment = threshold !== null && days > threshold && !file;
  const err = (bad: boolean, msg: string) => (attempted && bad ? msg : undefined);
  function reset() {
    setLeaveTypeId("");
    setStartDate("");
    setEndDate("");
    setReason("");
    setFile(null);
    setAttempted(false);
  }

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (quota.blocked) return;
    const invalid = [!leaveTypeId, !startDate, !endDate || (!!startDate && endDate < startDate), !reason.trim(), needsAttachment].filter(Boolean).length;
    if (invalid) {
      setAttempted(true);
      toast(`กรอกข้อมูลให้ถูกต้อง (${invalid} ช่อง)`, "error");
      return;
    }
    request.mutate(
      { studentId: student.id, submittedBy, leaveTypeId, startDate, endDate, reason: reason.trim(), file, onBehalf },
      {
        onSuccess: () => {
          toast(onBehalf ? "บันทึกการลาสำเร็จ" : "ส่งคำขอลาสำเร็จ");
          reset();
          setTab("history");
        },
        onError: (err) => toast(err instanceof Error ? err.message : "ส่งคำขอไม่สำเร็จ", "error"),
      },
    );
  }

  return (
    <section className="space-y-3">
      {showName && (
        <h2 className="font-ui text-xs font-medium text-muted-foreground">
          การลาของ {student.first_name} {student.last_name}
        </h2>
      )}

      <div className="flex w-full gap-0 border-b border-border" role="tablist">
        {(
          [
            ["form", "คำร้อง"],
            ["history", "ประวัติการลา"],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={cn(
              "-mb-px inline-flex h-9 min-w-0 flex-1 items-center justify-center border-b-2 px-3 text-sm font-medium transition-colors",
              tab === k ? "border-foreground text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      {policyError && <LoadError onRetry={() => void refetch()} />}
      {tab === "form" && (
        <form className="space-y-4" onSubmit={submit} noValidate>
          <FormSection>
            <Field label="ประเภทการลา" required error={err(!leaveTypeId, "เลือกประเภทการลา")}>
              <Select value={leaveTypeId} onChange={(e) => setLeaveTypeId(e.target.value)} placeholder="เลือกประเภท">
                {types.filter(t => t.enabled || t.id === leaveTypeId).map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="วันเริ่ม" required error={err(!startDate, "เลือกวันเริ่ม")}>
              <Input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} />
            </Field>
            <Field label="วันสิ้นสุด" required error={err(!endDate, "เลือกวันสิ้นสุด") ?? err(!!startDate && !!endDate && endDate < startDate, "ต้องไม่ก่อนวันเริ่ม")}>
              <Input type="date" value={endDate} min={startDate || undefined} onChange={(e) => setEndDate(e.target.value)} />
            </Field>
            <div className="flex min-h-[3.25rem] items-center justify-between gap-4 text-sm leading-5">
              <span>รวม</span>
              <span className="text-muted-foreground">{days > 0 ? `${days} วัน` : "—"}</span>
            </div>
          </FormSection>
          {quota.preview}
          <FormSection>
            <Field label="เหตุผล" required error={err(!reason.trim(), "กรอกเหตุผล")}>
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="เช่น ลาป่วย มีไข้" />
            </Field>
            <div className="flex min-h-[3.25rem] items-center justify-between gap-4 text-sm leading-5">
              <span>
                ไฟล์แนบ
                {threshold !== null ? <span className="text-destructive" aria-hidden> *</span> : null}
              </span>
              <input ref={fileRef} type="file" className="hidden" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
              <button type="button" onClick={() => fileRef.current?.click()} className="min-w-0 truncate text-muted-foreground hover:text-foreground">
                {file ? file.name : "เลือกไฟล์"}
              </button>
            </div>
          </FormSection>
          {threshold !== null ? (
            <p className={cn("px-1 text-xs", attempted && needsAttachment ? "text-destructive" : "text-muted-foreground")}>
              ลาต่อเนื่องเกิน {threshold} วัน ต้องแนบเอกสารประกอบ
            </p>
          ) : null}
          <div className="flex gap-2">
            <Button type="button" variant="outline" className="flex-1" onClick={reset}>
              ยกเลิก
            </Button>
            <Button type="submit" className="flex-1" disabled={request.isPending || quota.blocked}>
              {request.isPending ? <Spinner className="h-3 w-3" /> : onBehalf ? "บันทึกการลา" : "ส่งคำขอ"}
            </Button>
          </div>
        </form>
      )}

      {tab === "history" && (
        <>
          <LeaveQuotaHistory policy={policy} dept={student.department_id} history={history} />
          {!isLoading && !isError && requests.length === 0 && (
            <p className="text-sm text-muted-foreground">ยังไม่มีคำขอลา</p>
          )}
          {requests.length > 0 && (
            <ul className="divide-y divide-border text-sm">
              {requests.map((r) => (
                <li key={r.id} className="space-y-1 py-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">
                      {typeName(policy, r) ?? "ลา"} · {leaveDate(r.start_date)} – {leaveDate(r.end_date)} ({chargedDays(policy, student.department_id, r) ?? "—"} วัน)
                    </span>
                    <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-xs", LEAVE_STATUS_STYLE[r.status])}>
                      {LEAVE_STATUS_LABEL[r.status]}
                    </span>
                  </div>
                  {r.status === "pending" && r.submitted_by === submittedBy && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        if (!confirm("ยกเลิกคำขอลานี้?")) return;
                        cancel.mutate(r.id, {
                          onSuccess: () => toast("ยกเลิกคำขอลาแล้ว"),
                          onError: (err) => toast(err instanceof Error ? err.message : "ยกเลิกไม่สำเร็จ", "error"),
                        });
                      }}
                      disabled={cancel.isPending}
                    >
                      ยกเลิกคำขอ
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
