/**
 * What a relay does for one room, wherever it runs: on Cloudflare
 * (relay/index.ts) or on your own machine (src/serve.ts). It routes ciphertext
 * and keeps messages until they are acknowledged. It never holds a key.
 */
import {
  accessProof, AUTH_HEADER, authStatement, isEnvelope, LIMITS, MESSAGE_ID_PATTERN, metaStatement, parseAuth, sha256, verify,
  type Bytes, type ClientFrame, type Envelope, type RelayFrame, type SealedMeta, type WirePeer,
} from "../src/protocol";

export interface RoomSocket {
  readonly readyState: number;
  send(data: string): unknown;
  close(code?: number, reason?: string): void;
}

export interface RoomHost<S extends RoomSocket> {
  sql<Row>(query: string, ...args: (string | number)[]): Row[];
  /** Every socket with the peer it belongs to, closing ones included. */
  sockets(): Iterable<readonly [S, string]>;
}

const OPEN = 1;

/** A peer id is its device's public key, a dot, and the session. */
const deviceOf = (peerId: string) => peerId.slice(0, 43);
const isMessageId = (id: unknown): id is string => typeof id === "string" && MESSAGE_ID_PATTERN.test(id);

export const refuse = (status: number, message: string) => Response.json({ error: message }, { status });

export function bearer(request: Request): string {
  return request.headers.get("authorization")?.match(/^Bearer (\S{1,512})$/)?.[1] ?? "";
}

/** Compares digests in constant time, so neither length nor content leaks. */
export async function matchesDigest(given: string, digest: Uint8Array): Promise<boolean> {
  const actual = await sha256(given);
  let difference = actual.length ^ digest.length;
  for (let i = 0; i < actual.length; i++) difference |= actual[i]! ^ (digest[i] ?? 0);
  return difference === 0;
}

/** Who is connecting, or the response that turns them away. */
export async function authenticate(
  request: Request,
  room: string,
  accessDigest: Bytes | undefined,
): Promise<{ id: string; ts: number; meta: SealedMeta } | Response> {
  const header = request.headers.get(AUTH_HEADER) ?? "";
  // One answer for "no such room" and "wrong invite".
  const expected = accessDigest && (await sha256(await accessProof(accessDigest, header)));
  if (!expected || !(await matchesDigest(request.headers.get("authorization") ?? "", expected))) {
    return refuse(401, "Unknown room or wrong invite");
  }
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return refuse(426, "Expected a WebSocket upgrade");
  const auth = parseAuth(header);
  if (!auth) return refuse(400, "Bad auth header");
  if (Math.abs(Date.now() - auth.ts) > LIMITS.authSkewMs) return refuse(400, "Clock is off: check this machine's time");
  const id = `${auth.pub}.${auth.session}`;
  const [authOk, metaOk] = await Promise.all([
    verify(auth.pub, authStatement(room, auth), auth.sig),
    verify(auth.pub, metaStatement(room, id, auth.meta), auth.meta.s),
  ]);
  return authOk && metaOk ? { id, ts: auth.ts, meta: auth.meta } : refuse(401, "Bad device signature");
}

export class RoomCore<S extends RoomSocket> {
  /** Send budgets. Lost when the room sleeps, which needs it to be idle anyway. */
  private readonly budgets = new Map<string, { tokens: number; at: number }>();
  /** When each session last signed in, by its own clock, while that sign-in would still pass. */
  private readonly signIns = new Map<string, number>();

  constructor(private readonly host: RoomHost<S>) {}

  createTables(): void {
    this.host.sql("CREATE TABLE peers (id TEXT PRIMARY KEY, meta TEXT NOT NULL, seen INTEGER NOT NULL)");
    this.host.sql(
      "CREATE TABLE queue (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL, sender TEXT NOT NULL, " +
      "recipient TEXT NOT NULL, env TEXT NOT NULL, at INTEGER NOT NULL, held INTEGER NOT NULL DEFAULT 0, UNIQUE (sender, id))",
    );
    this.host.sql("CREATE INDEX queue_recipient ON queue (recipient, seq)");
  }

  /**
   * Null when this session may come in, else why not. A sign-in counts once:
   * without TLS someone can copy it, and would take over the session's place.
   */
  admit(id: string, ts: number): string | null {
    for (const [key, at] of this.signIns) if (at < Date.now() - LIMITS.authSkewMs) this.signIns.delete(key);
    if (ts <= (this.signIns.get(id) ?? 0)) return "This sign-in was used before";
    this.signIns.set(id, ts); // Also when the room is full: a copy could wait for a place.
    return this.makeRoom(id);
  }

