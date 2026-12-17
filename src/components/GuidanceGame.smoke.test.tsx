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

const advance = () => act(() => { vi.advanceTimersByTime(450); });
const face = (v: number) => document.querySelectorAll(".q-choices button")[v - 1];
const key = "helix-guidance-draft:riasec:s1";

afterEach(() => { vi.useRealTimers(); });

describe("GuidanceGame", () => {
  it("unlocks six islands, awards one star per answer and waits for explicit submission", async () => {
    vi.useFakeTimers();
    mount();
    expect(text()).toContain("แบบทดสอบความสนใจอาชีพ");
    expect(document.querySelectorAll(".q-isle:disabled")).toHaveLength(5);
    click(btn("เริ่มผจญภัย"));
    expect(text()).toContain("ไม่มีถูกหรือผิด");
    click(btn("เริ่มเลย"));
    for (let i = 1; i <= 48; i++) {
      expect(text()).toContain(`ข้อ ${i}/48`);
      expect(document.querySelector(".q-dialog img")?.getAttribute("src")).toBe(`/game/riasec/${i}.webp`);
      click(face(4));
      click(face(1)); // ignore double taps while advancing
      advance();
      if (i % 8 === 0 && i < 48) {
        click(btn("เปิดหีบสมบัติ"));
        expect(text()).toContain(`ปลดล็อกเกาะ ${i / 8 + 1}`);
        click(btn("กลับแผนที่"));
        expect(document.querySelectorAll(".q-isle:disabled")).toHaveLength(5 - i / 8);
        click(btn("ผจญภัยต่อ"));
      }
    }
    expect(submit).not.toHaveBeenCalled();
    click(btn("เปิดหีบทอง"));
    submit.mockRejectedValueOnce(new Error("offline"));
    await act(async () => { click(btn("ส่งคำตอบ")); });
    expect(localStorage.getItem(key)).toBeTruthy();
    await act(async () => { click(btn("ส่งคำตอบ")); });
    expect(submit).toHaveBeenCalledWith({ test: "riasec", answers: Array(48).fill(4) });
    expect(localStorage.getItem(key)).toBeNull();
  });

  it("resumes the first gap, supports edits without extra stars and cancels navigation on unmount", () => {
    vi.useFakeTimers();
    mount();
    click(btn("เริ่มผจญภัย"));
    click(btn("เริ่มเลย"));
    click(face(1));
    act(() => root!.unmount());
    document.body.innerHTML = "";
    mount();
    advance();
    click(btn("ผจญภัยต่อ"));
    expect(text()).toContain("ข้อ 2/48");
    click(btn("ข้อก่อนหน้า"));
    click(face(5));
    advance();
    expect(text()).toContain("1/48");
    expect(JSON.parse(localStorage.getItem(key)!)[0]).toBe(5);
    click(btn("เล่นต่อ"));
    expect(text()).toContain("ข้อ 2/48");
  });

  it("allows reviewing a full draft before sending", () => {
    localStorage.setItem(key, JSON.stringify(Array(48).fill(2)));
    mount();
    click(document.querySelector(".q-isle"));
    click(document.querySelector('[aria-label="ไปข้อ 1 ตอบแล้ว"]'));
    expect(face(2)?.getAttribute("aria-pressed")).toBe("true");
    click(btn("แผนที่เกาะ"));
    click(btn("ไปยังหีบทอง"));
    expect(btn("เปิดหีบทอง")).toBeTruthy();
    expect(submit).not.toHaveBeenCalled();
  });

  it("shows the latest result with its character and a retake button", () => {
    results.rows = [{ id: "r1", test: "riasec", code: "SAI", created_at: "2026-12-17T01:00:00Z", score_r: 10, score_i: 20, score_a: 30, score_s: 40, score_e: 12, score_c: 14 }];
    mount();
    click(btn("ดูผลล่าสุด"));
    expect(document.querySelector('[aria-label="รหัส SAI"]')).not.toBeNull();
    expect(document.querySelector(".q-hero img")?.getAttribute("src")).toBe("/game/riasec/s.webp");
    expect(text()).toContain("นักช่วยเหลือและสอน");
    click(btn("ทำอีกครั้ง"));
    expect(btn("เริ่มเลย")).toBeTruthy();
  });
});
