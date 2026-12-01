import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const summary = { assignments: 2, moved: 4, dropped_slots: 1, dropped_topics: 1, skipped: 0, covers_cancelled: 0, confirmed_covers_on_removed_slots: 0, teachers: 3 };
const calls: string[] = [];
const idle = { isPending: false, mutate: vi.fn() };
vi.mock("@/components/icons", () => ({ Plus: () => null, CalendarIcon: () => null, ChevronDown: () => null, TrashIcon: () => null, X: () => null, CloseIcon: () => null, ContractIcon: () => null, ExpandIcon: () => null }));
vi.mock("@/components/ConfirmDialog", () => ({ ConfirmDialog: () => null }));
vi.mock("@/components/Toast", () => ({ useToast: () => (m: string) => calls.push(`toast:${m}`) }));
vi.mock("@/hooks/useTimetableVersions", () => ({
  useTimetableVersions: () => ({
    isLoading: false,
    data: [
      { id: "base", department_id: "d", name: "ตารางเดิม", status: "active", effective_from: "0001-01-01" },
      { id: "dr", department_id: "d", name: "เทอม 2 ปรับใหม่", status: "draft", effective_from: null },
    ],
  }),
  useCreateTimetableDraft: () => idle,
  useDeleteTimetableDraft: () => idle,
  useUndoTimetableActivation: () => idle,
  usePreviewTimetableActivation: () => ({ isPending: false, mutate: (v: { versionId: string; from: string }, o: { onSuccess: (s: typeof summary) => void }) => { calls.push(`preview:${v.versionId}:${v.from}`); o.onSuccess(summary); } }),
  useActivateTimetable: () => ({ isPending: false, mutate: (v: { versionId: string; from: string }) => calls.push(`activate:${v.versionId}:${v.from}`) }),
}));
window.matchMedia ??= ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as never;
import { TimetableVersionsSheet } from "@/components/TimetableVersionsSheet";

it("lists the running timetable and the draft; previewing then confirming starts the draft on the chosen date", async () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const opened: string[] = [];
  await act(async () => createRoot(el).render(<TimetableVersionsSheet open onOpenChange={() => {}} departmentId="d" onOpen={(id) => opened.push(id)} />));
  const button = (text: string) => [...document.body.querySelectorAll("button")].find((b) => b.textContent?.includes(text)) as HTMLButtonElement;
  expect(document.body.textContent).toContain("ตารางเดิม");
  expect(document.body.textContent).toContain("ใช้มาตั้งแต่ต้น");
  expect(document.body.textContent).toContain("เทอม 2 ปรับใหม่");

  await act(async () => button("เทอม 2 ปรับใหม่").click()); // the draft row itself toggles the start panel
  expect(button("ยืนยัน")).toBeUndefined(); // nothing to confirm before the preview
  await act(async () => button("ดูผลกระทบ").click());
  expect(calls.find((c) => c.startsWith("preview:dr:"))).toBeTruthy();
  expect(document.body.textContent).toContain("หัวข้อแผนการสอน 1 รายการ");
  await act(async () => button("ยืนยัน").click());
  expect(calls.find((c) => c.startsWith("activate:dr:"))).toBeTruthy();

  await act(async () => button("เปิดแก้ไข").click());
  expect(opened).toEqual(["dr"]);
});
