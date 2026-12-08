import { describe, expect, it } from "vitest";
import { moodOf, rmsToLevel } from "@/routes/NoiseMeter";

describe("NoiseMeter", () => {
  it("maps rms to 0-100", () => {
    expect(rmsToLevel(0)).toBe(0);
    expect(rmsToLevel(0.001)).toBe(0);
    expect(rmsToLevel(1)).toBe(100);
    expect(rmsToLevel(0.1)).toBeCloseTo(66.7, 0);
  });
  it("picks dragon mood from threshold", () => {
    expect(moodOf(10, 60)).toBe("sleep");
    expect(moodOf(30, 60)).toBe("half");
    expect(moodOf(60, 60)).toBe("awake");
  });
});
