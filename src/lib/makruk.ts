// Thai chess (หมากรุกไทย / Makruk) rules + game state. Pure: shared by the app (which squares can be tapped) and the room Durable Object (worker/src/makruk), the source of truth.
// No imports on purpose. 8x8, 16 pieces a side. Pieces: ขุน K (1 any way), เม็ด M (1 diagonal), โคน S (1 diagonal or 1 straight forward), ม้า N (knight), เรือ R (rook), เบี้ย P (pawn).
// Pawns start on the 3rd rank, capture diagonally forward, never double-step, and become เม็ด on the 6th rank. No castling, no en passant. Stalemate is a draw.
// ponytail: the Thai counting rules (กฎนับ, 8 to 64 moves depending on the pieces left) are NOT implemented: draw = 128 plies with no capture and no pawn move, or bare kings; no repetition rule.

export const TURN_MS = 60_000;
export const MAX_STRIKES = 3;
export const QUIET_MAX = 128;
export const ROOM_TAKEN = "รหัสห้องนี้ถูกใช้แล้ว";

export type Side = "a" | "b";
export type Kind = "K" | "M" | "S" | "N" | "R" | "P";
/** Side + kind, e.g. "aR" = bottom side's rook. "a" = bottom side (moves up, owner of the room on the first game), "b" = top side. */
export type Cell = "" | `${Side}${Kind}`;
export type Move = [from: number, to: number];

export const sideOf = (c: Cell): Side | "" => (c ? (c[0] as Side) : "");
const at = (r: number, c: number) => (r >= 0 && r < 8 && c >= 0 && c < 8 ? r * 8 + c : -1);

const BACK_A: Kind[] = ["R", "N", "S", "M", "K", "S", "N", "R"];
const BACK_B: Kind[] = ["R", "N", "S", "K", "M", "S", "N", "R"]; // the same line turned 180°, so the two khun face each other's met

export const newBoard = (): Cell[] => Array.from({ length: 64 }, (_, i): Cell => {
  const r = i >> 3, c = i & 7;
  if (r === 0) return `b${BACK_B[c]!}`;
  if (r === 2) return "bP";
  if (r === 5) return "aP";
  if (r === 7) return `a${BACK_A[c]!}`;
  return "";
});

const DIAG = [[-1, -1], [-1, 1], [1, -1], [1, 1]] as const;
const ORTH = [[-1, 0], [1, 0], [0, -1], [0, 1]] as const;
const KNIGHT = [[-2, -1], [-2, 1], [2, -1], [2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2]] as const;

/** Squares the piece on `from` can go to ignoring check. With `attack` a pawn counts its two forward diagonals even when empty (what it threatens). */
function reach(b: Cell[], from: number, attack = false): number[] {
  const cell = b[from]!;
  const s = cell[0] as Side, k = cell[1] as Kind;
  const r = from >> 3, c = from & 7, fwd = s === "a" ? -1 : 1;
  const out: number[] = [];
  const step = (dr: number, dc: number) => { const i = at(r + dr, c + dc); if (i >= 0 && sideOf(b[i]!) !== s) out.push(i); };
  const slide = (dr: number, dc: number) => {
    let rr = r + dr, cc = c + dc;
    for (let i = at(rr, cc); i >= 0; rr += dr, cc += dc, i = at(rr, cc)) {
      if (b[i]) { if (sideOf(b[i]!) !== s) out.push(i); break; }
      out.push(i);
    }
  };
  switch (k) {
    case "K": for (const [dr, dc] of [...DIAG, ...ORTH]) step(dr, dc); break;
    case "M": for (const [dr, dc] of DIAG) step(dr, dc); break;
    case "S": for (const [dr, dc] of DIAG) step(dr, dc); step(fwd, 0); break;
    case "N": for (const [dr, dc] of KNIGHT) step(dr, dc); break;
    case "R": for (const [dr, dc] of ORTH) slide(dr, dc); break;
    case "P":
      for (const dc of [-1, 1]) {
        const i = at(r + fwd, c + dc);
        if (i >= 0 && (attack || (b[i] && sideOf(b[i]!) !== s))) out.push(i);
      }
      if (!attack) { const i = at(r + fwd, c); if (i >= 0 && !b[i]) out.push(i); }
      break;
  }
  return out;
}

export function applyMove(board: Cell[], [from, to]: Move): Cell[] {
  const b = board.slice();
  const cell = b[from]!;
  b[from] = "";
  // a pawn that reaches the 6th rank (row 2 for the bottom side, row 5 for the top side) becomes a met
  b[to] = cell === "aP" && to >> 3 === 2 ? "aM" : cell === "bP" && to >> 3 === 5 ? "bM" : cell;
  return b;
}

/** Is `s`'s khun attacked? */
export function inCheck(b: Cell[], s: Side): boolean {
  const k = b.indexOf(`${s}K`);
  if (k < 0) return false;
  return b.some((c, i) => c && sideOf(c) !== s && reach(b, i, true).includes(k));
}

/** All legal moves for `s`: nothing that leaves its own khun attacked. */
export function legalMoves(board: Cell[], s: Side): Move[] {
  const out: Move[] = [];
  board.forEach((cell, from) => {
    if (sideOf(cell) !== s) return;
    for (const to of reach(board, from)) if (!inCheck(applyMove(board, [from, to]), s)) out.push([from, to]);
  });
  return out;
}

