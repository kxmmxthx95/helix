import { act } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const results = vi.hoisted(() => ({ rows: [] as unknown[] }));
const submit = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/hooks/useGuidance", () => ({
  useGuidanceResults: () => ({ data: results.rows, isLoading: false, isError: false, refetch: vi.fn() }),
  useSubmitGuidance: () => ({ mutateAsync: submit, isPending: false }),
}));
vi.mock("@/components/Toast", () => ({ useToast: () => vi.fn() }));
// the icon library renders with another copy of React under jsdom: stub every icon
vi.mock("@/components/icons", async (orig) => Object.fromEntries(Object.keys(await orig<object>()).map((k) => [k, () => null])));

import { GuidanceGame } from "./GuidanceGame";

let root: ReturnType<typeof createRoot> | null = null;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
  localStorage.clear();
  results.rows = [];
  submit.mockClear();
});

function mount() {
  const el = document.createElement("div");
  document.body.appendChild(el);
  root = createRoot(el);
  act(() => root!.render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><GuidanceGame studentId="s1" /></MemoryRouter></QueryClientProvider>));
}
const text = () => document.body.textContent ?? "";
const click = (el: Element | null | undefined) => { if (!el) throw new Error("missing element"); act(() => (el as HTMLElement).click()); };
const btn = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(label));

describe("GuidanceGame", () => {
  it("lobby card -> intro -> one question at a time -> submits all 48 answers", async () => {
    mount();
    expect(text()).toContain("แบบทดสอบความสนใจอาชีพ");
    expect(text()).toContain("ยังไม่เคยทำ");
    click(btn("แบบทดสอบความสนใจอาชีพ")); // the card
    expect(text()).toContain("ไม่มีถูกหรือผิด");
    click(btn("เริ่มเลย"));
    expect(text()).toContain("ข้อ 1/48");
    expect((btn("ข้อถัดไป") as HTMLButtonElement).disabled).toBe(true); // must answer first
    for (let i = 0; i < 48; i++) {
      click(document.querySelectorAll("[role=radio]")[3]); // "ชอบ" = 4
      if (i < 47) click(btn("ข้อถัดไป"));
    }
    click(btn("ภาพรวม")); // overview tab: all answered, no unanswered badge
    expect(text()).toContain("ตอบแล้ว 48/48");
    expect(text()).not.toContain("เหลืออีก");
    await act(async () => { click(btn("ส่งคำตอบ")); });
    expect(submit).toHaveBeenCalledWith({ test: "riasec", answers: Array(48).fill(4) });
    expect(localStorage.length).toBe(0); // draft cleared after the server accepted
  });

  it("keeps the draft so reopening continues where the student stopped", () => {
    mount();
    click(btn("แบบทดสอบความสนใจอาชีพ"));
    click(btn("เริ่มเลย"));
    click(document.querySelectorAll("[role=radio]")[0]);
    act(() => root!.unmount());
    document.body.innerHTML = "";
    mount();
    expect(text()).toContain("ทำค้างไว้ 1/48");
    click(btn("แบบทดสอบความสนใจอาชีพ"));
    expect(text()).toContain("ทำต่อ (1/48)");
    click(btn("ทำต่อ"));
    expect(text()).toContain("ข้อ 2/48"); // first unanswered
  });

  it("shows the latest result with its code and a retake button", () => {
    results.rows = [{ id: "r1", student_id: "s1", test: "riasec", code: "SAI", created_at: "2026-12-17T01:00:00Z", score_r: 10, score_i: 20, score_a: 30, score_s: 40, score_e: 12, score_c: 14, answers: "[]" }];
    mount();
    expect(text()).toContain("ผลล่าสุด SAI");
    click(btn("แบบทดสอบความสนใจอาชีพ"));
    expect(document.querySelector('[aria-label="รหัส SAI"]')).not.toBeNull();
    expect(text()).toContain("นักช่วยเหลือและสอน");
    expect(btn("ทำอีกครั้ง")).toBeTruthy();
  });
});
