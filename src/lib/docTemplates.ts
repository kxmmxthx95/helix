import type { DocSlotKind } from "@/lib/database.types";

// Teaching-document page templates (migration 0018). A page is a 12x16 grid; slots are boxes on it.
export const GRID_COLS = 12;
export const GRID_ROWS = 16;

export type Box = { col: number; row: number; w: number; h: number };
export type SlotDraft = Box & { kind: DocSlotKind };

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

/** First free top-left spot (reading order) for a w x h box, or null when the page has no room. */
export function findSpot(others: Box[], w: number, h: number): Box | null {
  for (let row = 0; row + h <= GRID_ROWS; row++) for (let col = 0; col + w <= GRID_COLS; col++) if (canPlace({ col, row, w, h }, others)) return { col, row, w, h };
  return null;
}
