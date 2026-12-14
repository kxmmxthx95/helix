import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { Practice } from "./Practice";

vi.mock("@/auth/AuthProvider", () => ({ useAuth: () => ({ profile: { id: "u", roles: ["student"] }, myStudent: { id: "s" } }) }));
vi.mock("@/lib/supabase", async () => ({
  supabase: (await import("@/lib/db")).createDb({ baseUrl: "https://test.invalid", getToken: async () => "u" }),
}));
vi.mock("@/components/editor/LazyQuestionPromptView", () => ({ preloadQuestionPromptView: () => {}, QuestionPromptView: () => null }));
vi.mock("@/components/editor/QuestionPromptView", () => ({ QuestionPromptView: () => null }));
vi.mock("@/routes/ExamBank", () => ({ QuestionSheet: () => null }));
vi.mock("@/routes/Exams", () => ({ useRoomLabel: () => null }));
vi.mock("@/components/icons", async (original) => {
  const icons = await original<Record<string, unknown>>();
  return Object.fromEntries(Object.entries(icons).map(([k, v]) => [k, typeof v === "function" ? () => null : v]));
});
vi.mock("@/components/Toast", () => ({ useToast: () => vi.fn() }));
vi.mock("@/components/Sheet", () => ({ Sheet: ({ open, children }: { open: boolean; children: ReactNode }) => open && children }));
vi.mock("@/components/Modal", () => ({ Modal: ({ open, footer }: { open: boolean; footer: ReactNode }) => open && footer }));

afterEach(() => vi.unstubAllGlobals());

it.each(["scored", "practice", "closed"])("%s waits for the last edit and displays the confirmed server grade", async (mode) => {
  const scored = mode !== "practice";
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const el = document.createElement("div");
  const root = createRoot(el);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const config = { id: "cfg", set_id: "set", pass_pct: 67, attempts_per_day: 2, used_today: 0 };
  qc.setQueryData(["practice_sets", "home", "s"], {
    subjects: [{ id: "sub", code: "ABC", name_th: "Test" }], sets: [{ id: "set", subject_id: "sub", title: "Draw", practice_draw_count: 1 }],
    score: [config],
  });
  const attempt = { id: "a", set_id: "set", config_id: scored ? "cfg" : null, question_order: ["q"], status: "in_progress", max_score: scored ? 3 : null };
  const calls: string[] = [];
  let release!: () => void;
  const first = new Promise<void>((resolve) => { release = resolve; });
  const ok = (data: unknown) => Response.json({ data, error: null });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const req = JSON.parse(String(init.body));
    if (req.table === "practice_set_questions") return ok(["q", "other"].map((question_id) => ({ question_id, question: { points: 3 } })));
    if (req.table === "practice_attempts" && req.op === "insert") return ok(attempt);
    if (req.table === "practice_attempts" && mode === "closed") {
      calls.push("check");
      return ok({ ...attempt, status: "submitted", score: 1 });
    }
    if (req.table === "practice_attempts") return ok([attempt]);
    if (url.endsWith("/practice_score_start")) return ok(attempt);
    if (url.endsWith("/practice_score_mine")) return ok([{ ...config, used_today: 1, best_pct: 200 / 3 }]);
    if (url.endsWith("/save_practice_answer")) {
      calls.push(req.p_short_answer);
      if (calls.length === 1) await first;
      if (mode !== "scored" && calls.length === 2) return Response.json({ data: null, error: { message: "offline" } });
      return ok({ attempt_id: "a", question_id: "q", short_answer: req.p_short_answer, choice_id: null });
    }
    if (url.endsWith("/submit_practice_attempt")) {
      calls.push("submit");
      return ok({ ...attempt, status: "submitted", score: scored ? 2 : 3, max_score: 3 });
    }
    return ok(req.table === "exam_questions" ? [{ id: "q", question_type: "short_answer", choices: [] }] : []);
  });
  const click = (label: string) => act(async () => {
    const button = [...el.querySelectorAll("button")].filter((b) => b.textContent?.includes(label)).at(-1);
    expect(button, el.textContent ?? "").toBeTruthy();
    button!.click();
  });
  const waitFor = async (selector: string) => {
    for (let i = 0; i < 40 && !el.querySelector(selector); i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    expect(el.querySelector(selector), el.textContent ?? "").toBeTruthy();
  };
  try {
    await act(async () => root.render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={["/practice?subject=sub&lesson=general"]}><Practice /></MemoryRouter></QueryClientProvider>));
    await click("Draw");
    await click(scored ? "เก็บคะแนน" : "ฝึก");
    await waitFor("input");
    const input = el.querySelector("input")!;
    for (const text of ["a", "ab", "abc"]) await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click("ส่งคำตอบ");
    await click("ส่งคำตอบ");
    expect(calls).toEqual(["a"]);
    await act(async () => release());
    if (mode === "closed") {
      await waitFor("dl");
      expect(calls).toEqual(["a", "abc", "check"]);
      expect(el.textContent).toContain("1 / 3 คะแนน");
    } else if (scored) {
      await waitFor("dl");
      expect(calls).toEqual(["a", "abc", "submit"]);
      expect(el.textContent).toContain("2 / 3 คะแนน");
      expect(el.textContent).toContain("66.67%");
      expect(el.textContent).toContain("ยังไม่ผ่านเกณฑ์");
    } else {
      expect(calls).toEqual(["a", "abc"]);
      expect(input.value).toBe("abc");
      await click("ส่งคำตอบ");
      await click("ส่งคำตอบ");
      await waitFor("svg circle");
      expect(calls).toEqual(["a", "abc", "abc", "submit"]);
      expect(el.textContent).toContain("3 / 3 คะแนน");
      expect(el.textContent).toContain("100%");
      expect(el.textContent).toContain("ฝึกครั้งที่ 1");
    }
  } finally {
    await act(async () => root.unmount());
    qc.clear();
  }
});
