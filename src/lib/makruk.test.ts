import { describe, expect, it } from "vitest";
import { QUIET_MAX, TURN_MS, again, applyMove, inCheck, join, legalMoves, move, newBoard, newLobby, resign, timeout, viewFor, type Cell, type Game } from "./makruk";

const sq = (r: number, c: number) => r * 8 + c;
const board = (m: Record<string, Cell>): Cell[] => {
  const b = newBoard().map(() => "" as Cell);
  for (const [k, v] of Object.entries(m)) b[sq(+k[0]!, +k[1]!)] = v;
  return b;
};
const tos = (b: Cell[], from: number) => legalMoves(b, b[from]![0] as "a" | "b").filter((m) => m[0] === from).map((m) => m[1]).sort((x, y) => x - y);
const playing = (b: Cell[]): Game => {
  const g = newLobby("p0", "A");
  join(g, "p1", "B", 0);
  g.board = b;
  return g;
};
// kings far apart so only the piece under test matters
const K = { "70": "aK", "07": "bK" } as const;

describe("setup", () => {
  it("16 pieces a side, khun and met face each other diagonally", () => {
    const b = newBoard();
    expect(b.filter((c) => c[0] === "a")).toHaveLength(16);
    expect(b.filter((c) => c[0] === "b")).toHaveLength(16);
    expect(b[sq(7, 4)]).toBe("aK");
    expect(b[sq(7, 3)]).toBe("aM");
    expect(b[sq(0, 3)]).toBe("bK");
    expect(b[sq(0, 4)]).toBe("bM");
    expect(b[sq(5, 0)]).toBe("aP");
    expect(b[sq(2, 0)]).toBe("bP");
  });
  it("opening has 23 moves: 8 pawns, 2 ma, 6 khon, 2 met, 3 khun, 2 rua", () => {
    expect(legalMoves(newBoard(), "a")).toHaveLength(23);
    expect(legalMoves(newBoard(), "b")).toHaveLength(23);
  });
});

describe("pieces", () => {
  it("khun steps one square any way", () => {
    expect(tos(board({ 44: "aK", "07": "bK" }), sq(4, 4))).toHaveLength(8);
  });
  it("met steps one square diagonally only", () => {
    expect(tos(board({ 44: "aM", ...K }), sq(4, 4))).toEqual([sq(3, 3), sq(3, 5), sq(5, 3), sq(5, 5)]);
  });
  it("khon steps one diagonally or one straight forward, not backward", () => {
    expect(tos(board({ 44: "aS", ...K }), sq(4, 4))).toEqual([sq(3, 3), sq(3, 4), sq(3, 5), sq(5, 3), sq(5, 5)]);
    expect(tos(board({ 14: "bS", ...K }), sq(1, 4))).toContain(sq(2, 4)); // the top side's forward is down
    expect(tos(board({ 14: "bS", ...K }), sq(1, 4))).not.toContain(sq(0, 4));
  });
  it("ma jumps like a knight, own pieces block only the landing square", () => {
    expect(tos(board({ 44: "aN", 43: "aP", 34: "bP", ...K }), sq(4, 4))).toHaveLength(8);
    expect(tos(board({ 44: "aN", 23: "aP", ...K }), sq(4, 4))).toHaveLength(7);
  });
  it("rua slides straight and stops at blockers", () => {
    const t = tos(board({ 44: "aR", 41: "bP", 14: "aP", ...K }), sq(4, 4));
    expect(t).toContain(sq(4, 1)); // captures the pawn
    expect(t).not.toContain(sq(4, 0));
    expect(t).not.toContain(sq(1, 4)); // own pawn
    expect(t).toContain(sq(2, 4));
    expect(t).not.toContain(sq(3, 3)); // no diagonals
  });
  it("pawn steps one forward and captures diagonally forward only", () => {
    const b = board({ 54: "aP", 43: "bP", 45: "aN", 44: "bP", ...K });
    expect(tos(b, sq(5, 4))).toEqual([sq(4, 3)]); // blocked straight, can take diagonally
    expect(tos(board({ 54: "aP", ...K }), sq(5, 4))).toEqual([sq(4, 4)]); // no double step
    expect(tos(board({ 54: "aP", 63: "bP", ...K }), sq(5, 4))).toEqual([sq(4, 4)]); // never backwards
  });
  it("a pawn becomes a met on the 6th rank", () => {
    expect(applyMove(board({ 34: "aP", ...K }), [sq(3, 4), sq(2, 4)])[sq(2, 4)]).toBe("aM");
    expect(applyMove(board({ 44: "bP", ...K }), [sq(4, 4), sq(5, 4)])[sq(5, 4)]).toBe("bM");
    expect(applyMove(board({ 44: "aP", ...K }), [sq(4, 4), sq(3, 4)])[sq(3, 4)]).toBe("aP");
  });
});

