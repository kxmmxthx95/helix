import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("react-dom", async (orig) => ({ ...(await orig<typeof import("react-dom")>()), createPortal: (node: unknown) => node }));
vi.mock("@/components/icons", () => ({ PrintIcon: () => null }));
import { ScoreSheetPrint } from "./ScoreSheetPrint";

it("prints the full marks in the column heads, one numbered row per student with the grade, and the teacher's signature line", async () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  await act(async () => {
    createRoot(el).render(
      <ScoreSheetPrint
        info={{ subject: "ค31102 คณิตศาสตร์พื้นฐาน", room: "ม.4/1", year: 2569, term: 1, teacher: "สมชาย ใจดี", collectMax: 70, examMax: 30 }}
        rows={[
          { code: "14895", name: "ปลายฟ้า คำคง", collect: 0, exam: 4.5, total: 4.5, grade: "มส" },
          { code: "14996", name: "จิรานันท์ บุญศิรินำ", collect: 38.5, exam: 10.5, total: 49, grade: "0" },
        ]}
        onDone={() => {}}
      />,
    );
  });
  const text = el.textContent ?? "";
  expect(text).toContain("ใบคะแนน ค31102 คณิตศาสตร์พื้นฐาน");
  expect(text).toContain("เก็บ (70)");
  expect(text).toContain("รวม (100)");
  expect(el.querySelectorAll("tbody tr")).toHaveLength(2);
  expect(el.querySelectorAll("tbody tr")[1]?.textContent).toBe("214996จิรานันท์ บุญศิรินำ38.510.5490");
  expect(text).toContain("( สมชาย ใจดี )");
});
