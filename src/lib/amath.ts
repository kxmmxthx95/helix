// A-Math (เอแมท) rules + game state. Pure: shared by the app (live move preview) and the room Durable Object (worker/src/amath), which is the source of truth.
// No imports on purpose. Fractions are exact (bigint), never floats, so 1÷3×3=1 is true.

export const SIZE = 15;
export const CENTER = 7 * SIZE + 7;
export const RACK = 8;
export const BINGO = 40;
export const TURN_MS = 120_000;
export const MAX_PLAYERS = 4;
export const ROOM_TAKEN = "รหัสห้องนี้ถูกใช้แล้ว";

// Printed faces: "0".."20", + - * / =, the choice tiles "+-" and "*" "/" together ("*/"), and the blank "?".
export interface Tile { id: number; sym: string }
export interface Cell { id: number; face: string; pts: number }
export interface Placement { r: number; c: number; id: number; as?: string }

const NUMS = Array.from({ length: 21 }, (_, i) => String(i));
const OPS = ["+", "-", "*", "/"];
export const CHOICES: Record<string, string[]> = { "+-": ["+", "-"], "*/": ["*", "/"], "?": [...NUMS, ...OPS, "="] };

// [symbol, copies, points]
const DIST: [string, number, number][] = [
  ["0", 5, 1], ["1", 6, 1], ["2", 6, 1], ["3", 5, 1], ["4", 5, 2], ["5", 4, 2], ["6", 4, 2], ["7", 4, 2], ["8", 4, 2], ["9", 4, 2],
  ["10", 2, 3], ["11", 1, 4], ["12", 2, 3], ["13", 1, 6], ["14", 1, 4], ["15", 1, 4], ["16", 1, 4], ["17", 1, 6], ["18", 1, 4], ["19", 1, 7], ["20", 1, 5],
  ["+", 4, 2], ["-", 4, 2], ["+-", 5, 1], ["*", 4, 2], ["/", 4, 2], ["*/", 4, 1], ["=", 11, 1], ["?", 4, 0],
];
export const TILE_PTS: Record<string, number> = Object.fromEntries(DIST.map(([s, , p]) => [s, p]));

export const newBag = (rng: () => number): Tile[] => shuffle(DIST.flatMap(([sym, n]) => Array(n).fill(sym) as string[]).map((sym, id) => ({ id, sym })), rng);

function shuffle<T>(a: T[], rng: () => number): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

// One quadrant (rows/cols 0..7); mirrored to the other three. 3E/2E multiply the whole equation, 3P/2P a single tile.
const QUADRANT = [
  "3E . . 2P . . . 3E",
  ". 2E . . 3P . . .",
  ". . 2E . . 2P . .",
  "2P . . 2E . . 3P .",
  ". 3P . . 2E . . 2P",
  ". . 2P . . 2E . .",
  ". . . 3P . . 2E .",
  "3E . . 2P . . . .",
].map((row) => row.split(" "));
export const PREMIUM: string[] = Array.from({ length: SIZE * SIZE }, (_, i) => {
  const r = Math.floor(i / SIZE), c = i % SIZE;
  const v = QUADRANT[r <= 7 ? r : 14 - r]![c <= 7 ? c : 14 - c]!;
  return v === "." ? "" : v;
});

// ---- exact fractions ----
type Q = { n: bigint; d: bigint };
const gcd = (a: bigint, b: bigint): bigint => (b === 0n ? (a < 0n ? -a : a) : gcd(b, a % b));
const q = (n: bigint, d: bigint): Q => { const g = gcd(n, d) || 1n; return d < 0n ? { n: -n / g, d: -d / g } : { n: n / g, d: d / g }; };
const apply = (a: Q, op: string, b: Q): Q | null =>
  op === "+" ? q(a.n * b.d + b.n * a.d, a.d * b.d)
  : op === "-" ? q(a.n * b.d - b.n * a.d, a.d * b.d)
  : op === "*" ? q(a.n * b.n, a.d * b.d)
  : b.n === 0n ? null : q(a.n * b.d, a.d * b.n);

const isNum = (f: string) => /^\d+$/.test(f);

