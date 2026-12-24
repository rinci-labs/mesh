/**
 * The relay on Cloudflare: a Worker with one Durable Object per room.
 *
 *   POST   /v2/rooms/:room   create   (Authorization: Bearer CREATE_KEY)
 *   DELETE /v2/rooms/:room   delete   (Authorization: Bearer CREATE_KEY)
 *   GET    /v2/rooms/:room   connect  (Authorization: Bearer <room access token>)
 */
import { DurableObject } from "cloudflare:workers";
import { KEY_PATTERN, ROOM_PATTERN, sha256 } from "../src/protocol";
import { authenticate, bearer, matchesDigest, refuse, RoomCore } from "./room";

interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  CONNECT_LIMIT: RateLimit;
  /** Secret. Without it nobody can create rooms. */
  CREATE_KEY?: string;
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") return Response.json({ ok: true });
    if (url.pathname.startsWith("/v1/")) return refuse(410, "This mesh is out of date: update it, then restart the agent");

    const room = url.pathname.match(/^\/v2\/rooms\/([^/]+)$/)?.[1];
    if (!room || !ROOM_PATTERN.test(room)) return refuse(404, "Not found");
    // Agents are not web pages: refuse browsers outright.
    if (request.headers.has("origin")) return refuse(403, "Browser requests are not accepted");

    const { success } = await env.CONNECT_LIMIT.limit({ key: request.headers.get("cf-connecting-ip") ?? "local" });
    if (!success) return refuse(429, "Too many requests");

    const stub = env.ROOMS.get(env.ROOMS.idFromName(room));
    if (request.method === "GET") return stub.fetch(request);

    if (!env.CREATE_KEY || !(await matchesDigest(bearer(request), await sha256(env.CREATE_KEY)))) {
      return refuse(401, "Wrong create key");
    }
    if (request.method === "DELETE") {
      await stub.destroy();
      return Response.json({ deleted: true });
    }
    if (request.method === "POST") {
      const access = (await request.text()).trim();
      if (!KEY_PATTERN.test(access)) return refuse(400, "Bad access token");
      return (await stub.create(access)) ? Response.json({ created: true }) : refuse(409, "Room already exists");
    }
    return refuse(405, "Method not allowed");
  },
} satisfies ExportedHandler<Env>;

const SWEEP_MS = 3600_000;

export class Room extends DurableObject<Env> {
  private readonly core: RoomCore<WebSocket>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.core = new RoomCore<WebSocket>({
      sql: <Row>(query: string, ...args: (string | number)[]) => ctx.storage.sql.exec(query, ...args).toArray() as Row[],
      // Read from the runtime every time: memory is gone after hibernation.
      sockets: () => ctx.getWebSockets().map((socket) => [socket, socket.deserializeAttachment() as string] as const),
    });
    // Answered by the runtime without waking the room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async create(access: string): Promise<boolean> {
    if (await this.ctx.storage.get("access")) return false;
    // Only the digest is stored: reading the storage does not let anyone in.
    await this.ctx.storage.put("access", await sha256(access));
    this.core.createTables();
    return true;
  }

  async destroy(): Promise<void> {
    this.core.end("room deleted");
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  override async fetch(request: Request): Promise<Response> {
    const room = new URL(request.url).pathname.split("/").pop()!;
    const peer = await authenticate(request, room, await this.ctx.storage.get<Uint8Array>("access"));
    if (peer instanceof Response) return peer;
    const full = this.core.admit(peer.id);
    if (full) return refuse(503, full);

    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(peer.id);
    this.core.joined(server, peer.id, peer.meta);
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + SWEEP_MS);
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(socket: WebSocket, data: string | ArrayBuffer): Promise<void> {
    this.core.message(socket, socket.deserializeAttachment() as string, data);
  }

  override async webSocketClose(socket: WebSocket): Promise<void> {
    await this.left(socket);
  }

  override async webSocketError(socket: WebSocket): Promise<void> {
    await this.left(socket);
  }

  override async alarm(): Promise<void> {
    if (this.core.sweep()) await this.ctx.storage.setAlarm(Date.now() + SWEEP_MS);
  }

  private async left(socket: WebSocket): Promise<void> {
    // Deleting the room closes every socket after its tables are dropped.
    if (await this.ctx.storage.get("access")) this.core.left(socket, socket.deserializeAttachment() as string);
  }
}
