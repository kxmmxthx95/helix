import { describe, expect, it } from "vitest";
import { MAX_PLAYERS, TURN_MS, addPlayer, catchUno, chat, drawCard, kick, newDeck, newLobby, pass, play, playable, rematch, sayUno, startGame, timeout, topCard, viewFor, type Card, type Color, type Game } from "./uno";

const rng = () => 0.37;
const card = (id: number, c: Card["c"], k: string): Card => ({ id, c, k });

/** A running game with exact hands; `top`/`color` is the discard, player 0 is on turn, deck is a plain pile. */
function setup(hands: Card[][], top = card(900, "r", "5"), color: Color = "r"): Game {
  const g = newLobby("p0", "A");
  hands.forEach((_, i) => i && addPlayer(g, `p${i}`, String.fromCharCode(65 + i)));
  g.players.forEach((p, i) => (p.hand = hands[i]!));
  g.status = "playing";
  g.discard = [top];
  g.color = color;
  g.deck = Array.from({ length: 30 }, (_, i) => card(100 + i, "b", "1"));
  g.turn = 0;
  g.deadline = 1;
  return g;
}

describe("deck", () => {
  it("has the 108 standard cards", () => {
    const d = newDeck(rng);
    expect(d).toHaveLength(108);
    expect(new Set(d.map((c) => c.id)).size).toBe(108);
    expect(d.filter((c) => c.k === "0")).toHaveLength(4);
    expect(d.filter((c) => c.k === "7")).toHaveLength(8);
    expect(d.filter((c) => c.k === "+2")).toHaveLength(8);
    expect(d.filter((c) => c.k === "W")).toHaveLength(4);
    expect(d.filter((c) => c.k === "+4")).toHaveLength(4);
  });
});

describe("playable", () => {
  const top = card(900, "r", "5");
  it("matches colour, number or wild", () => {
    expect(playable([], card(1, "r", "9"), top, "r")).toBe(true);
    expect(playable([], card(1, "b", "5"), top, "r")).toBe(true);
    expect(playable([], card(1, "b", "6"), top, "r")).toBe(false);
    expect(playable([], card(1, "w", "W"), top, "r")).toBe(true);
  });
  it("uses the colour chosen on a wild", () => {
    expect(playable([], card(1, "g", "3"), card(900, "w", "W"), "g")).toBe(true);
    expect(playable([], card(1, "r", "3"), card(900, "w", "W"), "g")).toBe(false);
  });
  it("allows +4 only with no card of the current colour", () => {
    const wd4 = card(1, "w", "+4");
    expect(playable([wd4, card(2, "r", "9")], wd4, top, "r")).toBe(false);
    expect(playable([wd4, card(2, "b", "9")], wd4, top, "r")).toBe(true);
  });
});

describe("start", () => {
  it("deals 7 each and never opens on +4", () => {
    for (let s = 0; s < 40; s++) {
      let x = s + 1;
      const r = () => ((x = (x * 16807) % 2147483647) / 2147483647);
      const g = newLobby("p0", "A");
      addPlayer(g, "p1", "B"); addPlayer(g, "p2", "C");
      expect(startGame(g, "p0", r, 0)).toBeNull();
      expect(topCard(g).k).not.toBe("+4");
      const dealt = g.players.reduce((n, p) => n + p.hand.length, 0);
      expect(dealt + g.deck.length + g.discard.length).toBe(108);
    }
  });
  it("needs the owner and 2+ players, caps at 6", () => {
    const g = newLobby("p0", "A");
    expect(startGame(g, "p0", rng, 0)).toMatch(/2/);
    addPlayer(g, "p1", "B");
    expect(startGame(g, "p1", rng, 0)).toMatch(/เจ้าของ/);
    const full = newLobby("p0", "A");
    for (let i = 1; i < MAX_PLAYERS; i++) expect(addPlayer(full, `p${i}`, "x")).toBeNull();
    expect(addPlayer(full, "late", "x")).toMatch(/เต็ม/);
  });
});

