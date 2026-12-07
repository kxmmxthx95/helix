import { describe, expect, it } from "vitest";
import { QUIET_MAX, TURN_MS, again, applyMove, join, legalMoves, move, newBoard, newLobby, resign, timeout, viewFor, type Cell, type Game } from "./hos";

const sq = (r: number, c: number) => r * 8 + c;
const board = (m: Record<string, Cell>): Cell[] => {
  const b = newBoard().map(() => "" as Cell);
  for (const [k, v] of Object.entries(m)) b[sq(+k[0]!, +k[1]!)] = v;
  return b;
};
const paths = (b: Cell[], s: "a" | "b") => legalMoves(b, s).map((m) => m.path.join(">")).sort();
const playing = (b: Cell[]): Game => {
  const g = newLobby("p0", "A");
  join(g, "p1", "B", 0);
  g.board = b;
  return g;
};

describe("board + steps", () => {
  it("starts with 8 men a side and 7 opening moves", () => {
    const b = newBoard();
    expect(b.filter((c) => c === "a")).toHaveLength(8);
    expect(b.filter((c) => c === "b")).toHaveLength(8);
    expect(legalMoves(b, "a")).toHaveLength(7);
  });
  it("a man steps forward only", () => {
    expect(paths(board({ 43: "a" }), "a")).toEqual([`${sq(4, 3)}>${sq(3, 2)}`, `${sq(4, 3)}>${sq(3, 4)}`].sort());
  });
  it("a king slides any distance both ways", () => {
    expect(legalMoves(board({ 70: "A" }), "a")).toHaveLength(7); // long diagonal from (7,0)
    expect(legalMoves(board({ 43: "A" }), "a").length).toBeGreaterThan(8);
  });
});

describe("captures", () => {
  it("is compulsory", () => {
    const b = board({ 43: "a", 32: "b", 61: "a" });
    expect(paths(b, "a")).toEqual([`${sq(4, 3)}>${sq(2, 1)}`]);
  });
  it("a man cannot capture backwards", () => {
    expect(legalMoves(board({ 43: "a", 54: "b" }), "a").every((m) => !m.caps.length)).toBe(true);
  });
  it("a man must finish a chain", () => {
    const m = legalMoves(board({ 63: "a", 52: "b", 32: "b" }), "a");
    expect(m).toHaveLength(1);
    expect(m[0]!.caps).toEqual([sq(5, 2), sq(3, 2)]);
    expect(m[0]!.path).toEqual([sq(6, 3), sq(4, 1), sq(2, 3)]);
  });
  it("a king jumps from a distance and may pick its landing", () => {
    expect(legalMoves(board({ 70: "A", 35: "b" }), "a").every((x) => !x.caps.length)).toBe(true); // off its diagonal
    const k = legalMoves(board({ 61: "A", 34: "b" }), "a"); // (6,1) .. (3,4) .. lands (2,5)/(1,6)/(0,7)
    expect(k.map((x) => x.path[1]).sort((x, y) => x! - y!)).toEqual([sq(0, 7), sq(1, 6), sq(2, 5)]);
  });
  it("a blocked landing stops the jump", () => {
    expect(legalMoves(board({ 43: "a", 32: "b", 21: "b" }), "a").every((m) => !m.caps.length)).toBe(true); // two in a row
  });
  it("promotes when the move ends on the far row, and removes captured men", () => {
    const start = board({ 21: "a", 12: "b" });
    const b = applyMove(start, legalMoves(start, "a")[0]!);
    expect(b[sq(0, 3)]).toBe("A");
    expect(b[sq(1, 2)]).toBe("");
  });
});

describe("game flow", () => {
  it("second player joining starts the game; a third is refused", () => {
    const g = newLobby("p0", "A");
    expect(g.status).toBe("lobby");
    expect(join(g, "p1", "B", 5)).toBeNull();
    expect(g.status).toBe("playing");
    expect(g.deadline).toBe(5 + TURN_MS);
    expect(join(g, "p2", "C", 5)).toMatch(/เต็ม/);
    expect(join(g, "p1", "B", 9)).toBeNull(); // reconnect
  });
  it("only the player on turn may move, and only legally", () => {
    const g = playing(newBoard());
    expect(move(g, "p1", [sq(1, 0), sq(2, 1)], 1)).toMatch(/ตา/);
    expect(move(g, "p0", [sq(6, 1), sq(3, 3)], 1)).toMatch(/ไม่ได้/);
    expect(move(g, "p0", [sq(6, 1), sq(5, 0)], 1)).toBeNull();
    expect(g.turn).toBe(1);
  });
  it("wins when the opponent has no pieces or no moves", () => {
    const g = playing(board({ 21: "a", 12: "b" }));
    expect(move(g, "p0", [sq(2, 1), sq(1, 0)], 1)).toMatch(/ไม่ได้/); // must capture
    expect(move(g, "p0", [sq(2, 1), sq(0, 3)], 1)).toBeNull();
    expect(g).toMatchObject({ status: "ended", winner: 0 });
  });
  it("draws once QUIET_MAX plies pass without a capture or man move", () => {
    const g = playing(board({ 70: "A", "07": "B" }));
    g.quiet = QUIET_MAX - 1;
    expect(move(g, "p0", [sq(7, 0), sq(6, 1)], 1)).toBeNull();
    expect(g).toMatchObject({ status: "ended", winner: null });
  });
  it("timeout plays a random move; three in a row lose", () => {
    const g = playing(newBoard());
    timeout(g, 1, () => 0);
    expect(g.turn).toBe(1);
    expect(g.players[0]!.strikes).toBe(1);
    g.players[1]!.strikes = 2;
    timeout(g, 2, () => 0);
    expect(g).toMatchObject({ status: "ended", winner: 0 });
  });
  it("a real move resets strikes; resign loses", () => {
    const g = playing(newBoard());
    g.players[0]!.strikes = 2;
    move(g, "p0", [sq(6, 1), sq(5, 0)], 1);
    expect(g.players[0]!.strikes).toBe(0);
    expect(resign(g, "p1")).toBeNull();
    expect(g).toMatchObject({ status: "ended", winner: 0, why: "ยอมแพ้" });
  });
  it("rematch needs both and swaps sides", () => {
    const g = playing(newBoard());
    resign(g, "p0");
    again(g, "p0", 3);
    expect(g.status).toBe("ended");
    again(g, "p1", 4);
    expect(g.status).toBe("playing");
    expect(g.players.map((p) => p.uid)).toEqual(["p1", "p0"]);
  });
  it("view shows legal moves only on my turn", () => {
    const g = playing(newBoard());
    expect(viewFor(g, "p0", 1, ["p0"]).moves).toHaveLength(7);
    expect(viewFor(g, "p1", 1, ["p0"]).moves).toHaveLength(0);
    expect(viewFor(g, "p1", 1, ["p0"]).players[1]!.online).toBe(false);
  });
});
