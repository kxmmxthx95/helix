import { describe, expect, it } from "vitest";
import { GROUPS, GROUP_COLOR, GROUP_INFO, QUESTIONS, TESTS, careersFor } from "./guidance";

describe("guidance data", () => {
  it("has 48 items, 8 per group, interleaved R I A S E C (the worker scores by k % 6)", () => {
    expect(QUESTIONS).toHaveLength(48);
    QUESTIONS.forEach((q, k) => expect(q.group).toBe(GROUPS[k % 6]));
    for (const g of GROUPS) expect(QUESTIONS.filter((q) => q.group === g)).toHaveLength(8);
    expect(new Set(QUESTIONS.map((q) => q.text)).size).toBe(48);
  });
  it("every test has a unique id and a colour exists for every group", () => {
    expect(new Set(TESTS.map((t) => t.id)).size).toBe(TESTS.length);
    expect(TESTS.find((t) => t.id === "riasec")?.count).toBe(QUESTIONS.length);
    for (const g of GROUPS) expect(GROUP_COLOR[g]).toMatch(/^#/);
  });
  it("every group has at least 4 careers; a code lists 4+3+3", () => {
    for (const g of GROUPS) expect(GROUP_INFO[g].careers.length).toBeGreaterThanOrEqual(4);
    expect(careersFor("SAI").map((x) => x.careers.length)).toEqual([4, 3, 3]);
  });
});
