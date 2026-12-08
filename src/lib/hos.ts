// Thai checkers (หมากฮอสไทย) rules + game state. Pure: shared by the app (which squares can be tapped) and the room Durable Object (worker/src/hos), the source of truth.
// No imports on purpose. 8x8, 8 men a side on the two back rows. A man steps AND captures diagonally forward only; a king (ฮอส) slides and captures any distance.
// Capture is compulsory but any capture may be chosen (no majority rule); a chain must be finished; captured men leave the board only when the chain ends (so nothing is jumped twice).
// ponytail: draw = 40 plies with no capture and no man move (Thai counting rules for lone kings not implemented); a king may land on any free square behind a jumped piece.

export const TURN_MS = 30_000;
export const MAX_STRIKES = 3;
export const QUIET_MAX = 40;
export const ROOM_TAKEN = "รหัสห้องนี้ถูกใช้แล้ว";

/** "a" = bottom side (moves up, owner of the room on the first game), "b" = top side. Capital = king. */
export type Cell = "" | "a" | "A" | "b" | "B";
type Side = "a" | "b";
export interface Move { path: number[]; caps: number[] }

const side = (c: Cell): Side | "" => (c ? (c.toLowerCase() as Side) : "");
const at = (r: number, c: number) => (r >= 0 && r < 8 && c >= 0 && c < 8 ? r * 8 + c : -1);
const DIRS = [[-1, -1], [-1, 1], [1, -1], [1, 1]] as const;

export const newBoard = (): Cell[] => Array.from({ length: 64 }, (_, i) => {
  const r = i >> 3;
  return (r + (i & 7)) % 2 === 0 ? "" : r < 2 ? "b" : r > 5 ? "a" : "";
});

function jumps(b: Cell[], from: number, s: Side, king: boolean, path: number[], caps: number[], out: Move[]) {
  const fwd = s === "a" ? -1 : 1;
  let more = false;
  for (const [dr, dc] of DIRS) {
    if (!king && dr !== fwd) continue;
    let r = (from >> 3) + dr, c = (from & 7) + dc, i = at(r, c);
    while (king && i >= 0 && !b[i]) { r += dr; c += dc; i = at(r, c); }
    if (i < 0 || !b[i] || side(b[i]!) === s || caps.includes(i)) continue;
    r += dr; c += dc;
    for (let l = at(r, c); l >= 0 && !b[l]; r += dr, c += dc, l = at(r, c)) {
      more = true;
      jumps(b, l, s, king, [...path, l], [...caps, i], out);
      if (!king) break;
    }
  }
  if (!more && caps.length) out.push({ path, caps });
}

/** All legal moves for `s`: the captures if there are any, otherwise the plain steps. */
export function legalMoves(board: Cell[], s: Side): Move[] {
  const caps: Move[] = [], steps: Move[] = [];
  const fwd = s === "a" ? -1 : 1;
  board.forEach((cell, from) => {
    if (side(cell) !== s) return;
    const king = cell !== s;
    const b = board.slice();
    b[from] = "";
    jumps(b, from, s, king, [from], [], caps);
    for (const [dr, dc] of DIRS) {
      if (!king && dr !== fwd) continue;
      let r = (from >> 3) + dr, c = (from & 7) + dc;
      for (let i = at(r, c); i >= 0 && !b[i]; r += dr, c += dc, i = at(r, c)) {
        steps.push({ path: [from, i], caps: [] });
        if (!king) break;
      }
    }
  });
  return caps.length ? caps : steps;
}

export function applyMove(board: Cell[], m: Move): Cell[] {
  const b = board.slice();
  const from = m.path[0]!, to = m.path[m.path.length - 1]!;
  const piece = b[from]!;
  b[from] = "";
  for (const i of m.caps) b[i] = "";
  b[to] = piece === "a" && to >> 3 === 0 ? "A" : piece === "b" && to >> 3 === 7 ? "B" : piece;
  return b;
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
  /** Plies since the last capture or man move. */
  quiet: number;
  /** Path of the move just played, for highlighting. */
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
  const mover = g.turn;
  const man = g.board[m.path[0]!] === S(mover);
  g.board = applyMove(g.board, m);
  g.last = m.path;
  g.quiet = m.caps.length || man ? 0 : g.quiet + 1;
  g.turn = (1 - mover) as 0 | 1;
  g.deadline = now + TURN_MS;
  if (!legalMoves(g.board, S(g.turn)).length) finish(g, mover, g.board.some((c) => side(c) === S(g.turn)) ? "อีกฝ่ายไม่มีทางเดิน" : "กินหมากหมดกระดาน");
  else if (g.quiet >= QUIET_MAX) finish(g, null, "ไม่มีการกินหรือเดินเม็ดนาน 40 ตา");
}

export function move(g: Game, uid: string, path: unknown, now: number): string | null {
  if (g.status !== "playing") return "เกมไม่ได้กำลังเล่นอยู่";
  if (g.players[g.turn]!.uid !== uid) return "ยังไม่ถึงตาคุณ";
  const key = JSON.stringify(path);
  const m = legalMoves(g.board, S(g.turn)).find((x) => JSON.stringify(x.path) === key);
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
  /** Legal move paths, only on my turn. */
  moves: number[][];
}

export type ClientMsg = { t: "move"; path: number[] } | { t: "resign" } | { t: "again" };
export type ServerMsg = { t: "state"; view: View } | { t: "error"; msg: string } | { t: "fatal"; msg: string };

export const viewFor = (g: Game, uid: string, now: number, online: string[]): View => {
  const me = g.players.findIndex((p) => p.uid === uid);
  return {
    now, status: g.status, me, turn: g.turn,
    players: g.players.map((p) => ({ name: p.name, av: p.av ?? null, online: online.includes(p.uid), strikes: p.strikes, again: p.again })),
    board: g.board, deadline: g.deadline, winner: g.winner, why: g.why, last: g.last,
    moves: g.status === "playing" && g.turn === me ? legalMoves(g.board, S(me)).map((m) => m.path) : [],
  };
};