describe("check", () => {
  it("a rook gives check and the khun must answer it", () => {
    const b = board({ 70: "aK", 74: "bR", 77: "bK", 63: "aR" });
    // aK on (7,0) attacked along row 7 by bR at (7,4)
    expect(inCheck(b, "a")).toBe(true);
    const ms = legalMoves(b, "a");
    expect(ms.every(([f, t]) => !inCheck(applyMove(b, [f, t]), "a"))).toBe(true);
    expect(ms.some(([f, t]) => f === sq(6, 3) && t === sq(7, 3))).toBe(true); // block
  });
  it("a pinned piece cannot leave the line", () => {
    const b = board({ 74: "aK", 54: "aS", 14: "bR", "07": "bK" });
    expect(tos(b, sq(5, 4))).toEqual([sq(4, 4)]); // only the straight step stays on the rook's file
  });
  it("a pawn threatens its forward diagonals, not the square ahead", () => {
    expect(inCheck(board({ 44: "aK", 33: "bP", "07": "bK" }), "a")).toBe(true);
    expect(inCheck(board({ 42: "aK", 33: "bP", "07": "bK" }), "a")).toBe(true);
    expect(inCheck(board({ 44: "aK", 34: "bP", "07": "bK" }), "a")).toBe(false);
    expect(inCheck(board({ 44: "aK", 53: "bP", "07": "bK" }), "a")).toBe(false);
  });
});

describe("game over", () => {
  it("checkmate wins", () => {
    // rooks on rows 0 and 1 box the khun in the corner
    const g = playing(board({ 33: "aR", 10: "aR", 70: "aK", "07": "bK" }));
    expect(move(g, "p0", sq(3, 3), sq(0, 3), 0)).toBeNull();
    expect(g.status).toBe("ended");
    expect(g.winner).toBe(0);
  });
  it("stalemate is a draw", () => {
    // after the rook reaches row 1 the khun in the corner has no square and is not attacked
    const g = playing(board({ 50: "aR", 66: "aR", 70: "aK", "07": "bK" }));
    expect(move(g, "p0", sq(5, 0), sq(1, 0), 0)).toBeNull();
    expect(inCheck(g.board, "b")).toBe(false);
    expect(g.status).toBe("ended");
    expect(g.winner).toBeNull();
  });
  it("bare kings draw", () => {
    const g = playing(board({ 43: "aK", 33: "bP", 77: "bK" }));
    expect(move(g, "p0", sq(4, 3), sq(3, 3), 0)).toBeNull();
    expect(g.status).toBe("ended");
    expect(g.winner).toBeNull();
  });
  it("128 quiet plies draw", () => {
    const g = playing(board({ 70: "aK", "07": "bK", 71: "aR" }));
    g.quiet = QUIET_MAX - 1;
    expect(move(g, "p0", sq(7, 1), sq(6, 1), 0)).toBeNull();
    expect(g.status).toBe("ended");
    expect(g.winner).toBeNull();
  });
});

describe("room flow", () => {
  it("second player starts the game, bottom side moves first", () => {
    const g = newLobby("p0", "A");
    expect(g.status).toBe("lobby");
    expect(join(g, "p1", "B", 100)).toBeNull();
    expect(g.status).toBe("playing");
    expect(g.deadline).toBe(100 + TURN_MS);
    expect(join(g, "p2", "C", 100)).toBe("ห้องเต็มแล้ว");
    expect(join(g, "p0", "A", 100)).toBeNull(); // reconnect
  });
  it("rejects wrong turn and illegal moves, accepts a legal one", () => {
    const g = playing(newBoard());
    expect(move(g, "p1", sq(2, 0), sq(3, 0), 0)).toBe("ยังไม่ถึงตาคุณ");
    expect(move(g, "p0", sq(5, 0), sq(3, 0), 0)).toBe("เดินแบบนี้ไม่ได้");
    expect(move(g, "p0", "x", {}, 0)).toBe("เดินแบบนี้ไม่ได้");
    expect(move(g, "p0", sq(5, 0), sq(4, 0), 5)).toBeNull();
    expect(g.turn).toBe(1);
    expect(g.last).toEqual([sq(5, 0), sq(4, 0)]);
    expect(g.deadline).toBe(5 + TURN_MS);
  });
  it("timeout plays a random legal move; 3 in a row lose", () => {
    const g = playing(newBoard());
    timeout(g, 1, () => 0);
    expect(g.turn).toBe(1);
    expect(g.players[0]!.strikes).toBe(1);
    g.turn = 0; timeout(g, 2, () => 0);
    g.turn = 0; timeout(g, 3, () => 0);
    expect(g.status).toBe("ended");
    expect(g.winner).toBe(1);
  });
  it("resign, then rematch swaps sides", () => {
    const g = playing(newBoard());
    expect(resign(g, "p0")).toBeNull();
    expect(g.winner).toBe(1);
    expect(again(g, "p0", 9)).toBeNull();
    expect(g.status).toBe("ended");
    expect(again(g, "p1", 9)).toBeNull();
    expect(g.status).toBe("playing");
    expect(g.players.map((p) => p.uid)).toEqual(["p1", "p0"]);
  });
  it("view shows moves only to the player on turn, with the check flag", () => {
    const g = playing(newBoard());
    expect(viewFor(g, "p0", 0, []).moves).toHaveLength(23);
    expect(viewFor(g, "p1", 0, []).moves).toEqual([]);
    expect(viewFor(g, "p0", 0, []).check).toBe(false);
    g.board = board({ 70: "aK", 74: "bR", 77: "bK" });
    expect(viewFor(g, "p0", 0, ["p0"]).check).toBe(true);
  });
});
