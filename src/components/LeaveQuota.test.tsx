import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { bangkokYearMonth } from "@/lib/utils";
import { assess, balance, periods, type Policy, type RequestDays as QuotaRequest, type Category } from "../../shared/leave";
import { LeaveQuotaHistory } from "./LeaveQuota";
import { NewLeaveSheet } from "@/routes/NewLeaveSheet";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const type: Category = { id: "sick", name: "ลาป่วย", code: "S", max_days_per_year: 10, requires_attachment_after_days: null, count: "all", enabled: true, overrides: {} };
const unlimited = { ...type, id: "other", name: "ลาอื่น", max_days_per_year: null };
const policy: Policy = { audience: "staff", revision: 0, events: [], terms: [],
  versions: [type,unlimited].map(value => ({ effective: "0001-01-01", value, revision: 0 })) };
const request = (status: QuotaRequest["status"], start_date: string, end_date = start_date, leave_type_id = "sick") =>
  ({ status, start_date, end_date, leave_type_id });
const history = { data: [request("approved", "2028-01-01", "2028-01-07"), request("pending", "2028-01-08")], isError: false, refetch: vi.fn() };
const mutate = vi.fn();
vi.mock("@/components/Toast", () => ({ useToast: () => vi.fn() }));
vi.mock("@/components/Sheet", () => ({ Sheet: ({ children, footer }: { children: React.ReactNode; footer: React.ReactNode }) => <>{children}{footer}</> }));
vi.mock("@/hooks/useLeave", () => ({
  useLeaveTypes: () => ({ data: [type, unlimited], policy }),
  useMyLeaveRequests: () => history,
  useRequestLeave: () => ({ mutate, isPending: false }),
}));

it("counts only active days of the selected type and splits both existing and proposed leave by year", () => {
  const rows = assess(policy, null, type.id, [
    ...history.data, request("approved", "2027-12-31", "2028-01-01"),
    request("cancelled", "2028-03-01"), request("rejected", "2028-03-02"), request("approved", "2028-03-03", "2028-03-04", "other"),
  ], "2028-12-30", "2029-01-01");
  expect(rows.parts).toMatchObject([
    { period: { year: 2028 }, approved: 8, pending: 1, remaining: 1, requested: 2, after: -1 },
    { period: { year: 2029 }, approved: 0, pending: 0, remaining: 10, requested: 1, after: 9 },
  ]);
  expect(balance(policy, null, unlimited, [request("approved", "2028-02-28", "2028-03-01", "other")], periods(policy, null, "calendar", 2028)!)).toMatchObject({ approved: 3, remaining: null });
});

function select(el: HTMLSelectElement, value: string) {
  act(() => { el.value = value; el.dispatchEvent(new Event("change", { bubbles: true })); });
}

it("shows the Bangkok year in BE and switches between past and future balances", () => {
  const el = document.createElement("div");
  const root = createRoot(el);
  const { year } = bangkokYearMonth();
  const data = [request("approved", `${year-2}-01-01`)];
  act(() => root.render(<LeaveQuotaHistory policy={policy} dept={null} history={{ ...history, data }} />));
  const years = el.querySelector("select")!;
  expect(years.selectedOptions[0]?.textContent).toBe(`ปีปฏิทิน พ.ศ. ${year + 543}`);
  select(years, `ปีปฏิทิน พ.ศ. ${year + 541}`);
  expect(el.textContent).toContain("เหลือ 9/10 วัน");
  expect(el.textContent).toContain("ไม่จำกัด");
  select(years, `ปีปฏิทิน พ.ศ. ${year + 544}`);
  expect(el.textContent).toContain("เหลือ 10/10 วัน");
  act(() => root.unmount());
});

it("warns at 20%, blocks over-quota submission and re-enables at the exact limit", () => {
  const el = document.createElement("div");
  const root = createRoot(el);
  act(() => root.render(<NewLeaveSheet profileId="owner" open onOpenChange={vi.fn()} />));
  select(el.querySelector("select")!, type.id);
  const dates = el.querySelectorAll<HTMLInputElement>('input[type="date"]');
  const setDate = (i: number, value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(dates[i], value);
    dates[i]!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  setDate(0, "2028-04-01");
  expect(el.querySelector(".text-warning")?.textContent).toContain("เหลือ 2/10");
  setDate(1, "2028-04-03");
  const submit = el.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(submit.disabled).toBe(true);
  expect(el.textContent).toContain("เกินสิทธิ์ 1 วัน");
  act(() => { el.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true })); });
  expect(mutate).not.toHaveBeenCalled();
  setDate(1, "2028-04-02");
  expect(submit.disabled).toBe(false);
  expect(el.textContent).toContain("หลังยื่นเหลือ 0 วัน");
  act(() => root.unmount());
});
