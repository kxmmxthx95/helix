import { describe, expect, it } from "vitest";
import { CENTER, PREMIUM, SIZE, TILE_PTS, addPlayer, checkMove, isEquation, newBag, newLobby, pass, play, startGame, swap, type Placement, type Tile } from "./amath";

const eq = (s: string) => isEquation(s.split(" "));
const t = (id: number, sym: string): Tile => ({ id, sym });
const rng = () => 0.37;

describe("isEquation", () => {
  it("accepts true equations", () => {
    expect(eq("3 + 4 = 7")).toBe(true);
    expect(eq("2 + 3 * 4 = 14")).toBe(true);
    expect(eq("1 / 3 * 3 = 1")).toBe(true); // exact fractions
    expect(eq("3 = 3 = 3")).toBe(true);
    expect(eq("1 2 = 12")).toBe(true); // digit tiles side by side
    expect(eq("12 + 8 = 20")).toBe(true);
  });
  it("rejects bad ones", () => {
    expect(eq("3 + 4 = 8")).toBe(false);
    expect(eq("0 5 = 5")).toBe(false); // leading zero
    expect(eq("12 3 = 123")).toBe(false); // a 10–20 tile cannot join other digits
    expect(eq("1 / 0 = 1")).toBe(false);
    expect(eq("+ 3 = 3")).toBe(false);
    expect(eq("3 = ")).toBe(false);
    expect(eq("3 + + 4 = 7")).toBe(false);
    expect(eq("3 + 4")).toBe(false); // no =
  });
});

describe("tiles and board", () => {
  it("has 100 tiles and a symmetric board", () => {
    const bag = newBag(rng);
    expect(bag).toHaveLength(100);
    expect(new Set(bag.map((x) => x.id)).size).toBe(100);
    for (let r = 0; r < SIZE; r++) for (let c = 0; c < SIZE; c++) {
      expect(PREMIUM[r * SIZE + c]).toBe(PREMIUM[r * SIZE + (SIZE - 1 - c)]);
      expect(PREMIUM[r * SIZE + c]).toBe(PREMIUM[(SIZE - 1 - r) * SIZE + (SIZE - 1 - c)]);
    }
    expect(PREMIUM.filter((p) => p === "3E")).toHaveLength(8);
  });
});

describe("checkMove", () => {
  const empty = () => Array(SIZE * SIZE).fill(null);
  const row = (r: number, c0: number, ids: number[]): Placement[] => ids.map((id, i) => ({ r, c: c0 + i, id }));
  const rack = [t(1, "1"), t(2, "+"), t(3, "1"), t(4, "="), t(5, "2"), t(6, "+-"), t(7, "?"), t(8, "9")];

  it("scores a first move on the centre", () => {
    const m = checkMove(empty(), rack, row(7, 5, [1, 2, 3, 4, 5]).map((p) => p));
    expect(m).toMatchObject({ ok: true, score: 2 * 0 + TILE_PTS["1"]! * 3 + TILE_PTS["+"]! + TILE_PTS["="]! - 0 });
  });
  it("first move must cover the centre", () => {
    const m = checkMove(empty(), rack, row(2, 5, [1, 2, 3, 4, 5]));
    expect(m.ok).toBe(false);
  });
  it("rejects a wrong equation and tiles not in the rack", () => {
    expect(checkMove(empty(), rack, row(7, 5, [1, 2, 3, 4, 8])).ok).toBe(false);
    expect(checkMove(empty(), rack, row(7, 5, [1, 2, 3, 4, 99])).ok).toBe(false);
  });
  it("choice tiles need a face; blank scores 0", () => {
    expect(checkMove(empty(), rack, row(7, 5, [1, 6, 3, 4, 5])).ok).toBe(false);
    const p = row(7, 5, [1, 6, 3, 4, 7]);
    p[1]!.as = "+";
    p[4]!.as = "2";
    expect(checkMove(empty(), rack, p)).toMatchObject({ ok: true, score: 1 + 1 + 1 + 1 + 0 });
  });
  it("later moves must touch and cross-check", () => {
    const board = empty();
    const first = checkMove(board, rack, row(7, 5, [1, 2, 3, 4, 5]));
    if (!first.ok) throw new Error("setup");
    for (const { idx, cell } of first.cells) board[idx] = cell;
    // floating, not touching
    expect(checkMove(board, [t(9, "3"), t(10, "="), t(11, "3")], row(1, 1, [9, 10, 11])).ok).toBe(false);
    // 1+1=2 then a "=" would break it; a lone "3" under the "2" forms "2" over "3" = not an equation
    expect(checkMove(board, [t(9, "3")], [{ r: 8, c: 9, id: 9 }]).ok).toBe(false);
  });
});

describe("game flow", () => {
  it("deals, rotates turns, swaps and ends after two idle rounds", () => {
    const g = newLobby("a", "A");
    expect(addPlayer(g, "b", "B")).toBeNull();
    expect(startGame(g, "b", rng, 0)).not.toBeNull();
    expect(startGame(g, "a", rng, 0)).toBeNull();
    expect(g.players.every((p) => p.rack.length === 8)).toBe(true);
    expect(g.bag).toHaveLength(100 - 16);
    const first = g.players[g.turn]!;
    expect(pass(g, g.players[(g.turn + 1) % 2]!.uid, 1)).toBe("ยังไม่ถึงตาคุณ");
    expect(swap(g, first.uid, [first.rack[0]!.id], rng, 1)).toBeNull();
    expect(first.rack).toHaveLength(8);
    for (let i = 0; i < 3; i++) expect(pass(g, g.players[g.turn]!.uid, 2)).toBeNull();
    expect(g.status).toBe("ended");
  });
  it("a play that empties the rack with an empty bag ends the game", () => {
    const g = newLobby("a", "A");
    addPlayer(g, "b", "B");
    startGame(g, "a", rng, 0);
    g.bag = [];
    g.turn = 0;
    g.players[0]!.rack = row3();
    g.players[1]!.rack = [t(50, "9")];
    expect(play(g, "a", [7, 8, 9].map((c, i) => ({ r: 7, c: c + 0, id: g.players[0]!.rack[i]!.id })), 5)).toBeNull();
    expect(g.status).toBe("ended");
    expect(g.players[0]!.score).toBeGreaterThan(0);
    expect(g.board[CENTER]).not.toBeNull();
    function row3() { return [t(40, "1"), t(41, "="), t(42, "1")]; }
  });
});
