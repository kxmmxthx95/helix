import { useState } from "react";
import { LoadError } from "@/components/LoadError";
import { Select } from "@/components/ui";
import { assess, balance, bangkok, missing, periodAt, rulesAt, type Policy, type Quota, type RequestDays } from "../../shared/leave";
import { historyPeriods, periodLabel } from "@/lib/leaveQuota";
import { cn } from "@/lib/utils";

type History = { data?: RequestDays[]; isError: boolean; refetch: () => unknown };

function tone(days: number | null, limit: number | null) {
  if (days === null || limit === null) return "text-muted-foreground";
  if (days <= 0) return "text-destructive";
  return days <= limit * 0.2 ? "text-warning" : "text-success";
}

function QuotaRow({ quota, showYear = false }: { quota: Quota; showYear?: boolean }) {
  const { type, period, approved, pending, limit, remaining, requested, after } = quota;
  return (
    <div className="min-w-0 space-y-1.5 py-2 text-xs tabular-nums">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm font-medium">
        <span>{type.name}{showYear && ` · ${periodLabel(period)}`}</span>
        <span className={tone(remaining, limit)}>
          {remaining === null ? "ไม่จำกัด" : `เหลือ ${remaining}/${limit} วัน`}
        </span>
      </div>
      {limit !== null && remaining !== null && (
        <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-muted">
          <div className={cn("h-full rounded-full bg-current", tone(remaining, limit))}
            style={{ width: `${limit > 0 ? remaining / limit * 100 : 0}%` }} />
        </div>
      )}
      <p className="text-muted-foreground">อนุมัติแล้ว {approved} วัน · รออนุมัติ {pending} วัน</p>
      {requested > 0 && (
        <p className={cn("font-medium", tone(after, limit))}>
          ขอครั้งนี้ {requested} วัน · {after === null ? "ไม่จำกัด" : after < 0
            ? `เกินสิทธิ์ ${-after} วัน กรุณาปรับช่วงวันที่ลา`
            : `หลังยื่นเหลือ ${after} วัน`}
        </p>
      )}
    </div>
  );
}

function HistoryStatus({ history }: { history: History }) {
  return history.isError ? <LoadError onRetry={() => void history.refetch()} /> :
    <p className="text-sm text-muted-foreground" role="status">กำลังตรวจสอบโควตา…</p>;
}

export function leaveFormQuota(policy: Policy | undefined, dept: string | null, id: string, history: History, start: string, end: string, exempt = false) {
  const result = policy && id && history.data ? assess(policy, dept, id, history.data, start, end, exempt) : null;
  const preview = id && (
    <div aria-live="polite" className="divide-y divide-border rounded-lg border border-border bg-card px-3 py-1">
      {!history.data && <HistoryStatus history={history} />}
      {result?.parts.map(row => (
        <div key={row.from}>
          {result.parts.length > 1 && <p className="pt-2 text-xs text-muted-foreground">{row.from} – {row.to}</p>}
          <QuotaRow quota={row} showYear />
        </div>
      ))}
      {result?.error && !result.error.startsWith("จำนวนวันลาเกิน") && <p role="alert" className="py-2 text-sm text-destructive">{result.error}</p>}
    </div>
  );
  return { blocked: !policy || (!!id && (!result || !!result.error)), preview, days: result?.days ?? 0, threshold: result?.threshold ?? null };
}

export function LeaveQuotaHistory({ policy, dept, history }: { policy?: Policy; dept: string | null; history: History }) {
  const [chosen, setChosen] = useState("");
  const requests = history.data;
  if (!requests) return <HistoryStatus history={history} />;
  if (!policy) return null;
  const periods = historyPeriods(policy, dept, requests);
  const today = bangkok().date;
  const current = periodAt(policy, dept, today);
  const key = periods.has(chosen) ? chosen : current ? periodLabel(current) : "";
  const selected = periods.get(key);
  const types = selected ? [...rulesAt(policy, selected.date).types.values()] : [];
  return (
    <section aria-label="โควตาการลา" className="mb-3 rounded-lg border border-border bg-card px-3 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">โควตาการลา</h3>
        <Select className="w-52" aria-label="ปีโควตาการลา" value={key} onChange={e => setChosen(e.target.value)}>
          {!current && <option value="">ไม่มีรอบปัจจุบัน</option>}
          {[...periods.keys()].reverse().map(label => <option key={label}>{label}</option>)}
        </Select>
      </div>
      {!selected ? <p className="text-sm text-warning">{missing}</p> : (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,17rem),1fr))] gap-x-6">
          {types.map(type => {
            const q = balance(policy, dept, type, requests, selected.period);
            if (!q) return <p key={type.id} className="text-sm text-warning">{type.name} · {missing}</p>;
            if (!type.enabled && !q.approved && !q.pending) return null;
            return <QuotaRow key={type.id} quota={{ ...q, requested: 0, after: q.remaining, from: selected.period.start, to: selected.period.end }} />;
          })}
        </div>
      )}
    </section>
  );
}
