import { describe, expect, it } from "vitest";
import { archive, derange, nextTurn, receiverOf, duplicates, parseNames } from "@/routes/GiftDraw";

describe("GiftDraw", () => {
  it("derange: permutation, no fixed point, n=2..30", () => {
    for (let n = 2; n <= 30; n++) {
      for (let t = 0; t < 200; t++) {
        const g = derange(n);
        expect([...g].sort((a, b) => a - b)).toEqual(Array.from({ length: n }, (_, i) => i));
        g.forEach((v, i) => expect(v).not.toBe(i));
      }
    }
  });
  it("archive: skips unopened round, keeps newest 20", () => {
    const s = { names: ["a", "b"], giver: [1, 0], opened: [] as number[] };
    expect(archive([], s, 1)).toEqual([]);
    let h: ReturnType<typeof archive> = [];
    for (let at = 1; at <= 25; at++) h = archive(h, { ...s, opened: [0] }, at);
    expect(h).toHaveLength(20);
    expect(h[0]!.at).toBe(25);
    expect(h[19]!.at).toBe(6);
  });
  it("chain: walks all n people and returns to start", () => {
    for (let n = 2; n <= 12; n++) {
      const s = { names: Array.from({ length: n }, String), giver: derange(n), opened: [] as number[], chain: true, start: 0 };
      for (let k = 0; k < n; k++) {
        const t = nextTurn(s);
        expect(t).not.toBeNull();
        s.opened.push(t!);
      }
      expect(new Set(s.opened).size).toBe(n);
      expect(nextTurn(s)).toBeNull();
      expect(receiverOf(s.giver, s.opened[n - 1]!)).toBe(0);
    }
    expect(nextTurn({ names: ["a", "b"], giver: [1, 0], opened: [] })).toBeNull();
  });
  it("parses names and finds duplicates", () => {
    expect(parseNames(" a \n\nb\n")).toEqual(["a", "b"]);
    expect(duplicates(["a", "b", "a"])).toEqual(["a"]);
  });
});
