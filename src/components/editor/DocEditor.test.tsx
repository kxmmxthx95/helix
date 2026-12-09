import type { Value } from "platejs";
import { createPlateEditor } from "platejs/react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.mock("@/components/icons", () => Object.fromEntries(["BoldIcon", "FormulaIcon", "HighlightIcon", "ImageIcon", "ItalicIcon", "ListIcon", "UnderlineIcon"].map((k) => [k, () => null]))); // react-ionicons render legacy elements under vitest
// katex ships CSS that node cannot import: stand-in equation plugins (equations are not under test here).
vi.mock("@platejs/math/react", async () => { const { createPlatePlugin } = await import("platejs/react"); return { EquationPlugin: createPlatePlugin({ key: "equation" }), InlineEquationPlugin: createPlatePlugin({ key: "inline_equation" }) }; });
vi.mock("@platejs/math", () => ({ insertInlineEquation: () => {} }));
vi.mock("./EquationElement", () => ({ EquationElement: () => null }));
vi.mock("./FormulaDrawer", () => ({ FormulaDrawer: () => null })); // mathlive needs a real browser
globalThis.ResizeObserver ??= class { observe() {} disconnect() {} unobserve() {} } as never;
import { DocView, type DocFrame } from "./DocEditor";
import { docPlugins } from "./docPlugins";

const frame: DocFrame = { font: "Sarabun", accent: "#1d4ed8", school: "โรงเรียน", title: "วิชา › บท", note: "" };
const doc: Value = [
  { type: "h1", children: [{ text: "หัวเรื่อง" }] },
  { type: "p", align: "center", children: [{ text: "กลาง", fontSize: "20pt", color: "#dc2626" }] },
  { type: "p", indent: 1, listStyleType: "decimal", children: [{ text: "ข้อหนึ่ง" }] },
  { type: "p", indent: 1, listStyleType: "decimal", listStart: 2, children: [{ text: "ข้อสอง" }] },
  { type: "page_break", children: [{ text: "" }] },
  { type: "table", children: [{ type: "tr", children: [{ type: "td", colSpan: 2, children: [{ type: "p", children: [{ text: "รวม" }] }] }] }] },
  { type: "img", url: "https://x.test/a.jpg", width: 50, children: [{ text: "" }] },
];

const byText = (root: HTMLElement, text: string) => Array.from(root.querySelectorAll<HTMLElement>("*")).find((e) => e.childElementCount === 0 && e.textContent === text);

it("renders every node kind of a teaching document read-only", async () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  await act(async () => createRoot(el).render(<DocView value={doc} frame={frame} />));
  expect(el.querySelector("h1")?.textContent).toBe("หัวเรื่อง");
  expect(Array.from(el.querySelectorAll("ol")).map((o) => o.getAttribute("start"))).toEqual([null, "2"]);
  expect(byText(el, "กลาง")?.closest("[style*='20pt']")).toBeTruthy();
  expect(byText(el, "กลาง")?.closest("[data-slate-node=element]")?.getAttribute("style")).toContain("center");
  expect(byText(el, "รวม")?.closest("td")?.getAttribute("colspan")).toBe("2");
  expect(el.querySelector("[data-page-break]")).toBeTruthy();
  expect(el.querySelector("img")?.parentElement?.style.width).toBe("50%");
  expect(el.textContent).toContain("วิชา › บท");
});

it("keeps the Word-like formatting when HTML is pasted", () => {
  const editor = createPlateEditor({ plugins: docPlugins(), value: [{ type: "p", children: [{ text: "" }] }] });
  editor.tf.select([0, 0]);
  const html = '<h2>หัว</h2><p style="text-align:center"><b>หนา</b></p><table><tr><td>ก</td><td>ข</td></tr></table>';
  editor.tf.insertData({ types: ["text/html"], files: [], getData: (t: string) => (t === "text/html" ? html : "") } as unknown as DataTransfer); // jsdom has no DataTransfer
  const out = JSON.stringify(editor.children);
  expect(out).toContain('"type":"h2"');
  expect(out).toContain('"bold":true');
  expect(out).toContain('"align":"center"');
  expect(out).toContain('"type":"table"');
});
