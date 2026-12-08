import type { DocSlotKind } from "@/lib/database.types";

// Teaching-document page templates (migration 0018). A page is a 12x16 grid; slots are boxes on it.
export const GRID_COLS = 12;
export const GRID_ROWS = 16;

export type Box = { col: number; row: number; w: number; h: number };
export type SlotDraft = Box & { kind: DocSlotKind; starter_text?: string | null };

export const inGrid = (b: Box) => b.col >= 0 && b.row >= 0 && b.w >= 1 && b.h >= 1 && b.col + b.w <= GRID_COLS && b.row + b.h <= GRID_ROWS;
export const overlaps = (a: Box, b: Box) => a.col < b.col + b.w && b.col < a.col + a.w && a.row < b.row + b.h && b.row < a.row + a.h;
/** True when `box` fits the page and touches none of `others`. */
export const canPlace = (box: Box, others: Box[]) => inGrid(box) && !others.some((o) => overlaps(box, o));

/** Starter set a head can add to a learning area in one click (the DB holds no defaults, so this is the single source). */
export const DEFAULT_TEMPLATES: { name: string; slots: SlotDraft[] }[] = [
  { name: "ปกบท", slots: [{ kind: "content", col: 0, row: 5, w: 12, h: 3 }, { kind: "image", col: 1, row: 9, w: 10, h: 6 }] },
  { name: "เนื้อหาเต็มหน้า", slots: [{ kind: "content", col: 0, row: 0, w: 12, h: 16 }] },
  { name: "ข้อความซ้าย รูปขวา", slots: [{ kind: "content", col: 0, row: 0, w: 7, h: 16 }, { kind: "image", col: 7, row: 0, w: 5, h: 10 }] },
  { name: "แบบฝึกหัด", slots: [{ kind: "content", col: 0, row: 0, w: 12, h: 3 }, { kind: "content", col: 0, row: 3, w: 12, h: 13 }] },
  { name: "สรุปท้ายบท", slots: [{ kind: "content", col: 0, row: 0, w: 12, h: 4 }, { kind: "content", col: 0, row: 4, w: 12, h: 12 }] },
];

type SlotBounds = [col: number, row: number, width: number, height: number];

function pageLayout(name: string, images: SlotBounds[], text: SlotBounds[]) {
  const slots = (kind: DocSlotKind, bounds: SlotBounds[]): SlotDraft[] =>
    bounds.map(([col, row, w, h]) => ({ kind, col, row, w, h }));
  return { name, slots: [...slots("image", images), ...slots("content", text)] };
}

export const MATH_TEMPLATES = [
  {
    name: "โจทย์แสดงวิธีทำ (สมการ)",
    slots: [
      { kind: "content", col: 0, row: 0, w: 12, h: 5, starter_text: "1. จงหาค่า x จากสมการ 3x + 7 = 25 และตรวจคำตอบโดยแทนค่า x ในสมการเดิม" },
      { kind: "content", col: 0, row: 6, w: 12, h: 7, starter_text: "วิธีทำ" },
      { kind: "content", col: 0, row: 14, w: 12, h: 2, starter_text: "ตอบ x = __________" },
    ],
  },
  {
    name: "แบบฝึกหัดข้อสั้น 4 ข้อ (จำนวน)",
    slots: [
      { kind: "content", col: 0, row: 0, w: 12, h: 2, starter_text: "จงหาคำตอบของแต่ละข้อ" },
      { kind: "content", col: 0, row: 3, w: 6, h: 6, starter_text: "1. 36 + 48 = __________" },
      { kind: "content", col: 6, row: 3, w: 6, h: 6, starter_text: "2. 125 − 67 = __________" },
      { kind: "content", col: 0, row: 10, w: 6, h: 6, starter_text: "3. 7 × 12 = __________" },
      { kind: "content", col: 6, row: 10, w: 6, h: 6, starter_text: "4. 96 ÷ 8 = __________" },
    ],
  },
  {
    name: "โจทย์เรขาคณิตพร้อมช่องรูป (พื้นที่)",
    slots: [
      { kind: "content", col: 0, row: 0, w: 7, h: 8, starter_text: "1. รูปสามเหลี่ยมมีฐานยาว 12 ซม. และสูง 7 ซม. จงหาพื้นที่ของรูปสามเหลี่ยม" },
      { kind: "image", col: 7, row: 0, w: 5, h: 8 },
      { kind: "content", col: 0, row: 9, w: 12, h: 7, starter_text: "วิธีทำ\nตอบ __________ ตารางเซนติเมตร" },
    ],
  },
  {
    name: "โจทย์อ่านข้อมูล (จำนวนหนังสือ)",
    slots: [
      { kind: "content", col: 0, row: 0, w: 12, h: 3, starter_text: "จำนวนหนังสือที่นักเรียนยืมจากห้องสมุดในแต่ละวัน" },
      { kind: "content", col: 0, row: 4, w: 12, h: 5, starter_text: "วันจันทร์ 18 เล่ม\nวันอังคาร 24 เล่ม\nวันพุธ 15 เล่ม" },
      { kind: "content", col: 0, row: 10, w: 12, h: 6, starter_text: "1. ทั้ง 3 วันมีการยืมหนังสือรวมกี่เล่ม\n2. วันอังคารยืมมากกว่าวันพุธกี่เล่ม" },
    ],
  },
] satisfies { name: string; slots: SlotDraft[] }[];

