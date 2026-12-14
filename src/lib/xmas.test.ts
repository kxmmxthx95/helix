import { describe, expect, it } from "vitest";
import { isXmasSeason } from "./xmas";

describe("isXmasSeason", () => {
  it("covers 1 Dec – 5 Jan in Bangkok time", () => {
    expect(isXmasSeason(new Date("2026-12-01T00:00:00+07:00"))).toBe(true);
    expect(isXmasSeason(new Date("2026-11-30T23:59:00+07:00"))).toBe(false);
    expect(isXmasSeason(new Date("2027-01-05T23:59:00+07:00"))).toBe(true);
    expect(isXmasSeason(new Date("2027-01-06T00:00:00+07:00"))).toBe(false);
    expect(isXmasSeason(new Date("2026-12-31T18:00:00Z"))).toBe(true); // already 1 Jan in Bangkok
  });
  it("?xmas overrides the date", () => {
    expect(isXmasSeason(new Date("2026-07-01T00:00:00+07:00"), "?xmas=1")).toBe(true);
    expect(isXmasSeason(new Date("2026-12-25T00:00:00+07:00"), "?xmas=0")).toBe(false);
  });
});
