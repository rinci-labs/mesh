/**
 * The online half: a Cloudflare Worker with one Durable Object per room. It
 * checks who may connect, routes ciphertext between peers and keeps messages
 * until the recipient acknowledges them. It never holds the room key.
 *
 *   POST   /v1/rooms/:room   create   (Authorization: Bearer CREATE_KEY)
 *   DELETE /v1/rooms/:room   delete   (Authorization: Bearer CREATE_KEY)
 *   GET    /v1/rooms/:room   connect  (Authorization: Bearer <room access token>)
 */
import { DurableObject } from "cloudflare:workers";
import {
  AUTH_HEADER, authStatement, isEnvelope, KEY_PATTERN, LIMITS, MESSAGE_ID_PATTERN, metaStatement,
  parseAuth, ROOM_PATTERN, sha256, verify,
  type ClientFrame, type Envelope, type RelayFrame, type SealedMeta, type WirePeer,
} from "../src/protocol";

interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  CONNECT_LIMIT: RateLimit;
  /** Secret. Without it nobody can create rooms. */
  CREATE_KEY?: string;
}

const fail = (status: number, message: string) => Response.json({ error: message }, { status });

function bearer(request: Request): string {
  return request.headers.get("authorization")?.match(/^Bearer (\S{1,512})$/)?.[1] ?? "";
}

/** Compares digests, so neither length nor content leaks through timing. */
async function sameSecret(given: string, expected: string): Promise<boolean> {
  const [a, b] = await Promise.all([sha256(given), sha256(expected)]);
  return crypto.subtle.timingSafeEqual(a, b);
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") return Response.json({ ok: true });

    const room = url.pathname.match(/^\/v1\/rooms\/([^/]+)$/)?.[1];
    if (!room || !ROOM_PATTERN.test(room)) return fail(404, "Not found");
    // Agents are not web pages: refuse browsers outright.
    if (request.headers.has("origin")) return fail(403, "Browser requests are not accepted");

    const { success } = await env.CONNECT_LIMIT.limit({ key: request.headers.get("cf-connecting-ip") ?? "local" });
    if (!success) return fail(429, "Too many requests");

    const stub = env.ROOMS.get(env.ROOMS.idFromName(room));
    if (request.method === "GET") return stub.fetch(request);

    if (!env.CREATE_KEY || !(await sameSecret(bearer(request), env.CREATE_KEY))) return fail(401, "Wrong create key");
    if (request.method === "DELETE") {
      await stub.destroy();
      return Response.json({ deleted: true });
    }
    if (request.method === "POST") {
      const access = (await request.text()).trim();
      if (!KEY_PATTERN.test(access)) return fail(400, "Bad access token");
      return (await stub.create(access)) ? Response.json({ created: true }) : fail(409, "Room already exists");
    }
    return fail(405, "Method not allowed");
  },
} satisfies ExportedHandler<Env>;

interface Attachment {
  id: string;
}

