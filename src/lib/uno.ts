// UNO rules + game state. Pure: shared by the app (which cards are playable) and the room Durable Object (worker/src/uno), the source of truth.
// No imports on purpose. House rules: none (no stacking / jump-in / 7-0), no Wild Draw 4 challenge (the server only lets it be played when legal).

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 6;
export const HAND = 7;
export const TURN_MS = 30_000;
export const MAX_STRIKES = 3;
export const CHAT_MAX = 100;
export const CHAT_GAP_MS = 3000;
export const CHAT_KEEP = 40;
export const ROOM_TAKEN = "รหัสห้องนี้ถูกใช้แล้ว";

export type Color = "r" | "y" | "g" | "b";
export const COLORS: Color[] = ["r", "y", "g", "b"];
/** "0".."9" digits, "S" skip, "R" reverse, "+2" draw two, "W" wild, "+4" wild draw four. Wilds have colour "w". */
export interface Card { id: number; c: Color | "w"; k: string }

export const newDeck = (rng: () => number): Card[] => {
  const kinds: [string, Color | "w"][] = [];
  for (const c of COLORS) {
    kinds.push(["0", c]);
    for (const k of ["1", "2", "3", "4", "5", "6", "7", "8", "9", "S", "R", "+2"]) kinds.push([k, c], [k, c]);
  }
  for (let i = 0; i < 4; i++) kinds.push(["W", "w"], ["+4", "w"]);
  return shuffle(kinds.map(([k, c], id) => ({ id, c, k })), rng);
};