describe("play", () => {
  it("rejects illegal plays and wrong turns", () => {
    const g = setup([[card(1, "b", "6"), card(2, "r", "1")], [card(3, "r", "2")]]);
    expect(play(g, "p0", 1, undefined, rng, 0)).toMatch(/ไม่ได้/);
    expect(play(g, "p1", 3, undefined, rng, 0)).toMatch(/ตา/);
    expect(play(g, "p0", 2, undefined, rng, 0)).toBeNull();
    expect(g.turn).toBe(1);
  });
  it("wild needs a colour", () => {
    const g = setup([[card(1, "w", "W"), card(2, "r", "1")], [card(3, "r", "2"), card(4, "r", "3")], [card(5, "r", "4")]]);
    expect(play(g, "p0", 1, undefined, rng, 0)).toMatch(/สี/);
    expect(play(g, "p0", 1, "g", rng, 0)).toBeNull();
    expect(g.color).toBe("g");
  });
  it("blocks +4 while holding the colour", () => {
    const g = setup([[card(1, "w", "+4"), card(2, "r", "1")], [card(3, "r", "2")]]);
    expect(play(g, "p0", 1, "g", rng, 0)).toMatch(/\+4/);
  });
  it("skip, draw 2 and +4 skip the next player", () => {
    const hands = () => [[card(1, "r", "S"), card(2, "r", "1")], [card(3, "r", "2")], [card(4, "r", "3")]];
    let g = setup(hands());
    play(g, "p0", 1, undefined, rng, 0);
    expect(g.turn).toBe(2);
    g = setup([[card(1, "r", "+2"), card(2, "r", "1")], [card(3, "r", "2")], [card(4, "r", "3")]]);
    play(g, "p0", 1, undefined, rng, 0);
    expect(g.players[1]!.hand).toHaveLength(3);
    expect(g.turn).toBe(2);
    g = setup([[card(1, "w", "+4"), card(2, "b", "1")], [card(3, "r", "2")], [card(4, "r", "3")]]);
    play(g, "p0", 1, "b", rng, 0);
    expect(g.players[1]!.hand).toHaveLength(5);
    expect(g.turn).toBe(2);
  });
  it("reverse flips direction; with two players it acts as skip", () => {
    let g = setup([[card(1, "r", "R"), card(2, "r", "1")], [card(3, "r", "2")], [card(4, "r", "3")]]);
    play(g, "p0", 1, undefined, rng, 0);
    expect(g.dir).toBe(-1);
    expect(g.turn).toBe(2);
    g = setup([[card(1, "r", "R"), card(2, "r", "1")], [card(3, "r", "2")]]);
    play(g, "p0", 1, undefined, rng, 0);
    expect(g.turn).toBe(0);
  });
  it("emptying the hand wins, even with an action card", () => {
    const g = setup([[card(1, "r", "+2")], [card(3, "r", "2")]]);
    play(g, "p0", 1, undefined, rng, 0);
    expect(g.status).toBe("ended");
    expect(g.winner).toBe("p0");
    expect(g.players[1]!.hand).toHaveLength(1); // no penalty after the game is over
  });
});

describe("draw", () => {
  it("keeps the turn when the drawn card can be played, else passes", () => {
    const g = setup([[card(1, "b", "6")], [card(3, "r", "2")]]);
    g.deck = [card(50, "b", "1"), card(51, "r", "9")];
    expect(drawCard(g, "p0", rng, 0)).toBeNull(); // r9 playable
    expect(g.turn).toBe(0);
    expect(g.drew).toBe(51);
    expect(drawCard(g, "p0", rng, 0)).toMatch(/จั่วแล้ว/);
    expect(play(g, "p0", 1, undefined, rng, 0)).toMatch(/ใบที่จั่ว/);
    expect(pass(g, "p0", 0)).toBeNull();
    expect(g.turn).toBe(1);
    g.deck = [card(60, "b", "7")];
    drawCard(g, "p1", rng, 0); // unplayable: turn moves on by itself
    expect(g.turn).toBe(0);
  });
  it("cannot pass without drawing", () => {
    const g = setup([[card(1, "b", "6")], [card(3, "r", "2")]]);
    expect(pass(g, "p0", 0)).toMatch(/จั่ว/);
  });
  it("reshuffles the discard pile under its top card when the deck is empty", () => {
    const g = setup([[card(1, "b", "6")], [card(3, "r", "2")]]);
    g.deck = [];
    g.discard = [card(70, "g", "1"), card(71, "g", "2"), card(72, "r", "5")];
    drawCard(g, "p0", rng, 0);
    expect(g.players[0]!.hand).toHaveLength(2);
    expect(g.discard.map((c) => c.id)).toEqual([72]);
  });
});

