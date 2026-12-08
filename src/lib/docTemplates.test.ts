import { describe, expect, it } from "vitest";
import { canPlace, DEFAULT_TEMPLATES, findSpot, GALLERY_TEMPLATES, MATH_TEMPLATES, inGrid, overlaps, resolveDocRow, starterBlocks } from "./docTemplates";

describe("docTemplates grid", () => {
  it("touching boxes do not overlap, crossing ones do", () => {
    expect(overlaps({ col: 0, row: 0, w: 6, h: 4 }, { col: 6, row: 0, w: 6, h: 4 })).toBe(false);
    expect(overlaps({ col: 0, row: 0, w: 6, h: 4 }, { col: 5, row: 3, w: 2, h: 2 })).toBe(true);
  });
  it("rejects boxes outside the 12x16 page", () => {
    expect(inGrid({ col: 11, row: 0, w: 2, h: 1 })).toBe(false);
    expect(inGrid({ col: 0, row: 15, w: 1, h: 1 })).toBe(true);
    expect(canPlace({ col: 0, row: 0, w: 3, h: 3 }, [{ col: 2, row: 2, w: 2, h: 2 }])).toBe(false);
  });
  it("every starter template is valid and overlap-free", () => {
    for (const t of DEFAULT_TEMPLATES) t.slots.forEach((s, i) => expect(canPlace(s, t.slots.filter((_, j) => j !== i)), t.name).toBe(true));
  });
  it("defines 31 distinct, valid gallery layouts", () => {
    expect(GALLERY_TEMPLATES).toHaveLength(31);
    expect(new Set(GALLERY_TEMPLATES.map((t) => t.name)).size).toBe(31);
    expect(new Set(GALLERY_TEMPLATES.map((t) => JSON.stringify(t.slots))).size).toBe(31);
  });
  it("fits every general and math gallery layout on the page without overlaps", () => {
    for (const { name, slots } of [...GALLERY_TEMPLATES, ...MATH_TEMPLATES]) {
      slots.forEach((slot, index) => {
        expect(canPlace(slot, slots.filter((_, other) => other !== index)), name).toBe(true);
      });
    }
  });
  it("seeds math pages with editable numeric prompts and leaves blank layouts empty", () => {
    for (const { slots } of MATH_TEMPLATES) {
      const blocks = starterBlocks(slots.map((slot, i) => ({ ...slot, id: String(i) })));
      expect(Object.values(blocks).join(" ")).toMatch(/\d/);
    }
    const slots = MATH_TEMPLATES[2]!.slots.map((slot, i) => ({ ...slot, id: String(i) }));
    const blocks = starterBlocks(slots);
    expect(blocks["1"]).toBeUndefined();
    expect(JSON.parse(blocks["2"]!)).toEqual([
      { type: "p", children: [{ text: "วิธีทำ" }] },
      { type: "p", children: [{ text: "ตอบ __________ ตารางเซนติเมตร" }] },
    ]);
    expect(starterBlocks(DEFAULT_TEMPLATES[0]!.slots.map((slot, i) => ({ ...slot, id: String(i) })))).toEqual({});
  });
  it("findSpot skips taken cells and returns null on a full page", () => {
    expect(findSpot([{ col: 0, row: 0, w: 12, h: 3 }], 4, 3)).toEqual({ col: 0, row: 3, w: 4, h: 3 });
    expect(findSpot([{ col: 0, row: 0, w: 12, h: 16 }], 1, 1)).toBeNull();
  });
});

describe("resolveDocRow", () => {
  const slot = (id: string, kind: "content" | "image", col: number, row: number) => ({ id, kind, col, row, w: 4, h: 4 });
  const tpl = { id: "t1", name: "ข้อความ+รูป", slots: [slot("b", "content", 0, 5), slot("img", "image", 0, 0), slot("a", "content", 0, 1)] };
  const byName = new Map([["ข้อความ+รูป", tpl]]);

  it("numbers content slots in reading order, skipping image slots, one paragraph per line", () => {
    const r = resolveDocRow({ template: " ข้อความ+รูป ", s1: "หัว\nบรรทัดสอง", s2: "ท้าย" }, byName);
    expect(r).toEqual({ template_id: "t1", blocks: { a: JSON.stringify([{ type: "p", children: [{ text: "หัว" }] }, { type: "p", children: [{ text: "บรรทัดสอง" }] }]), b: JSON.stringify([{ type: "p", children: [{ text: "ท้าย" }] }]) } });
  });
  it("rejects an unknown template and text beyond the template's content slots", () => {
    expect(resolveDocRow({ template: "x" }, byName)).toHaveProperty("issue");
    expect(resolveDocRow({ template: "ข้อความ+รูป", s3: "เกิน" }, byName)).toHaveProperty("issue");
  });
});