function shuffle<T>(a: T[], rng: () => number): T[] {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/** Can `card` go on `top` (whose colour in force is `color`)? A Wild Draw 4 is legal only with no card of that colour in hand. */
export function playable(hand: Card[], card: Card, top: Card, color: Color): boolean {
  if (card.k === "+4") return !hand.some((x) => x.c === color);
  return card.c === "w" || card.c === color || card.k === top.k;
}

// ---- the game ----
export interface Player { uid: string; name: string; av: string | null; hand: Card[]; strikes: number; said: boolean; chatAt: number }
export interface ChatMsg { uid: string; name: string; text: string; at: number }
export interface Game {
  status: "lobby" | "playing" | "ended";
  owner: string;
  players: Player[];
  deck: Card[];
  discard: Card[];
  color: Color;
  dir: 1 | -1;
  turn: number;
  /** The card just drawn this turn (the only one that may still be played); null = nothing drawn yet. */
  drew: number | null;
  /** Someone holding one card who has not called UNO: anyone else may catch them until the next turn ends. */
  unoTarget: string | null;
  deadline: number;
  winner: string | null;
  last: string;
  chat: ChatMsg[];
}

const lobby = (owner: string, players: Player[]): Game => ({
  status: "lobby", owner, players, deck: [], discard: [], color: "r", dir: 1, turn: 0, drew: null, unoTarget: null, deadline: 0, winner: null, last: "", chat: [],
});
const mk = (uid: string, name: string, av: string | null): Player => ({ uid, name, av, hand: [], strikes: 0, said: false, chatAt: 0 });

export const newLobby = (uid: string, name: string, av: string | null = null): Game => lobby(uid, [mk(uid, name, av)]);

export function addPlayer(g: Game, uid: string, name: string, av: string | null = null): string | null {
  if (g.players.some((p) => p.uid === uid)) return null;
  if (g.status !== "lobby") return "เกมเริ่มไปแล้ว";
  if (g.players.length >= MAX_PLAYERS) return "ห้องเต็มแล้ว";
  g.players.push(mk(uid, name, av));
  return null;
}

const cur = (g: Game) => g.players[g.turn]!;
const step = (g: Game, from: number, n = 1) => (((from + g.dir * n) % g.players.length) + g.players.length) % g.players.length;
export const topCard = (g: Game) => g.discard[g.discard.length - 1]!;

/** Draws up to n cards (reshuffling the discard pile under its top card when the deck runs out); fewer if there are none left. */
function draw(g: Game, p: Player, n: number, rng: () => number): Card[] {
  const got: Card[] = [];
  while (got.length < n) {
    if (!g.deck.length) {
      if (g.discard.length < 2) break;
      const top = g.discard.pop()!;
      g.deck = shuffle(g.discard, rng);
      g.discard = [top];
    }
    got.push(g.deck.pop()!);
  }
  p.hand.push(...got);
  if (got.length) p.said = false;
  return got;
}

function advance(g: Game, now: number, by = 1) {
  g.turn = step(g, g.turn, by);
  g.drew = null;
  g.unoTarget = null;
  g.deadline = now + TURN_MS;
}

/** After `card` was played (or flipped first): Skip / Reverse / Draw 2 / Wild Draw 4 decide who is next. */
function resolve(g: Game, card: Card, now: number, rng: () => number) {
  const next = () => g.players[step(g, g.turn)]!;
  if (card.k === "S") { g.last = `${next().name} ถูกข้ามตา`; advance(g, now, 2); }
  else if (card.k === "R") {
    g.dir = g.dir === 1 ? -1 : 1;
    // two players: Reverse acts as Skip
    if (g.players.length === 2) { g.last = `${next().name} ถูกข้ามตา`; advance(g, now, 2); } else { g.last = "เปลี่ยนทิศ"; advance(g, now); }
  } else if (card.k === "+2" || card.k === "+4") {
    const n = card.k === "+2" ? 2 : 4;
    const victim = next();
    draw(g, victim, n, rng);
    g.last = `${victim.name} จั่ว ${n} ใบและถูกข้ามตา`;
    advance(g, now, 2);
  } else advance(g, now);
}

export function startGame(g: Game, uid: string, rng: () => number, now: number): string | null {
  if (uid !== g.owner) return "เฉพาะเจ้าของห้อง";
  if (g.status !== "lobby") return "เกมเริ่มไปแล้ว";
  if (g.players.length < MIN_PLAYERS) return "ต้องมีผู้เล่นอย่างน้อย 2 คน";
  g.deck = newDeck(rng);
  for (const p of g.players) { p.hand = []; p.strikes = 0; p.said = false; draw(g, p, HAND, rng); }
  // a Wild Draw 4 cannot open the game: put it back and flip again
  let first = g.deck.pop()!;
  while (first.k === "+4") { g.deck = shuffle([first, ...g.deck], rng); first = g.deck.pop()!; }
  g.discard = [first];
  g.color = first.c === "w" ? COLORS[Math.floor(rng() * 4)]! : first.c;
  g.dir = 1;
  g.status = "playing";
  g.winner = null;
  g.turn = g.players.length - 1; // as if the last seat had just played the opening card
  g.last = "เริ่มเกม";
  resolve(g, first, now, rng);
  return null;
}

const turnOf = (g: Game, uid: string): Player | string => {
  if (g.status !== "playing") return "เกมไม่ได้เล่นอยู่";
  const p = cur(g);
  return p.uid === uid ? p : "ยังไม่ถึงตาคุณ";
};

export function play(g: Game, uid: string, cardId: number, chosen: Color | undefined, rng: () => number, now: number): string | null {
  const p = turnOf(g, uid);
  if (typeof p === "string") return p;
  const card = p.hand.find((c) => c.id === cardId);
  if (!card) return "ไม่มีไพ่ใบนี้";
  if (g.drew !== null && g.drew !== card.id) return "จั่วแล้ว ลงได้เฉพาะใบที่จั่วมา";
  if (!playable(p.hand, card, topCard(g), g.color)) return card.k === "+4" ? "ลง +4 ได้เมื่อไม่มีไพ่สีเดียวกับกองกลางเท่านั้น" : "ลงไพ่ใบนี้ไม่ได้";
  if (card.c === "w" && !(chosen && COLORS.includes(chosen))) return "เลือกสี";
  p.hand = p.hand.filter((c) => c !== card);
  g.discard.push(card);
  g.color = card.c === "w" ? chosen! : card.c;
  p.strikes = 0;
  g.last = `${p.name} ลง ${label(card)}`;
  if (!p.hand.length) {
    g.status = "ended"; g.winner = p.uid; g.deadline = 0; g.drew = null; g.unoTarget = null;
    g.last = `${p.name} ชนะ!`;
    return null;
  }
  resolve(g, card, now, rng);
  if (p.hand.length === 1 && !p.said) g.unoTarget = p.uid;
  return null;
}

/** Draw one card; if it can be played the turn stays (play it or pass), otherwise the turn ends. */
export function drawCard(g: Game, uid: string, rng: () => number, now: number): string | null {
  const p = turnOf(g, uid);
  if (typeof p === "string") return p;
  if (g.drew !== null) return "จั่วแล้ว";
  const [c] = draw(g, p, 1, rng);
  g.last = `${p.name} จั่วไพ่`;
  if (c && playable(p.hand, c, topCard(g), g.color)) g.drew = c.id;
  else advance(g, now);
  return null;
}

export function pass(g: Game, uid: string, now: number): string | null {
  const p = turnOf(g, uid);
  if (typeof p === "string") return p;
  if (g.drew === null) return "ต้องจั่วไพ่ก่อน";
  g.last = `${p.name} ไม่ลงไพ่`;
  advance(g, now);
  return null;
}

/** Time ran out: draw one (if nothing was drawn yet) and the turn ends. Three in a row and the player is kicked. */
export function timeout(g: Game, now: number, rng: () => number): void {
  if (g.status !== "playing") return;
  const p = cur(g);
  if (g.drew === null) draw(g, p, 1, rng);
  g.last = `${p.name} หมดเวลา`;
  if (++p.strikes >= MAX_STRIKES) return void kick(g, p.uid, now, rng);
  advance(g, now);
}

/** Removes a player mid-game: their cards go back under the deck; one player left = that player wins. */
export function kick(g: Game, uid: string, now: number, rng: () => number) {
  const idx = g.players.findIndex((p) => p.uid === uid);
  if (idx < 0) return;
  const wasTurn = idx === g.turn;
  const nextUid = g.players[step(g, idx)]!.uid;
  const turnUid = g.players[g.turn]!.uid;
  g.deck = shuffle([...g.deck, ...g.players[idx]!.hand], rng);
  g.players.splice(idx, 1);
  if (g.unoTarget === uid) g.unoTarget = null;
  if (g.owner === uid) g.owner = g.players[0]!.uid;
  g.last = `${g.last} · ถูกเตะออก`;
  if (g.players.length === 1) { g.status = "ended"; g.winner = g.players[0]!.uid; g.deadline = 0; g.drew = null; g.last = "เหลือผู้เล่นคนเดียว"; return; }
  g.turn = g.players.findIndex((p) => p.uid === (wasTurn ? nextUid : turnUid));
  if (wasTurn) { g.drew = null; g.deadline = now + TURN_MS; }
}

export function sayUno(g: Game, uid: string): string | null {
  const p = g.players.find((x) => x.uid === uid);
  if (!p || g.status !== "playing") return "เกมไม่ได้เล่นอยู่";
  if (p.hand.length > 2) return "ยังมีไพ่มากกว่า 2 ใบ";
  p.said = true;
  if (g.unoTarget === uid) g.unoTarget = null;
  return null;
}

export function catchUno(g: Game, uid: string, rng: () => number): string | null {
  if (g.status !== "playing") return "เกมไม่ได้เล่นอยู่";
  const target = g.players.find((p) => p.uid === g.unoTarget);
  if (!target || target.uid === uid) return "ไม่มีใครให้จับ";
  draw(g, target, 2, rng);
  g.unoTarget = null;
  g.last = `${target.name} ลืมเรียก UNO จั่ว 2 ใบ`;
  return null;
}

/** Back to the lobby with whoever is still connected. The owner restarts; if the owner is gone the first player to ask takes over. */
export function rematch(g: Game, uid: string, online: string[]): string | null {
  if (g.status !== "ended") return "เกมยังไม่จบ";
  if (uid !== g.owner && online.includes(g.owner)) return "เฉพาะเจ้าของห้อง";
  const players = g.players.filter((p) => online.includes(p.uid)).map((p) => mk(p.uid, p.name, p.av ?? null));
  Object.assign(g, lobby(uid, players));
  return null;
}

export function chat(g: Game, uid: string, raw: string, now: number): string | null {
  const p = g.players.find((x) => x.uid === uid);
  if (!p) return "ไม่ได้อยู่ในห้อง";
  const text = raw.replace(/\s+/g, " ").trim();
  if (!text || [...text].length > CHAT_MAX) return `พิมพ์ 1-${CHAT_MAX} ตัวอักษร`;
  if (now - p.chatAt < CHAT_GAP_MS) return "ส่งเร็วเกินไป";
  p.chatAt = now;
  g.chat.push({ uid, name: p.name, text, at: now });
  if (g.chat.length > CHAT_KEEP) g.chat.splice(0, g.chat.length - CHAT_KEEP);
  return null;
}

export const label = (c: Card) => (c.k === "W" ? "เปลี่ยนสี" : c.k === "+4" ? "+4 เปลี่ยนสี" : c.k === "S" ? "ข้าม" : c.k === "R" ? "กลับทิศ" : c.k);

// ---- wire format ----
export interface View {
  status: Game["status"];
  owner: string;
  me: string;
  players: { uid: string; name: string; av: string | null; count: number; online: boolean; said: boolean }[];
  top: Card | null;
  color: Color;
  dir: 1 | -1;
  deck: number;
  turn: number;
  drew: number | null;
  unoTarget: string | null;
  deadline: number;
  now: number;
  hand: Card[];
  winner: string | null;
  last: string;
  chat: ChatMsg[];
}

export type ClientMsg =
  | { t: "start" }
  | { t: "play"; id: number; color?: Color }
  | { t: "draw" }
  | { t: "pass" }
  | { t: "uno" }
  | { t: "catch" }
  | { t: "again" }
  | { t: "chat"; text: string };
export type ServerMsg = { t: "state"; view: View } | { t: "error"; msg: string } | { t: "fatal"; msg: string };

export const viewFor = (g: Game, uid: string, now: number, online: string[]): View => ({
  status: g.status,
  owner: g.owner,
  me: uid,
  players: g.players.map((p) => ({ uid: p.uid, name: p.name, av: p.av ?? null, count: p.hand.length, online: online.includes(p.uid), said: p.said })),
  top: g.discard.length ? topCard(g) : null,
  color: g.color,
  dir: g.dir,
  deck: g.deck.length,
  turn: g.turn,
  drew: g.drew,
  unoTarget: g.unoTarget,
  deadline: g.deadline,
  now,
  hand: g.players.find((p) => p.uid === uid)?.hand ?? [],
  winner: g.winner,
  last: g.last,
  chat: g.chat,
});