describe("UNO call", () => {
  it("lets others catch a player who left one card uncalled", () => {
    const g = setup([[card(1, "r", "1"), card(2, "r", "2")], [card(3, "r", "3"), card(4, "r", "4")], [card(5, "r", "5")]]);
    play(g, "p0", 1, undefined, rng, 0);
    expect(g.unoTarget).toBe("p0");
    expect(catchUno(g, "p0", rng)).toMatch(/ไม่มี/); // not yourself
    expect(catchUno(g, "p1", rng)).toBeNull();
    expect(g.players[0]!.hand).toHaveLength(3);
    expect(g.unoTarget).toBeNull();
  });
  it("calling first protects you; the next turn ending closes the window", () => {
    let g = setup([[card(1, "r", "1"), card(2, "r", "2")], [card(3, "r", "3"), card(4, "r", "4")]]);
    expect(sayUno(g, "p0")).toBeNull();
    play(g, "p0", 1, undefined, rng, 0);
    expect(g.unoTarget).toBeNull();
    g = setup([[card(1, "r", "1"), card(2, "r", "2")], [card(3, "r", "3"), card(4, "r", "4")]]);
    play(g, "p0", 1, undefined, rng, 0);
    expect(sayUno(g, "p0")).toBeNull(); // calling late, before anyone caught you, still counts
    expect(g.unoTarget).toBeNull();
    g = setup([[card(1, "r", "1"), card(2, "r", "2")], [card(3, "r", "3"), card(4, "r", "4")]]);
    g.players[1]!.hand.push(card(6, "r", "6"));
    play(g, "p0", 1, undefined, rng, 0);
    play(g, "p1", 3, undefined, rng, 0); // p0's window closed (p1 still has 2 cards)
    expect(g.unoTarget).toBeNull();
    expect(sayUno(setup([[card(1, "r", "1"), card(2, "r", "2"), card(3, "r", "3")], [card(4, "r", "4")]]), "p0")).toMatch(/มากกว่า/);
  });
});

describe("timeout and kick", () => {
  it("draws one and skips; three in a row kicks, cards go back to the deck", () => {
    const g = setup([[card(1, "b", "6")], [card(3, "r", "2")], [card(4, "r", "3")]]);
    const total = () => g.deck.length + g.discard.length + g.players.reduce((n, p) => n + p.hand.length, 0);
    const before = total();
    timeout(g, 5, rng);
    expect(g.players[0]!.hand).toHaveLength(2);
    expect(g.turn).toBe(1);
    expect(g.deadline).toBe(5 + TURN_MS);
    g.turn = 0; timeout(g, 5, rng); g.turn = 0;
    timeout(g, 5, rng); // third strike
    expect(g.players.map((p) => p.uid)).toEqual(["p1", "p2"]);
    expect(g.owner).toBe("p1");
    expect(g.turn).toBe(0);
    expect(g.players[g.turn]!.uid).toBe("p1");
    expect(total()).toBe(before);
  });
  it("a successful play clears the strikes", () => {
    const g = setup([[card(1, "r", "1"), card(2, "r", "2")], [card(3, "r", "3")]]);
    g.players[0]!.strikes = 2;
    play(g, "p0", 1, undefined, rng, 0);
    expect(g.players[0]!.strikes).toBe(0);
  });
  it("one player left wins", () => {
    const g = setup([[card(1, "b", "6")], [card(3, "r", "2")]]);
    kick(g, "p0", 0, rng);
    expect(g.status).toBe("ended");
    expect(g.winner).toBe("p1");
  });
});

describe("rematch and chat", () => {
  it("returns online players to the lobby; a missing owner can be replaced", () => {
    const g = setup([[card(1, "r", "1")], [card(3, "r", "3")], [card(4, "r", "4")]]);
    play(g, "p0", 1, undefined, rng, 0);
    expect(rematch(g, "p1", ["p0", "p1"])).toMatch(/เจ้าของ/);
    expect(rematch(g, "p1", ["p1", "p2"])).toBeNull();
    expect(g.status).toBe("lobby");
    expect(g.owner).toBe("p1");
    expect(g.players.map((p) => p.uid)).toEqual(["p1", "p2"]);
  });
  it("limits length and rate", () => {
    const g = newLobby("p0", "A");
    expect(chat(g, "p0", "  สวัสดี  ", 10_000)).toBeNull();
    expect(chat(g, "p0", "อีกที", 11_000)).toMatch(/เร็ว/);
    expect(chat(g, "p0", "x".repeat(101), 20_000)).toMatch(/พิมพ์/);
    expect(chat(g, "p0", "   ", 20_000)).toMatch(/พิมพ์/);
    expect(chat(g, "p0", "ok", 13_000)).toBeNull();
    expect(g.chat.map((m) => m.text)).toEqual(["สวัสดี", "ok"]);
  });
  it("view hides other hands", () => {
    const g = setup([[card(1, "r", "1")], [card(3, "r", "3")]]);
    const v = viewFor(g, "p0", 0, ["p0"]);
    expect(v.hand).toHaveLength(1);
    expect(JSON.stringify(v)).not.toContain('"id":3');
  });
});