  /** Sessions that died without leaving make way, but not at the cost of another device's mail. */
  private makeRoom(id: string): string | null {
    const online = this.online();
    if (online.has(id)) return null;
    const device = deviceOf(id);
    if (online.size >= LIMITS.peersOnline) return "Room is full";
    if ([...online].filter((peer) => deviceOf(peer) === device).length >= LIMITS.onlinePerDevice) {
      return "This device has too many agents in the room";
    }
    const known = this.host.sql<{ id: string; mail: number }>(
      "SELECT id, EXISTS (SELECT 1 FROM queue WHERE recipient = peers.id) AS mail FROM peers ORDER BY seen",
    );
    if (known.some((peer) => peer.id === id)) return null;
    const gone = known.filter((peer) => !online.has(peer.id));
    const own = known.filter((peer) => deviceOf(peer.id) === device).length;
    if (own >= LIMITS.knownPerDevice) {
      const oldest = gone.find((peer) => deviceOf(peer.id) === device);
      if (!oldest) return "This device has too many agents in the room";
      this.forget(oldest.id);
    } else if (known.length >= LIMITS.peersKnown) {
      const oldest = gone.find((peer) => !peer.mail);
      if (!oldest) return "Room is full";
      this.forget(oldest.id);
    }
    return null;
  }

  joined(socket: S, id: string, meta: SealedMeta): void {
    const online = new Set<string>();
    for (const [other, peer] of this.host.sockets()) {
      if (other === socket || other.readyState !== OPEN) continue;
      // The same session reconnecting: its old socket is dead or about to be.
      if (peer === id) other.close(4001, "replaced");
      else online.add(peer);
    }
    this.host.sql("INSERT OR REPLACE INTO peers (id, meta, seen) VALUES (?, ?, ?)", id, JSON.stringify(meta), Date.now());
    const peers: WirePeer[] = this.host
      .sql<{ id: string; meta: string }>("SELECT id, meta FROM peers")
      .filter((row) => online.has(row.id))
      .map((row) => ({ id: row.id, meta: JSON.parse(row.meta) as SealedMeta }));
    this.push(socket, { t: "ready", peers });
    for (const row of this.host.sql<{ env: string }>("SELECT env FROM queue WHERE recipient = ? ORDER BY seq", id)) {
      this.push(socket, { t: "msg", env: JSON.parse(row.env) as Envelope });
    }
    this.broadcast({ t: "join", peer: { id, meta } }, id);
  }

  message(socket: S, self: string, data: unknown): void {
    let frame: ClientFrame;
    try {
      if (typeof data !== "string" || data.length > LIMITS.frameBytes) throw new Error();
      frame = JSON.parse(data) as ClientFrame;
    } catch {
      return socket.close(1008, "bad frame");
    }
    switch (frame?.t) {
      case "send":
        if (!isEnvelope(frame.env) || frame.env.from !== self) return socket.close(1008, "bad envelope");
        return this.route(socket, frame.env);
      case "ack": {
        if (!isMessageId(frame.id) || (frame.s !== undefined && (typeof frame.s !== "string" || frame.s.length > 86))) {
          return socket.close(1008, "bad ack");
        }
        // Scoped to the recipient: nobody can clear someone else's queue.
        const rows = this.host.sql<{ sender: string }>(
          "DELETE FROM queue WHERE recipient = ? AND id = ? RETURNING sender", self, frame.id,
        );
        for (const { sender } of rows) this.pushTo(sender, { t: "acked", id: frame.id, s: frame.s });
        return;
      }
      case "hold":
        if (!isMessageId(frame.id)) return socket.close(1008, "bad hold");
        this.host.sql("UPDATE queue SET held = 1 WHERE recipient = ? AND id = ?", self, frame.id);
        this.host.sql(
          "DELETE FROM queue WHERE recipient = ? AND held = 1 AND seq NOT IN " +
          "(SELECT seq FROM queue WHERE recipient = ? AND held = 1 ORDER BY seq DESC LIMIT ?)",
          self, self, LIMITS.heldPerPeer,
        );
        return;
      case "bye":
        this.forget(self);
        return socket.close(1000, "bye");
      default:
        return socket.close(1008, "bad frame");
    }
  }