/** One side of an equation: digit tiles side by side form a multi-digit number (a 10–20 tile cannot join others, no leading zero), × ÷ before + −. */
function side(faces: string[]): Q | null {
  const toks: (Q | string)[] = [];
  for (let i = 0; i < faces.length; ) {
    if (!isNum(faces[i]!)) { toks.push(faces[i]!); i++; continue; }
    let j = i;
    while (j < faces.length && isNum(faces[j]!)) j++;
    const run = faces.slice(i, j);
    if (run.length > 1 && (run.some((f) => f.length > 1) || run[0] === "0")) return null;
    toks.push(q(BigInt(run.join("")), 1n));
    i = j;
  }
  if (toks.length % 2 === 0) return null;
  for (let i = 0; i < toks.length; i++) if ((i % 2 === 0) !== (typeof toks[i] !== "string")) return null;
  const pass = (ops: string[]) => {
    for (let i = 1; i < toks.length; ) {
      if (!ops.includes(toks[i] as string)) { i += 2; continue; }
      const v = apply(toks[i - 1] as Q, toks[i] as string, toks[i + 1] as Q);
      if (!v) return false;
      toks.splice(i - 1, 3, v);
    }
    return true;
  };
  if (!pass(["*", "/"]) || !pass(["+", "-"])) return null;
  return toks[0] as Q;
}

/** True when the faces form an equation: at least one `=`, every side valid, all sides equal. */
export function isEquation(faces: string[]): boolean {
  const sides: string[][] = [[]];
  for (const f of faces) f === "=" ? sides.push([]) : sides[sides.length - 1]!.push(f);
  if (sides.length < 2) return false;
  const vals = sides.map(side);
  return vals.every((v) => v && v.n === vals[0]!.n && v.d === vals[0]!.d);
}

export const showFace = (f: string) => ({ "*": "×", "/": "÷", "-": "−", "+-": "±", "*/": "×÷", "?": "" })[f] ?? f;

// ---- one move ----
export type MoveResult = { ok: true; score: number; bonus: boolean; cells: { idx: number; cell: Cell }[] } | { ok: false; error: string };
const bad = (error: string): MoveResult => ({ ok: false, error });

export function checkMove(board: (Cell | null)[], rack: Tile[], placements: Placement[]): MoveResult {
  if (!placements.length) return bad("ยังไม่ได้วางตัวใด");
  const byId = new Map(rack.map((t) => [t.id, t]));
  const next = board.slice();
  const fresh = new Map<number, Cell>();
  for (const p of placements) {
    const t = byId.get(p.id);
    if (!t || !Number.isInteger(p.r) || !Number.isInteger(p.c) || p.r < 0 || p.c < 0 || p.r >= SIZE || p.c >= SIZE) return bad("วางไม่ถูกต้อง");
    const idx = p.r * SIZE + p.c;
    if (next[idx] || fresh.has(idx) || [...fresh.values()].some((c) => c.id === t.id)) return bad("ช่องนี้ไม่ว่าง");
    const opts = CHOICES[t.sym];
    if (opts ? !p.as || !opts.includes(p.as) : p.as !== undefined && p.as !== t.sym) return bad("ต้องเลือกค่าของตัวนี้");
    const cell = { id: t.id, face: opts ? p.as! : t.sym, pts: TILE_PTS[t.sym]! };
    fresh.set(idx, cell);
    next[idx] = cell;
  }
  const rows = new Set(placements.map((p) => p.r)), cols = new Set(placements.map((p) => p.c));
  if (rows.size > 1 && cols.size > 1) return bad("ต้องวางในแถวหรือคอลัมน์เดียวกัน");
  const idxs = [...fresh.keys()];
  const first = board.every((c) => !c);
  if (first && !fresh.has(CENTER)) return bad("ตาแรกต้องวางทับช่องกลาง");

  // every cell between the first and last new tile must be filled
  const step = rows.size === 1 ? 1 : SIZE;
  for (let i = Math.min(...idxs); i <= Math.max(...idxs); i += step) if (!next[i]) return bad("วางต้องติดกัน ห้ามเว้นช่อง");

  // every run of 2+ tiles that contains a new tile must be an equation
  const runs = new Map<string, number[]>();
  for (const idx of idxs) {
    for (const s of [1, SIZE]) {
      const along = (i: number, d: number) => (s === 1 ? Math.floor((i + d) / SIZE) === Math.floor(i / SIZE) && i + d >= 0 : i + d >= 0 && i + d < SIZE * SIZE);
      let a = idx;
      while (along(a, -s) && next[a - s]) a -= s;
      let z = idx;
      while (along(z, s) && next[z + s]) z += s;
      if (z === a) continue;
      const run: number[] = [];
      for (let i = a; i <= z; i += s) run.push(i);
      runs.set(`${s}:${a}`, run);
    }
  }
  if (!runs.size) return bad("ต้องต่อเป็นสมการอย่างน้อย 3 ตัว");
  if (!first && ![...runs.values()].some((r) => r.some((i) => !fresh.has(i)))) return bad("ต้องต่อกับตัวที่อยู่บนกระดาน");

  let score = 0;
  for (const run of runs.values()) {
    if (!isEquation(run.map((i) => next[i]!.face))) return bad(`${run.map((i) => showFace(next[i]!.face)).join(" ")} ไม่ใช่สมการที่ถูกต้อง`);
    let sum = 0, mult = 1;
    for (const i of run) {
      const c = next[i]!;
      const prem = fresh.has(i) ? PREMIUM[i]! : "";
      sum += c.pts * (prem === "2P" ? 2 : prem === "3P" ? 3 : 1);
      if (prem === "2E") mult *= 2;
      if (prem === "3E") mult *= 3;
    }
    score += sum * mult;
  }
  const bonus = placements.length === RACK;
  return { ok: true, score: score + (bonus ? BINGO : 0), bonus, cells: [...fresh].map(([idx, cell]) => ({ idx, cell })) };
}

