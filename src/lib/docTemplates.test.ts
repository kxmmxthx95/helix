import { describe, expect, it } from "vitest";
import { canPlace, DEFAULT_TEMPLATES, findSpot, GALLERY_TEMPLATES, inGrid, overlaps } from "./docTemplates";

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
    for (const { name, slots } of GALLERY_TEMPLATES) {
      slots.forEach((slot, index) => {
        expect(canPlace(slot, slots.filter((_, other) => other !== index)), name).toBe(true);
      });
    }
  });
  it("findSpot skips taken cells and returns null on a full page", () => {
    expect(findSpot([{ col: 0, row: 0, w: 12, h: 3 }], 4, 3)).toEqual({ col: 0, row: 3, w: 4, h: 3 });
    expect(findSpot([{ col: 0, row: 0, w: 12, h: 16 }], 1, 1)).toBeNull();
  });
});
