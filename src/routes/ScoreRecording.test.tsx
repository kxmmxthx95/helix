import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { SelectRequest, WriteRequest } from "../../worker/src/api/protocol";
import { ScoreRecording } from "./ScoreRecording";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("@/auth/AuthProvider", () => ({
  useAuth: () => ({ profile: { id: "t", roles: ["teacher"], department_id: "d" } }),
}));
vi.mock("@/lib/supabase", async () => ({
  supabase: (await import("@/lib/db")).createDb({ baseUrl: "https://test.invalid", getToken: async () => "t" }),
}));
vi.mock("@/components/Sheet", () => ({ Sheet: () => null }));
vi.mock("@/components/icons", async (original) => {
  const icons = await original<Record<string, unknown>>();
  return Object.fromEntries(Object.entries(icons).map(([k, v]) => [k, typeof v === "function" ? () => null : v]));
});

const roster = Array.from({ length: 40 }, (_, i) => ({ student_id: String(i), student: { id: String(i), student_code: String(i), first_name: "S", last_name: String(i) } }));
const items = Array.from({ length: 26 }, (_, i) => ({ id: String(i), created_at: "2026-01-01", publish_at: "2026-01-01T00:00:00Z", kind: "collect", max_score: 10 }));
const scores = items.flatMap((item) => roster.map(({ student }) => ({
  id: item.id.padStart(2, "0") + student.id.padStart(2, "0"), score_item_id: item.id, student_id: student.id, score: 10,
})));

afterEach(() => vi.unstubAllGlobals());

it("withholds incomplete grades and printing on a failed second page, then shows all 40 full scores on retry", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const el = document.createElement("div");
  const root = createRoot(el);
  const results: Record<string, unknown> = {
    teaching_assignments: [{ id: "ta", teacher_id: "t", classroom_id: "c", academic_year: 2569, score_collect_pct: 70, score_exam_pct: 30 }],
    student_classroom_enrollments: roster, score_items: items, school_settings: {},
  };
  let rejectPage: (() => void) | undefined;
  const cursors: unknown[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const req = JSON.parse(String(init.body)) as SelectRequest;
    if (req.table !== "student_item_scores") return Response.json({ data: results[req.table] ?? [], error: null });
    const cursor = req.filters.find((f) => f.col === "id" && f.op === "gt")?.val;
    cursors.push(cursor);
    if (cursor && !rejectPage) {
      return new Promise<Response>((resolve) => {
        rejectPage = () => resolve(Response.json({ data: null, error: { message: "offline" } }));
      });
    }
    return Response.json({ data: scores.filter((r) => r.id > String(cursor ?? "")).slice(0, 1000), error: null });
  });

  const waitFor = async (selector: string) => {
    for (let i = 0; i < 50 && !el.querySelector(selector); i++) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    }
    expect(el.querySelector(selector)).toBeTruthy();
  };
  try {
    await act(async () => root.render(<QueryClientProvider client={qc}><ScoreRecording /></QueryClientProvider>));
    await waitFor("tbody tr.cursor-pointer");
    await act(async () => el.querySelector<HTMLElement>("tbody tr")!.click());
    await waitFor('[aria-label="พิมพ์ใบคะแนน"]');
    const print = el.querySelector<HTMLButtonElement>('[aria-label="พิมพ์ใบคะแนน"]')!;
    expect(el.textContent).toContain("กำลังโหลดคะแนน");
    expect(print.disabled).toBe(true);
    expect(el.querySelector("tbody tr")).toBeNull();
    await act(async () => rejectPage!());
    await waitFor('[role="alert"] button');
    expect(print.disabled).toBe(true);
    expect(el.querySelector("tbody tr")).toBeNull();
    expect(qc.getQueryData(["student_item_scores", "ta"])).toBeUndefined();

    await act(async () => el.querySelector<HTMLButtonElement>('[role="alert"] button')!.click());
    await waitFor("tbody tr");
    expect(cursors).toEqual([undefined, scores[999]!.id, undefined, scores[999]!.id]);
    expect(qc.getQueryData(["student_item_scores", "ta"])).toHaveLength(1040);
    expect(print.disabled).toBe(false);
    await act(async () => print.click());
    for (const view of [el, document.querySelector(".print-sheet")!]) {
      const rows = view.querySelectorAll("tbody tr");
      expect(rows).toHaveLength(40);
      for (const row of rows) expect([...row.querySelectorAll("td")].slice(-4).map((c) => c.textContent)).toEqual(["70", "0", "70", "3"]);
    }
  } finally {
    await act(async () => root.unmount());
    qc.clear();
  }
});