// ---- the game ----
export interface Player { uid: string; name: string; av: string | null; rack: Tile[]; score: number }
export interface Game {
  status: "lobby" | "playing" | "ended";
  owner: string;
  players: Player[];
  board: (Cell | null)[];
  bag: Tile[];
  turn: number;
  /** Turns in a row that were not a play (pass, swap, timeout): two full rounds end the game. */
  stall: number;
  deadline: number;
  last: string;
}

export const newLobby = (uid: string, name: string, av: string | null = null): Game => ({
  status: "lobby", owner: uid, players: [{ uid, name, av, rack: [], score: 0 }], board: Array(SIZE * SIZE).fill(null), bag: [], turn: 0, stall: 0, deadline: 0, last: "",
});

export function addPlayer(g: Game, uid: string, name: string, av: string | null = null): string | null {
  if (g.players.some((p) => p.uid === uid)) return null;
  if (g.status !== "lobby") return "เกมเริ่มไปแล้ว";
  if (g.players.length >= MAX_PLAYERS) return "ห้องเต็มแล้ว";
  g.players.push({ uid, name, av, rack: [], score: 0 });
  return null;
}

const rackPts = (p: Player) => p.rack.reduce((s, t) => s + TILE_PTS[t.sym]!, 0);
const refill = (g: Game, p: Player) => { while (p.rack.length < RACK && g.bag.length) p.rack.push(g.bag.pop()!); };

export function startGame(g: Game, uid: string, rng: () => number, now: number): string | null {
  if (uid !== g.owner) return "เฉพาะเจ้าของห้อง";
  if (g.status !== "lobby") return "เกมเริ่มไปแล้ว";
  if (g.players.length < 2) return "ต้องมีผู้เล่นอย่างน้อย 2 คน";
  g.bag = newBag(rng);
  g.players.forEach((p) => refill(g, p));
  g.status = "playing";
  g.turn = Math.floor(rng() * g.players.length);
  g.deadline = now + TURN_MS;
  g.last = `${g.players[g.turn]!.name} เริ่มก่อน`;
  return null;
}

const turnOf = (g: Game, uid: string): Player | string => {
  if (g.status !== "playing") return "เกมไม่ได้เล่นอยู่";
  const p = g.players[g.turn]!;
  return p.uid === uid ? p : "ยังไม่ถึงตาคุณ";
};