/** Plain text -> the stored rich-text body: one paragraph per line. */
export const textBlock = (text: string) => JSON.stringify(text.split("\n").map((line) => ({ type: "p", children: [{ text: line }] })));

/** Content slots in reading order (top to bottom, left to right): what "ช่อง 1, ช่อง 2…" mean in an imported file. */
export const contentSlots = <S extends Box & { kind: DocSlotKind }>(slots: S[]) =>
  slots.filter((s) => s.kind === "content").sort((a, b) => a.row - b.row || a.col - b.col);

/** Fill a new page with editable rich-text paragraphs from its content slots. */
export function starterBlocks(slots: (SlotDraft & { id: string })[]): Record<string, string> {
  return Object.fromEntries(slots.flatMap(({ id, kind, starter_text }) => (kind === "content" && starter_text ? [[id, textBlock(starter_text)]] : [])));
}

type ImportTemplate = { id: string; name: string; slots: (Box & { id: string; kind: DocSlotKind })[] };

/** One imported row (`template` + `s1`, `s2`… = text of the template's content slots in reading order) -> a page, or why it is not one. */
export function resolveDocRow(row: Record<string, string>, byName: Map<string, ImportTemplate>): { template_id: string; blocks: Record<string, string> } | { issue: string } {
  const tpl = byName.get(row.template!.trim().toLowerCase());
  if (!tpl) return { issue: `ไม่พบเทมเพลต "${row.template}"` };
  const slots = contentSlots(tpl.slots);
  const blocks: Record<string, string> = {};
  for (const [key, text] of Object.entries(row)) {
    const n = /^s(\d+)$/.exec(key)?.[1];
    if (!n || !text) continue;
    const slot = slots[Number(n) - 1];
    if (!slot) return { issue: `เทมเพลต "${tpl.name}" มีช่องข้อความ ${slots.length} ช่อง แต่มีข้อความในช่อง ${n}` };
    blocks[slot.id] = textBlock(text);
  }
  return { template_id: tpl.id, blocks };
}