  left(socket: S, id: string): void {
    // A replaced socket closing says nothing about the session that replaced it.
    for (const [other, peer] of this.host.sockets()) {
      if (peer === id && other !== socket && other.readyState === OPEN) return;
    }
    this.host.sql("UPDATE peers SET seen = ? WHERE id = ?", Date.now(), id);
    this.broadcast({ t: "leave", id }, id);
  }

  /** Drops what nobody came back for. False when the room is empty. */
  sweep(): boolean {
    const cutoff = Date.now() - LIMITS.retainMs;
    for (const id of this.online()) this.host.sql("UPDATE peers SET seen = ? WHERE id = ?", Date.now(), id);
    this.host.sql("DELETE FROM peers WHERE seen < ?", cutoff);
    this.host.sql("DELETE FROM queue WHERE at < ? OR recipient NOT IN (SELECT id FROM peers)", cutoff);
    return this.host.sql("SELECT 1 FROM peers LIMIT 1").length > 0;
  }

  /** Tells everyone the room is over, and closes it. */
  end(reason: string): void {
    for (const [socket] of this.host.sockets()) {
      this.push(socket, { t: "end", reason });
      socket.close(4004, reason);
    }
  }

  private route(socket: S, env: Envelope): void {
    const deny = (code: string, message: string) => this.push(socket, { t: "error", id: env.id, code, message });
    const device = deviceOf(env.from);
    if (!this.spend(device)) return deny("rate_limited", "Sending too fast; wait a few seconds");
    if (this.host.sql("SELECT 1 FROM peers WHERE id = ?", env.to).length === 0) {
      return deny("unknown_peer", "That agent is no longer in the room");
    }
    const [queued] = this.host.sql<{ peer: number; room: number; device: number }>(
      "SELECT COUNT(*) AS room, COALESCE(SUM(recipient = ? AND held = 0), 0) AS peer, " +
      "COALESCE(SUM(substr(sender, 1, 43) = ?), 0) AS device FROM queue",
      env.to, device,
    );
    if (queued!.peer >= LIMITS.queuedPerPeer || queued!.room >= LIMITS.queuedPerRoom || queued!.device >= LIMITS.queuedPerDevice) {
      return deny("queue_full", "Too many unread messages");
    }
    // Stored before it is forwarded, so a dropped connection loses nothing.
    // A resend of the same id is not queued or delivered twice.
    const stored = this.host.sql(
      "INSERT OR IGNORE INTO queue (id, sender, recipient, env, at) VALUES (?, ?, ?, ?, ?) RETURNING seq",
      env.id, env.from, env.to, JSON.stringify(env), Date.now(),
    );
    this.push(socket, { t: "sent", id: env.id });
    if (stored.length > 0) this.pushTo(env.to, { t: "msg", env });
  }

  /** Kept when a device disconnects: reconnecting must not refill it. */
  private spend(device: string): boolean {
    const now = Date.now();
    if (this.budgets.size > LIMITS.peersKnown) {
      const refillMs = (LIMITS.sendBurst / LIMITS.sendPerSecond) * 1000;
      for (const [key, { at }] of this.budgets) if (now - at > refillMs) this.budgets.delete(key);
    }
    const budget = this.budgets.get(device) ?? { tokens: LIMITS.sendBurst, at: now };
    const tokens = Math.min(LIMITS.sendBurst, budget.tokens + ((now - budget.at) / 1000) * LIMITS.sendPerSecond);
    this.budgets.set(device, { tokens: tokens >= 1 ? tokens - 1 : tokens, at: now });
    return tokens >= 1;
  }

  private forget(id: string): void {
    this.host.sql("DELETE FROM peers WHERE id = ?", id);
    this.host.sql("DELETE FROM queue WHERE recipient = ?", id);
  }

  private online(): Set<string> {
    const ids = new Set<string>();
    for (const [socket, id] of this.host.sockets()) if (socket.readyState === OPEN) ids.add(id);
    return ids;
  }

  private push(socket: S, frame: RelayFrame): void {
    try {
      socket.send(JSON.stringify(frame));
    } catch {
      // Closing. Messages stay queued until acknowledged.
    }
  }

  private pushTo(id: string, frame: RelayFrame): void {
    for (const [socket, peer] of this.host.sockets()) {
      if (peer === id && socket.readyState === OPEN) this.push(socket, frame);
    }
  }

  private broadcast(frame: RelayFrame, except: string): void {
    for (const [socket, peer] of this.host.sockets()) {
      if (peer !== except && socket.readyState === OPEN) this.push(socket, frame);
    }
  }
}