function advance(g: Game, now: number) {
  g.turn = (g.turn + 1) % g.players.length;
  g.deadline = now + TURN_MS;
}

/** Ends the game; `goOut` = the player who emptied their rack (collects everyone's leftovers), null = nobody did (all lose their own leftovers). */
function finish(g: Game, goOut: string | null) {
  const total = g.players.reduce((s, p) => s + rackPts(p), 0);
  for (const p of g.players) p.score += goOut === p.uid ? total - rackPts(p) : -rackPts(p);
  g.status = "ended";
  g.deadline = 0;
}

export function play(g: Game, uid: string, placements: Placement[], now: number): string | null {
  const p = turnOf(g, uid);
  if (typeof p === "string") return p;
  const m = checkMove(g.board, p.rack, placements);
  if (!m.ok) return m.error;
  for (const { idx, cell } of m.cells) g.board[idx] = cell;
  const used = new Set(placements.map((x) => x.id));
  p.rack = p.rack.filter((t) => !used.has(t.id));
  refill(g, p);
  p.score += m.score;
  g.stall = 0;
  g.last = `${p.name} +${m.score}${m.bonus ? " (ใช้ครบ 8 ตัว)" : ""}`;
  if (!p.rack.length) finish(g, p.uid);
  else advance(g, now);
  return null;
}

function skip(g: Game, p: Player, now: number, what: string) {
  g.last = `${p.name} ${what}`;
  if (++g.stall >= g.players.length * 2) finish(g, null);
  else advance(g, now);
}

export function pass(g: Game, uid: string, now: number, timeout = false): string | null {
  const p = turnOf(g, uid);
  if (typeof p === "string") return p;
  skip(g, p, now, timeout ? "หมดเวลา" : "ข้ามตา");
  return null;
}

export function swap(g: Game, uid: string, ids: number[], rng: () => number, now: number): string | null {
  const p = turnOf(g, uid);
  if (typeof p === "string") return p;
  const out = p.rack.filter((t) => ids.includes(t.id));
  if (!out.length || out.length !== new Set(ids).size) return "เลือกตัวที่จะสลับ";
  if (g.bag.length < out.length) return "ตัวในกองไม่พอ";
  p.rack = p.rack.filter((t) => !ids.includes(t.id));
  refill(g, p);
  g.bag = shuffle([...g.bag, ...out], rng);
  skip(g, p, now, `สลับ ${out.length} ตัว`);
  return null;
}

export function endEarly(g: Game, uid: string): string | null {
  if (uid !== g.owner) return "เฉพาะเจ้าของห้อง";
  if (g.status !== "playing") return "เกมไม่ได้เล่นอยู่";
  g.status = "ended";
  g.deadline = 0;
  g.last = "เจ้าของห้องจบเกม";
  return null;
}

// ---- wire format ----
export interface View {
  status: Game["status"];
  owner: string;
  me: string;
  players: { uid: string; name: string; av: string | null; score: number; count: number; online: boolean }[];
  board: (Cell | null)[];
  bag: number;
  turn: number;
  deadline: number;
  now: number;
  rack: Tile[];
  last: string;
}

export type ClientMsg =
  | { t: "start" }
  | { t: "play"; placements: Placement[] }
  | { t: "swap"; ids: number[] }
  | { t: "pass" }
  | { t: "end" };
export type ServerMsg = { t: "state"; view: View } | { t: "error"; msg: string } | { t: "fatal"; msg: string };

export const viewFor = (g: Game, uid: string, now: number, online: string[]): View => ({
  status: g.status,
  owner: g.owner,
  me: uid,
  players: g.players.map((p) => ({ uid: p.uid, name: p.name, av: p.av ?? null, score: p.score, count: p.rack.length, online: online.includes(p.uid) })),
  board: g.board,
  bag: g.bag.length,
  turn: g.turn,
  deadline: g.deadline,
  now,
  rack: g.players.find((p) => p.uid === uid)?.rack ?? [],
  last: g.last,
});
