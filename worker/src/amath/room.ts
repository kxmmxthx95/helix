import { ROOM_TAKEN, addPlayer, endEarly, newLobby, pass, play, startGame, swap, viewFor, type ClientMsg, type Game, type ServerMsg } from "../../../src/lib/amath";

/** A lobby nobody starts, or a finished game, is deleted this long after its last change. */
const IDLE_MS = 2 * 3600_000;

const rng = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32;
const send = (ws: WebSocket, m: ServerMsg) => { try { ws.send(JSON.stringify(m)); } catch { /* socket already gone */ } };

/**
 * One A-Math room = one Durable Object, the only place the game state lives (never D1: nothing is kept after the game).
 * Plain class instead of `extends DurableObject` so tests can import the worker without the `cloudflare:workers` module.
 * The Worker (index.ts) authenticates the caller and passes x-uid / x-name; the DO is not reachable any other way.
 */
export class AmathRoom {
  constructor(private state: DurableObjectState) {}

  private async load() { return (await this.state.storage.get<Game>("g")) ?? null; }

  async fetch(req: Request): Promise<Response> {
    const uid = req.headers.get("x-uid")!;
    const name = req.headers.get("x-name")!;
    const av = req.headers.get("x-avatar") || null;
    const create = req.headers.get("x-create") === "1";
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.state.acceptWebSocket(server);
    const headers = { "sec-websocket-protocol": "amath" };

    let g = await this.load();
    let fatal: string | null = null;
    if (create) {
      if (g) fatal = ROOM_TAKEN;
      else g = newLobby(uid, name, av);
    } else if (!g) fatal = "ไม่พบห้อง";
    else fatal = addPlayer(g, uid, name, av);
    if (fatal || !g) {
      send(server, { t: "fatal", msg: fatal ?? "ไม่พบห้อง" });
      server.close(1008, "rejected");
      return new Response(null, { status: 101, webSocket: client, headers });
    }

    // one live socket per player: a reconnect replaces the old one
    for (const old of this.state.getWebSockets()) if (old !== server && old.deserializeAttachment()?.uid === uid) old.close(1000, "replaced");
    server.serializeAttachment({ uid });
    await this.commit(g);
    return new Response(null, { status: 101, webSocket: client, headers });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    const uid = ws.deserializeAttachment()?.uid as string | undefined;
    const g = await this.load();
    if (!uid || !g || typeof raw !== "string" || raw.length > 4096) return;
    let m: ClientMsg;
    try { m = JSON.parse(raw); } catch { return; }
    const now = Date.now();
    const err =
      m.t === "start" ? startGame(g, uid, rng, now)
      : m.t === "play" && Array.isArray(m.placements) && m.placements.length <= 8 ? play(g, uid, m.placements, now)
      : m.t === "swap" && Array.isArray(m.ids) ? swap(g, uid, m.ids, rng, now)
      : m.t === "pass" ? pass(g, uid, now)
      : m.t === "end" ? endEarly(g, uid)
      : "คำสั่งไม่ถูกต้อง";
    if (err) return send(ws, { t: "error", msg: err });
    await this.commit(g);
  }

  async webSocketClose(ws: WebSocket) {
    ws.close();
    const g = await this.load();
    if (g) await this.commit(g);
  }

  /** Time ran out: the player on turn is skipped; otherwise the room is idle and is deleted. */
  async alarm() {
    const g = await this.load();
    if (g?.status === "playing" && Date.now() >= g.deadline) {
      pass(g, g.players[g.turn]!.uid, Date.now(), true);
      return this.commit(g);
    }
    for (const ws of this.state.getWebSockets()) ws.close(1000, "room closed");
    await this.state.storage.deleteAll();
  }

  /** Saves, schedules the next alarm and sends every connected player their own view. */
  private async commit(g: Game) {
    await this.state.storage.put("g", g);
    await this.state.storage.setAlarm(g.status === "playing" ? g.deadline : Date.now() + IDLE_MS);
    const sockets = this.state.getWebSockets();
    const online = sockets.map((s) => s.deserializeAttachment()?.uid as string).filter(Boolean);
    const now = Date.now();
    for (const ws of sockets) {
      const uid = ws.deserializeAttachment()?.uid as string | undefined;
      if (uid) send(ws, { t: "state", view: viewFor(g, uid, now, online) });
    }
  }
}