it("excludes scheduled work from totals and print until publication, then refreshes ร on the open page", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-14T01:59:00Z"));
  const publishAt = "2026-12-14T09:00:00+07:00";
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const el = document.createElement("div");
  const root = createRoot(el);
  const results: Record<string, unknown> = {
    teaching_assignments: [{ id: "ta", teacher_id: "t", classroom_id: "c", academic_year: 2569, score_collect_pct: 70, score_exam_pct: 30 }],
    student_classroom_enrollments: roster.slice(0, 2),
    score_items: [items[0], { ...items[1], publish_at: publishAt }],
    // Both students scored 10/10 on the first worksheet. One already has a score on the scheduled one.
    student_item_scores: [scores[0], scores[1], { ...scores[40], score: 4 }],
    school_settings: {},
  };
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const { table } = JSON.parse(String(init.body)) as SelectRequest;
    const data = table === "resolved_grade_status" && Date.now() >= Date.parse(publishAt)
      ? [{ student_id: "1", status: "ร", is_manual: false }]
      : results[table] ?? [];
    return Response.json({ data, error: null });
  });
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  const marks = (view: Element) => [...view.querySelectorAll("tbody tr")].map((tr) =>
    [...tr.querySelectorAll("td")].slice(-4).map((c) => c.textContent));
  try {
    await act(async () => root.render(<QueryClientProvider client={qc}><ScoreRecording /></QueryClientProvider>));
    await advance(50);
    await act(async () => el.querySelector<HTMLElement>("tbody tr.cursor-pointer")!.click());
    await advance(50);
    await advance(59_899);
    await act(async () => el.querySelector<HTMLButtonElement>('[aria-label="พิมพ์ใบคะแนน"]')!.click());
    const before = [["70", "0", "70", "3"], ["70", "0", "70", "3"]];
    expect(marks(el)).toEqual(before);
    expect(marks(document.querySelector(".print-sheet")!)).toEqual(before);
    await advance(51);
    const after = [["49", "0", "49", "0"], ["35", "0", "35", "ร"]];
    expect(marks(el)).toEqual(after);
    expect(marks(document.querySelector(".print-sheet")!)).toEqual(after);
  } finally {
    await act(async () => root.unmount());
    qc.clear();
    vi.useRealTimers();
  }
});

it("refreshes manual ร/มส and restores the resolved grade on clear without reopening the gradebook", async () => {
  vi.useFakeTimers();
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const el = document.createElement("div");
  const root = createRoot(el);
  const results: Record<string, unknown> = {
    teaching_assignments: [{ id: "ta", teacher_id: "t", classroom_id: "c", academic_year: 2569, score_collect_pct: 70, score_exam_pct: 30 }],
    student_classroom_enrollments: roster.slice(0, 2),
    score_items: [items[0]], student_item_scores: [scores[0]], school_settings: {},
  };
  const manual = new Map<string, string>();
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    const req = JSON.parse(String(init.body)) as SelectRequest | WriteRequest;
    if (req.table === "student_grade_status" && "op" in req) {
      if (req.op === "upsert") {
        const row = req.values as { student_id: string; status: string };
        manual.set(row.student_id, row.status);
      } else if (req.op === "delete") {
        manual.delete(String(req.filters.find((f) => f.col === "student_id")?.val));
      }
      return Response.json({ data: null, error: null });
    }
    if (req.table === "resolved_grade_status") {
      const data = [...manual].map(([student_id, status]) => ({ student_id, status, is_manual: true }));
      if (!manual.has("1")) data.push({ student_id: "1", status: "ร", is_manual: false });
      return Response.json({ data, error: null });
    }
    return Response.json({ data: results[req.table] ?? [], error: null });
  });
  const click = async (button: HTMLElement) => {
    await act(async () => button.click());
    await act(async () => { await vi.advanceTimersByTimeAsync(20); });
  };
  const dialog = () => el.querySelector<HTMLElement>('[role="dialog"]')!;
  const action = (label: string) => [...dialog().querySelectorAll("button")].find((b) => b.textContent === label)!;
  const grade = (index: number) => el.querySelectorAll<HTMLButtonElement>("tbody tr td:last-child button")[index]!;
  try {
    await act(async () => root.render(<QueryClientProvider client={qc}><ScoreRecording /></QueryClientProvider>));
    await act(async () => { await vi.advanceTimersByTimeAsync(20); });
    await click(el.querySelector<HTMLElement>("tbody tr.cursor-pointer")!);
    await click(grade(0));
    expect(action("ล้าง").disabled).toBe(true);
    await click(action("ร"));
    expect(grade(0).textContent).toBe("ร");
    expect(el.textContent).toContain("ร (ตั้งเอง)");
    expect(action("ล้าง").disabled).toBe(false);
    await click(action("มส"));
    expect(grade(0).textContent).toBe("มส");
    await click(action("ล้าง"));
    expect(grade(0).textContent).toBe("3");
    expect(action("ล้าง").disabled).toBe(true);
    await click(dialog().parentElement!);
    await click(grade(1));
    await click(action("มส"));
    expect(grade(1).textContent).toBe("มส");
    await click(action("ล้าง"));
    expect(grade(1).textContent).toBe("ร");
    expect(el.textContent).toContain("ร (คำนวณอัตโนมัติ)");
    expect(action("ล้าง").disabled).toBe(true);
    await click(dialog().parentElement!);
    await click(el.querySelector<HTMLButtonElement>('[aria-label="พิมพ์ใบคะแนน"]')!);
    expect([...document.querySelectorAll(".print-sheet tbody td:last-child")].map((cell) => cell.textContent)).toEqual(["3", "ร"]);
  } finally {
    await act(async () => root.unmount());
    qc.clear();
    vi.useRealTimers();
  }
});