// ---- the game ----
export interface Player { uid: string; name: string; av: string | null; strikes: number; again: boolean }
export interface Game {
  status: "lobby" | "playing" | "ended";
  /** players[0] plays "a" (bottom, moves first), players[1] plays "b"; they swap on a rematch. */
  players: Player[];
  board: Cell[];
  turn: 0 | 1;
  deadline: number;
  /** Index into players; null while playing or on a draw. */
  winner: number | null;
  why: string;
  /** Plies since the last capture or pawn move. */
  quiet: number;
  /** [from, to] of the move just played, for highlighting. */
  last: number[];
}

const mk = (uid: string, name: string, av: string | null): Player => ({ uid, name, av, strikes: 0, again: false });
const S = (i: number): Side => (i === 0 ? "a" : "b");

export const newLobby = (uid: string, name: string, av: string | null = null): Game => ({ status: "lobby", players: [mk(uid, name, av)], board: [], turn: 0, deadline: 0, winner: null, why: "", quiet: 0, last: [] });

function start(g: Game, now: number) {
  Object.assign(g, { status: "playing", board: newBoard(), turn: 0, deadline: now + TURN_MS, winner: null, why: "", quiet: 0, last: [] });
  for (const p of g.players) { p.strikes = 0; p.again = false; }
}

/** The second player joining starts the game. A known uid is just a reconnect. */
export function join(g: Game, uid: string, name: string, now: number, av: string | null = null): string | null {
  if (g.players.some((p) => p.uid === uid)) return null;
  if (g.players.length >= 2) return "ห้องเต็มแล้ว";
  g.players.push(mk(uid, name, av));
  start(g, now);
  return null;
}

function finish(g: Game, winner: number | null, why: string) {
  Object.assign(g, { status: "ended", winner, why });
}

function play(g: Game, m: Move, now: number) {
  const mover = g.turn, opp = (1 - mover) as 0 | 1;
  const resets = !!g.board[m[1]] || g.board[m[0]]![1] === "P";
  g.board = applyMove(g.board, m);
  g.last = [...m];
  g.quiet = resets ? 0 : g.quiet + 1;
  g.turn = opp;
  g.deadline = now + TURN_MS;
  if (!legalMoves(g.board, S(opp)).length) {
    if (inCheck(g.board, S(opp))) finish(g, mover, "รุกจน (ขุนไม่มีที่หนี)");
    else finish(g, null, "เสมอ: ไม่มีทางเดินและขุนไม่ถูกรุก");
  } else if (g.board.every((c) => !c || c[1] === "K")) finish(g, null, "เหลือแต่ขุน");
  else if (g.quiet >= QUIET_MAX) finish(g, null, "ไม่มีการกินหรือเดินเบี้ยนาน 128 ตา");
}

export function move(g: Game, uid: string, from: unknown, to: unknown, now: number): string | null {
  if (g.status !== "playing") return "เกมไม่ได้กำลังเล่นอยู่";
  if (g.players[g.turn]!.uid !== uid) return "ยังไม่ถึงตาคุณ";
  const m = legalMoves(g.board, S(g.turn)).find((x) => x[0] === from && x[1] === to);
  if (!m) return "เดินแบบนี้ไม่ได้";
  g.players[g.turn]!.strikes = 0;
  play(g, m, now);
  return null;
}

/** Time ran out: a random legal move is played for the player on turn; three in a row loses the game. */
export function timeout(g: Game, now: number, rng: () => number) {
  const p = g.players[g.turn]!;
  if (++p.strikes >= MAX_STRIKES) return finish(g, 1 - g.turn, "หมดเวลาติดกัน 3 ตา");
  const ms = legalMoves(g.board, S(g.turn));
  play(g, ms[Math.floor(rng() * ms.length)]!, now);
}

export function resign(g: Game, uid: string): string | null {
  const i = g.players.findIndex((p) => p.uid === uid);
  if (g.status !== "playing" || i < 0) return "เกมไม่ได้กำลังเล่นอยู่";
  finish(g, 1 - i, "ยอมแพ้");
  return null;
}

/** Rematch when both ask; the players swap sides. */
export function again(g: Game, uid: string, now: number): string | null {
  const p = g.players.find((x) => x.uid === uid);
  if (g.status !== "ended" || !p) return "เกมยังไม่จบ";
  p.again = true;
  if (g.players.length === 2 && g.players.every((x) => x.again)) { g.players.reverse(); start(g, now); }
  return null;
}

// ---- what a client may see ----
export interface View {
  /** Server clock, so the countdown ignores clock skew. */
  now: number;
  status: Game["status"];
  /** My index in players (0 plays the bottom side). */
  me: number;
  turn: 0 | 1;
  players: { name: string; av: string | null; online: boolean; strikes: number; again: boolean }[];
  board: Cell[];
  deadline: number;
  winner: number | null;
  why: string;
  last: number[];
  /** The side on turn has its khun attacked. */
  check: boolean;
  /** My legal [from, to] moves, only on my turn. */
  moves: Move[];
}

export type ClientMsg = { t: "move"; from: number; to: number } | { t: "resign" } | { t: "again" };
export type ServerMsg = { t: "state"; view: View } | { t: "error"; msg: string } | { t: "fatal"; msg: string };

export const viewFor = (g: Game, uid: string, now: number, online: string[]): View => {
  const me = g.players.findIndex((p) => p.uid === uid);
  return {
    now, status: g.status, me, turn: g.turn,
    players: g.players.map((p) => ({ name: p.name, av: p.av ?? null, online: online.includes(p.uid), strikes: p.strikes, again: p.again })),
    board: g.board, deadline: g.deadline, winner: g.winner, why: g.why, last: g.last,
    check: g.status === "playing" && inCheck(g.board, S(g.turn)),
    moves: g.status === "playing" && g.turn === me ? legalMoves(g.board, S(me)) : [],
  };
};
