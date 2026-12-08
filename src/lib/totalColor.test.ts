import { describe, expect, it } from "vitest";
import { totalColorClass } from "./totalColor";

const cfg = { tc_on: true, tc_hi: 80, tc_lo: 50, tc_hi_color: "green", tc_mid_color: "yellow", tc_lo_color: "red" } as const;

describe("totalColorClass", () => {
  it("bands by percent of full score", () => {
    expect(totalColorClass(cfg, 80, 100)).toBe("text-success");
    expect(totalColorClass(cfg, 50, 100)).toContain("text-yellow-700");
    expect(totalColorClass(cfg, 49.99, 100)).toBe("text-destructive");
    expect(totalColorClass(cfg, 40, 50)).toBe("text-success"); // 80% of a 50-point total
  });
  it("is empty when off or max unknown", () => {
    expect(totalColorClass({ ...cfg, tc_on: false }, 90, 100)).toBe("");
    expect(totalColorClass(undefined, 90, 100)).toBe("");
    expect(totalColorClass(cfg, 0, 0)).toBe("");
  });
});
