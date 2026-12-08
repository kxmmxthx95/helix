import { ROOM_TAKEN, addPlayer, catchUno, chat, drawCard, newLobby, pass, play, rematch, sayUno, startGame, timeout, viewFor, type ClientMsg, type Game, type ServerMsg } from "../../../src/lib/uno";

/** A lobby nobody starts, or a finished game, is deleted this long after its last change. */
const IDLE_MS = 2 * 3600_000;

const rng = () => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32;
const send = (ws: WebSocket, m: ServerMsg) => { try { ws.send(JSON.stringify(m)); } catch { /* socket already gone */ } };

/**
 * One UNO room = one Durable Object, the only place the game state lives (never D1: nothing is kept after the game).
 * Same shape as AmathRoom: plain class so tests can import the worker, and the Worker (index.ts) authenticates and passes x-uid / x-name.
 */
export class UnoRoom {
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
    const headers = { "sec-websocket-protocol": "uno" };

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
    if (!uid || !g || typeof raw !== "string" || raw.length > 1024) return;
    let m: ClientMsg;
    try { m = JSON.parse(raw); } catch { return; }
    const now = Date.now();
    const err =
      m.t === "start" ? startGame(g, uid, rng, now)
      : m.t === "play" && Number.isInteger(m.id) ? play(g, uid, m.id, m.color, rng, now)
      : m.t === "draw" ? drawCard(g, uid, rng, now)
      : m.t === "pass" ? pass(g, uid, now)
      : m.t === "uno" ? sayUno(g, uid)
      : m.t === "catch" ? catchUno(g, uid, rng)
      : m.t === "again" ? rematch(g, uid, this.online())
      : m.t === "chat" && typeof m.text === "string" ? chat(g, uid, m.text, now)
      : "คำสั่งไม่ถูกต้อง";
    if (err) return send(ws, { t: "error", msg: err });
    await this.commit(g);
  }

  async webSocketClose(ws: WebSocket) {
    ws.close();
    const g = await this.load();
    if (g) await this.commit(g);
  }

  /** Time ran out: the player on turn draws and is skipped (three in a row = kicked); otherwise the room is idle and is deleted. */
  async alarm() {
    const g = await this.load();
    if (g?.status === "playing" && Date.now() >= g.deadline) {
      timeout(g, Date.now(), rng);
      return this.commit(g);
    }
    for (const ws of this.state.getWebSockets()) ws.close(1000, "room closed");
    await this.state.storage.deleteAll();
  }

  private online() { return this.state.getWebSockets().map((s) => s.deserializeAttachment()?.uid as string).filter(Boolean); }

  /** Saves, schedules the next alarm and sends every connected player their own view. */
  private async commit(g: Game) {
    await this.state.storage.put("g", g);
    await this.state.storage.setAlarm(g.status === "playing" ? g.deadline : Date.now() + IDLE_MS);
    const online = this.online();
    const now = Date.now();
    for (const ws of this.state.getWebSockets()) {
      const uid = ws.deserializeAttachment()?.uid as string | undefined;
      if (uid) send(ws, { t: "state", view: viewFor(g, uid, now, online) });
    }
  }
}
