import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { LeaveTypesCard } from "./LeaveSettings";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const rpc = vi.fn();
vi.mock("@/lib/supabase", () => ({ supabase: { rpc: (...args: unknown[]) => rpc(...args) } }));
vi.mock("@/components/Toast", () => ({ useToast: () => vi.fn() }));
vi.mock("@/components/Modal", () => ({
  Modal: ({ title, footer }: { title: string; footer: React.ReactNode }) => <div role="dialog">{title}{footer}</div>,
}));
vi.mock("@/components/Sheet", () => ({ Sheet: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
vi.mock("@/hooks/useLeave", () => ({
  useLeavePolicy: (audience: string) => ({ data: { audience, terms: [], events: [], revision: 4, versions: [{
    revision: 0, effective: "0001-01-01", value: { id: "t", name: "ลากิจ", code: "002", enabled: true,
      count: "all", max_days_per_year: 15, requires_attachment_after_days: 3, overrides: {} },
  }] } }),
}));

it("keeps the student tab independent and requires impact confirmation before saving a cycle", async () => {
  const rootEl = document.createElement("div");
  document.body.appendChild(rootEl);
  const root = createRoot(rootEl);
  const client = new QueryClient();
  const button = (text: string) => [...rootEl.querySelectorAll("button")].find(b => b.textContent === text)!;
  await act(async () => root.render(<QueryClientProvider client={client}><LeaveTypesCard /></QueryClientProvider>));
  expect(rootEl.textContent).not.toContain("08:00");
  act(() => button("นักเรียน").click());
  expect(rootEl.textContent).toContain("08:00");
  act(() => button("แก้ไขกฎหลัก").click());
  const cycle = rootEl.querySelector("form select") as HTMLSelectElement;
  act(() => { cycle.value = "fiscal"; cycle.dispatchEvent(new Event("change", { bubbles:true })); });
  rpc.mockResolvedValueOnce({ data: { revision:4, affected:7, changed:5, over:1, pending:2, incomplete:0 } });
  await act(async () => button("ตรวจผลกระทบก่อนบันทึก").click());
  expect(rpc).toHaveBeenCalledWith("leave_policy", expect.objectContaining({action:"preview",audience:"student"}));
  expect(rootEl.textContent).toContain("ยอดคงเหลือเปลี่ยน 5 คน");
  rpc.mockResolvedValueOnce({ data:true });
  await act(async () => button("ยืนยันเปลี่ยนรอบโควตา").click());
  expect(rpc).toHaveBeenLastCalledWith("leave_policy", expect.objectContaining({ action:"save", audience:"student", preview:4, value:expect.objectContaining({cycle:"fiscal"}) }));
  act(() => root.unmount());
  rootEl.remove();
  client.clear();
});

it("lets an admin cancel or confirm deletion for the displayed audience", async () => {
  rpc.mockClear();
  const el = document.createElement("div");
  const root = createRoot(el);
  const client = new QueryClient();
  const click = (selector: string) => el.querySelector<HTMLButtonElement>(selector)!.click();
  act(() => root.render(<QueryClientProvider client={client}><LeaveTypesCard /></QueryClientProvider>));
  act(() => click('[aria-pressed="false"]'));
  act(() => click('[aria-label="ลบ ลากิจ"]'));
  expect(el.querySelector('[role="dialog"]')?.textContent).toContain("ของนักเรียน");
  act(() => click('[role="dialog"] button:first-child'));
  expect(rpc).not.toHaveBeenCalled();
  act(() => click('[aria-label="ลบ ลากิจ"]'));
  rpc.mockResolvedValueOnce({ data:true });
  await act(async () => click('[role="dialog"] button:last-child'));
  expect(rpc).toHaveBeenCalledWith("leave_policy", expect.objectContaining({action:"delete", audience:"student", value:"t", latest:0}));
  expect(el.querySelector('[role="dialog"]')).toBeNull();
  act(() => root.unmount());
  client.clear();
});