export class Room extends DurableObject<Env> {
  /** Send budgets. Lost on hibernation, which needs an idle room anyway. */
  private readonly budgets = new Map<string, { tokens: number; at: number }>();
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // Answered by the runtime without waking the room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async create(access: string): Promise<boolean> {
    if (await this.ctx.storage.get("access")) return false;
    // Only the digest is stored: reading the storage does not let anyone in.
    await this.ctx.storage.put("access", await sha256(access));
    this.sql.exec("CREATE TABLE peers (id TEXT PRIMARY KEY, meta TEXT NOT NULL, seen INTEGER NOT NULL)");
    this.sql.exec(
      "CREATE TABLE queue (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, sender TEXT NOT NULL, " +
      "recipient TEXT NOT NULL, env TEXT NOT NULL, at INTEGER NOT NULL, UNIQUE (sender, id))",
    );
    this.sql.exec("CREATE INDEX queue_recipient ON queue (recipient, seq)");
    return true;
  }

  async destroy(): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) {
      this.push(ws, { t: "end", reason: "room deleted" });
      ws.close(4004, "room deleted");
    }
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  override async fetch(request: Request): Promise<Response> {
    const digest = await this.ctx.storage.get<Uint8Array>("access");
    const given = await sha256(bearer(request));
    // One answer for "no such room" and "wrong token".
    if (!digest || !crypto.subtle.timingSafeEqual(given, digest)) return fail(401, "Unknown room or wrong invite");
    if (request.headers.get("upgrade") !== "websocket") return fail(426, "Expected a WebSocket upgrade");

    const room = new URL(request.url).pathname.split("/").pop()!;
    const auth = parseAuth(request.headers.get(AUTH_HEADER));
    if (!auth) return fail(400, "Bad auth header");
    if (Math.abs(Date.now() - auth.ts) > LIMITS.authSkewMs) return fail(400, "Clock is off: check this machine's time");
    const id = `${auth.pub}.${auth.session}`;
    const [authOk, metaOk] = await Promise.all([
      verify(auth.pub, authStatement(room, auth), auth.sig),
      verify(auth.pub, metaStatement(room, id, auth.meta), auth.meta.s),
    ]);
    if (!authOk || !metaOk) return fail(401, "Bad device signature");

    const known = this.sql.exec("SELECT 1 FROM peers WHERE id = ?", id).toArray().length > 0;
    if (this.online().size >= LIMITS.peersOnline && !this.online().has(id)) return fail(503, "Room is full");
    if (!known && this.count("SELECT COUNT(*) AS n FROM peers") >= LIMITS.peersKnown) return fail(503, "Room is full");

    // The same session reconnecting: its old socket is dead or about to be.
    for (const old of this.ctx.getWebSockets(id)) old.close(4001, "replaced");

    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server, [id]);
    server.serializeAttachment({ id } satisfies Attachment);
    this.sql.exec("INSERT OR REPLACE INTO peers (id, meta, seen) VALUES (?, ?, ?)", id, JSON.stringify(auth.meta), Date.now());
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 3600_000);

    const online = this.online();
    online.delete(id);
    const peers: WirePeer[] = [];
    for (const row of this.sql.exec<{ id: string; meta: string }>("SELECT id, meta FROM peers")) {
      if (online.has(row.id)) peers.push({ id: row.id, meta: JSON.parse(row.meta) as SealedMeta });
    }
    this.push(server, { t: "ready", peers });
    for (const row of this.sql.exec<{ env: string }>("SELECT env FROM queue WHERE recipient = ? ORDER BY seq", id)) {
      this.push(server, { t: "msg", env: JSON.parse(row.env) as Envelope });
    }
    this.broadcast({ t: "join", peer: { id, meta: auth.meta } }, id);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    const { id: self } = ws.deserializeAttachment() as Attachment;
    let frame: ClientFrame;
    try {
      if (typeof data !== "string" || data.length > LIMITS.frameBytes) throw new Error();
      frame = JSON.parse(data) as ClientFrame;
    } catch {
      return ws.close(1008, "bad frame");
    }

    switch (frame?.t) {
      case "send":
        if (!isEnvelope(frame.env) || frame.env.from !== self) return ws.close(1008, "bad envelope");
        return this.route(ws, frame.env);
      case "ack": {
        if (typeof frame.id !== "string" || !MESSAGE_ID_PATTERN.test(frame.id)) return ws.close(1008, "bad ack");
        // Scoped to the recipient: nobody can clear someone else's queue.
        const rows = this.sql
          .exec<{ sender: string }>("DELETE FROM queue WHERE recipient = ? AND id = ? RETURNING sender", self, frame.id)
          .toArray();
        for (const { sender } of rows) this.pushTo(sender, { t: "acked", id: frame.id });
        return;
      }
      case "bye":
        this.sql.exec("DELETE FROM peers WHERE id = ?", self);
        this.sql.exec("DELETE FROM queue WHERE recipient = ?", self);
        return ws.close(1000, "bye");
      default:
        return ws.close(1008, "bad frame");
    }
  }

  override async webSocketClose(ws: WebSocket): Promise<void> {
    await this.gone(ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    await this.gone(ws);
  }

  /** Hourly while the room has peers: drop what nobody came back for. */
  override async alarm(): Promise<void> {
    const cutoff = Date.now() - LIMITS.retainMs;
    for (const id of this.online()) this.sql.exec("UPDATE peers SET seen = ? WHERE id = ?", Date.now(), id);
    this.sql.exec("DELETE FROM peers WHERE seen < ?", cutoff);
    this.sql.exec("DELETE FROM queue WHERE at < ? OR recipient NOT IN (SELECT id FROM peers)", cutoff);
    if (this.count("SELECT COUNT(*) AS n FROM peers") > 0) await this.ctx.storage.setAlarm(Date.now() + 3600_000);
  }

  private route(ws: WebSocket, env: Envelope): void {
    const refuse = (code: string, message: string) => this.push(ws, { t: "error", id: env.id, code, message });
    if (!this.spend(env.from)) return refuse("rate_limited", "Sending too fast; wait a few seconds");
    if (this.sql.exec("SELECT 1 FROM peers WHERE id = ?", env.to).toArray().length === 0) {
      return refuse("unknown_peer", "That agent is no longer in the room");
    }
    if (
      this.count("SELECT COUNT(*) AS n FROM queue WHERE recipient = ?", env.to) >= LIMITS.queuedPerPeer ||
      this.count("SELECT COUNT(*) AS n FROM queue") >= LIMITS.queuedPerRoom
    ) {
      return refuse("queue_full", "That agent has too many unread messages");
    }
    // Stored before it is forwarded, so a dropped connection loses nothing.
    // A resend of the same id is not queued or delivered twice.
    const { rowsWritten } = this.sql.exec(
      "INSERT OR IGNORE INTO queue (id, sender, recipient, env, at) VALUES (?, ?, ?, ?, ?)",
      env.id, env.from, env.to, JSON.stringify(env), Date.now(),
    );
    this.push(ws, { t: "sent", id: env.id });
    if (rowsWritten > 0) this.pushTo(env.to, { t: "msg", env });
  }

  private spend(id: string): boolean {
    const now = Date.now();
    const budget = this.budgets.get(id) ?? { tokens: LIMITS.sendBurst, at: now };
    const tokens = Math.min(LIMITS.sendBurst, budget.tokens + ((now - budget.at) / 1000) * LIMITS.sendPerSecond);
    this.budgets.set(id, { tokens: tokens >= 1 ? tokens - 1 : tokens, at: now });
    return tokens >= 1;
  }

  private async gone(ws: WebSocket): Promise<void> {
    // Deleting the room closes every socket after its tables are dropped.
    if (!(await this.ctx.storage.get("access"))) return;
    const { id } = ws.deserializeAttachment() as Attachment;
    // A replaced socket closing says nothing about the session that replaced it.
    if (this.ctx.getWebSockets(id).some((other) => other !== ws && other.readyState === WebSocket.OPEN)) return;
    this.budgets.delete(id);
    this.sql.exec("UPDATE peers SET seen = ? WHERE id = ?", Date.now(), id);
    this.broadcast({ t: "leave", id }, id);
  }

  private online(): Set<string> {
    const ids = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      if (ws.readyState === WebSocket.OPEN) ids.add((ws.deserializeAttachment() as Attachment).id);
    }
    return ids;
  }

  private count(query: string, ...args: string[]): number {
    return this.sql.exec<{ n: number }>(query, ...args).one().n;
  }

  private push(ws: WebSocket, frame: RelayFrame): void {
    try {
      ws.send(JSON.stringify(frame));
    } catch {
      // Closing. Messages stay queued until acknowledged.
    }
  }

  private pushTo(id: string, frame: RelayFrame): void {
    for (const ws of this.ctx.getWebSockets(id)) {
      if (ws.readyState === WebSocket.OPEN) this.push(ws, frame);
    }
  }

  private broadcast(frame: RelayFrame, except: string): void {
    for (const id of this.online()) if (id !== except) this.pushTo(id, frame);
  }
}
