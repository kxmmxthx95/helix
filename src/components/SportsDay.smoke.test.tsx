import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("@/lib/supabase", () => ({ supabase: {} }));
// react-ionicons ships its own React copy, which cannot render inside this test environment.
vi.mock("@/components/icons", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const Icon = () => null;
  return Object.fromEntries(Object.entries(actual).map(([k, v]) => [k, k === "FILLED_ICON" ? new Map() : typeof v === "function" ? Icon : v]));
});
import { SportsAthletesTab } from "@/components/SportsAthletesTab";
import { NO_FILTER } from "@/components/SportsBalance";
import { SportsColorsTab } from "@/components/SportsColorsTab";
import { SportsStudentsTab } from "@/components/SportsStudentsTab";
import { SportsEventsTab } from "@/components/SportsEventsTab";
import { SportsPrintSheet } from "@/components/SportsPrint";
import { ToastProvider } from "@/components/Toast";
import type { SportsDayData, SportsRosterStudent } from "@/hooks/useSportsDay";
import type { GradeLevel, SportsDay } from "@/lib/database.types";

const day: SportsDay = { id: "d", department_id: "x", academic_year: 2569, name: "กีฬาสี 69", event_date: null, created_at: "" };
const grades = [{ id: "g1", code: "M1" }] as unknown as GradeLevel[];
const students: SportsRosterStudent[] = [
  { id: "s1", prefix: "เด็กชาย", classroomId: "c", gradeLevelId: "g1", code: "001", name: "เด็กชายสมชาย ใจดี", avatar: null, room: "ม.1/1", gradeCode: "M1", roomOrder: [1, "1"] },
  { id: "s2", prefix: "เด็กหญิง", classroomId: "c", gradeLevelId: "g1", code: "002", name: "เด็กหญิงสมหญิง ใจงาม", avatar: null, room: "ม.1/1", gradeCode: "M1", roomOrder: [1, "1"] },
];
const data: SportsDayData = {
  colors: [{ id: "red", sports_day_id: "d", name: "แดง", hex: "#ff0000", created_at: "" }],
  members: [{ sports_day_id: "d", student_id: "s1", color_id: "red", created_at: "" }],
  events: [{ id: "e", sports_day_id: "d", name: "วิ่ง 100 ม. หญิง", gender: "female", kind: "individual", team_size: null, quota: 2, created_at: "", gradeLevelIds: ["g1"] }],
  athletes: [{ id: "a", event_id: "e", student_id: "s1", team_no: 1, created_at: "" }],
};

// jsdom has no matchMedia (Sheet asks for it).
Object.defineProperty(window, "matchMedia", { configurable: true, value: (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false }) });

async function render(ui: React.ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => createRoot(host).render(<QueryClientProvider client={new QueryClient()}><ToastProvider>{ui}</ToastProvider></QueryClientProvider>));
  return host;
}

it("renders the three tabs and the print sheet from one dataset", async () => {
  const picks: unknown[] = [];
  const colors = await render(<SportsColorsTab day={day} data={data} students={students} onPick={(f) => picks.push(f)} />);
  expect(colors.textContent).toContain("แดง");
  expect(colors.textContent).toContain("สุ่มกระจายที่เหลือ (1)"); // s2 has no color
  expect(colors.querySelector('[role="img"]')?.getAttribute("aria-label")).toContain("แดง 1"); // the balance bar
  expect(colors.textContent).toContain("ม.1/1"); // the room grid uses the room label, not the bare room number
  expect(colors.textContent).not.toContain("เด็กชายสมชาย"); // students are not listed on this tab
  await act(async () => colors.querySelector<HTMLButtonElement>('button[aria-label="ดูรายชื่อแดง"]')!.click());
  expect(picks).toEqual([{ room: "", color: "red" }]);

  const list = await render(<SportsStudentsTab day={day} data={data} students={students} filter={NO_FILTER} onFilter={() => {}} />);
  expect(list.textContent).not.toContain("เด็กชายสมชาย"); // hidden until a filter is chosen
  expect(list.textContent).toContain("เลือกระดับชั้น ห้อง หรือสี");
  expect([...list.querySelector<HTMLSelectElement>('select[aria-label="ระดับชั้น"]')!.options].map((o) => o.textContent)).toEqual(["ทุกระดับชั้น", "ม.1"]);
  const filtered = await render(<SportsStudentsTab day={day} data={data} students={students} filter={{ ...NO_FILTER, color: "none" }} onFilter={() => {}} />);
  expect(filtered.textContent).toContain("เด็กหญิงสมหญิง"); // s2 has no color
  expect(filtered.textContent).not.toContain("เด็กชายสมชาย");
  const events = await render(<SportsEventsTab day={day} data={data} grades={grades} students={students} onOpen={() => {}} />);
  expect(events.textContent).toContain("วิ่ง 100 ม. หญิง");
  expect(events.textContent).toContain("2 คน");
  await act(async () => events.querySelector<HTMLButtonElement>('button[aria-label="มุมมองตาราง"]')!.click());
  expect(events.querySelector("table")?.textContent).toContain("โควตาต่อสี"); // the table view lists the same events
  expect(events.querySelector("table")?.textContent).toContain("วิ่ง 100 ม. หญิง");
  const athletes = await render(<SportsAthletesTab data={data} students={students} grades={grades} eventId="e" onEvent={() => {}} />);
  expect(athletes.querySelector('[role="tab"]')?.textContent).toContain("แดง"); // one tab per color
  expect(athletes.querySelector('[role="tab"]')?.textContent).toContain("1/2");
  expect(athletes.textContent).toContain("ว่าง"); // one open seat is drawn
  expect(athletes.textContent).toContain("รายการสำหรับหญิง"); // a boy entered in a women's event warns but is allowed
  await render(<SportsPrintSheet mode="athletes" day={day} data={data} students={students} grades={grades} onDone={() => {}} />);
  expect(document.body.textContent).toContain("รายชื่อนักกีฬา วิ่ง 100 ม. หญิง");
  await render(<SportsPrintSheet mode="colors" day={day} data={data} students={students} grades={grades} onDone={() => {}} />);
  expect(document.body.textContent).toContain("รายชื่อนักเรียน แดง");
});