// Layouts follow the reference in reading order, fitted to the existing page grid.
export const GALLERY_TEMPLATES = [
  pageLayout("ปกภาพใหญ่ ชื่อด้านล่าง", [[0,0,12,11]], [[1,11,10,2],[8,13,3,3]]),
  pageLayout("ภาพใหญ่คู่และภาพย่อยสามช่อง", [[0,4,3,4],[0,8,3,4],[0,12,3,4],[3,0,9,8],[3,8,9,8]], [[0,0,3,4]]),
  pageLayout("บทความสลับภาพบนขวาและล่างซ้าย", [[7,0,5,7],[0,11,7,5]], [[0,0,7,11],[7,7,5,9]]),
  pageLayout("คำเกริ่นและภาพใหญ่ด้านล่าง", [[0,0,4,5],[0,5,12,11]], [[4,0,8,5]]),
  pageLayout("บทความสองคอลัมน์ ภาพแทรกขวา", [[7,8,5,4]], [[0,0,12,3],[0,3,7,13],[7,3,5,5],[7,12,5,4]]),
  pageLayout("บทความสองคอลัมน์ มีภาพเปิดเรื่อง", [[0,0,5,4],[7,11,5,5]], [[5,0,7,4],[0,4,12,3],[0,7,7,9],[7,7,5,4]]),
  pageLayout("ภาพย่อด้านบนและภาพคู่ด้านซ้าย", [[8,0,4,4],[0,6,5,5],[0,11,5,5]], [[0,0,8,4],[5,6,7,10]]),
  pageLayout("ภาพใหญ่คู่และคำบรรยายท้ายคอลัมน์", [[0,0,3,4],[0,4,3,4],[0,8,3,4],[3,0,9,8],[3,8,9,8]], [[0,12,3,4]]),
  pageLayout("หัวเรื่อง ภาพกว้าง และบทความ", [[0,3,12,7]], [[0,0,12,3],[0,10,12,6]]),
  pageLayout("ภาพสองคอลัมน์ต่างระดับ", [[0,0,6,10],[6,0,6,6]], [[0,10,6,6],[6,6,6,10]]),
  pageLayout("หัวเรื่อง ภาพกว้าง และภาพคู่ท้ายหน้า", [[0,3,12,7],[0,10,4,4],[4,10,8,6]], [[0,0,12,3],[0,14,4,2]]),
  pageLayout("ภาพกว้างพร้อมคำบรรยายและภาพคู่", [[0,0,12,8],[0,10,8,6],[8,10,4,4]], [[0,8,12,2],[8,14,4,2]]),
  pageLayout("หัวเรื่องบนภาพใหญ่ ภาพเล็กซ้าย", [[0,3,12,7],[0,10,6,3],[0,13,6,3]], [[0,0,12,3],[6,10,6,6]]),
  pageLayout("ภาพใหญ่ด้านบน ภาพเล็กขวา", [[0,0,12,10],[6,10,6,3],[6,13,6,3]], [[0,10,6,6]]),
  pageLayout("หัวเรื่องและสามภาพสลับข้อความ", [[0,3,6,7],[6,3,6,5],[6,10,6,6]], [[0,0,12,3],[0,10,6,6],[6,8,6,2]]),
  pageLayout("ภาพตั้งสามช่องพร้อมคำบรรยาย", [[0,0,6,6],[0,8,6,6],[6,0,6,10]], [[0,6,6,2],[0,14,6,2],[6,10,6,6]]),
  pageLayout("หัวเรื่องและภาพสี่ช่องต่างขนาด", [[0,3,7,7],[7,3,5,5],[0,10,4,4],[4,10,8,6]], [[0,0,12,3],[7,8,5,2],[0,14,4,2]]),
  pageLayout("ภาพสี่ช่องและคำเกริ่นมุมซ้าย", [[0,4,5,6],[5,0,7,8],[0,10,8,6],[8,10,4,4]], [[0,0,5,4],[5,8,7,2],[8,14,4,2]]),
  pageLayout("หัวเรื่องบนภาพใหญ่ ภาพย่อยสามช่องซ้าย", [[0,3,12,6],[0,9,6,2],[0,11,6,2],[0,13,6,3]], [[0,0,12,3],[6,9,6,7]]),
  pageLayout("ภาพใหญ่และบทความท้ายหน้า", [[0,0,12,10]], [[0,10,12,6]]),
  pageLayout("ภาพใหญ่และภาพย่อยสามช่องขวา", [[0,0,12,10],[6,10,6,2],[6,12,6,2],[6,14,6,2]], [[0,10,6,6]]),
  pageLayout("ภาพสี่ช่องพร้อมคำบรรยาย", [[0,3,6,5],[6,3,6,5],[0,9,6,5],[6,9,6,5]], [[0,0,12,3],[0,8,6,1],[6,8,6,1],[0,14,6,2],[6,14,6,2]]),
  pageLayout("ภาพสี่ช่องสูงสลับกัน", [[0,0,6,7],[6,0,6,5],[0,9,6,5],[6,7,6,7]], [[0,7,6,2],[6,5,6,2],[0,14,6,2],[6,14,6,2]]),
  pageLayout("หัวเรื่องและตารางภาพ 2 × 3", [[0,3,6,4],[6,3,6,4],[0,7,6,3],[6,7,6,3],[0,10,6,4],[6,10,6,4]], [[0,0,12,3],[0,14,6,2],[6,14,6,2]]),
  pageLayout("ภาพหกช่องต่างขนาดพร้อมคำบรรยาย", [[0,0,6,6],[0,6,6,4],[0,10,6,4],[6,0,6,4],[6,4,6,4],[6,8,6,6]], [[0,14,6,2],[6,14,6,2]]),
  pageLayout("หัวเรื่องและตารางภาพ 3 × 3", [[0,3,4,3],[4,3,4,3],[8,3,4,3],[0,6,4,3],[4,6,4,3],[8,6,4,3],[0,9,4,4],[4,9,4,4],[8,9,4,4]], [[0,0,12,3],[0,13,12,3]]),
  pageLayout("ตารางภาพ 3 × 3 พร้อมคำอธิบาย", [[0,3,4,3],[4,3,4,3],[8,3,4,3],[0,6,4,3],[4,6,4,3],[8,6,4,3],[0,9,4,4],[4,9,4,4],[8,9,4,4]], [[0,13,12,3]]),
  pageLayout("ปกหัวเรื่อง ภาพใหญ่ และคำโปรย", [[0,4,12,6]], [[0,0,12,4],[1,10,10,6]]),
  pageLayout("ภาพเต็มช่วงบนและคำโปรย", [[0,0,12,10]], [[1,10,10,6]]),
  pageLayout("หัวเรื่องและภาพสองขนาดพร้อมคำอธิบาย", [[0,3,12,7],[0,10,7,6]], [[0,0,12,3],[7,10,5,6]]),
  pageLayout("ภาพกว้างและภาพย่อยขวาล่าง", [[0,0,12,10],[5,10,7,6]], [[0,10,5,6]]),
];

/** First free top-left spot (reading order) for a w x h box, or null when the page has no room. */
export function findSpot(others: Box[], w: number, h: number): Box | null {
  for (let row = 0; row + h <= GRID_ROWS; row++) for (let col = 0; col + w <= GRID_COLS; col++) if (canPlace({ col, row, w, h }, others)) return { col, row, w, h };
  return null;
}
