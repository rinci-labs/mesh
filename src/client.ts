/** One agent session's connection to a room. */
import { assertSendable, cleanName } from "./guard";
import {
  AUTH_HEADER, authStatement, fromBase64Url, isEnvelope, isSealedMeta, LIMITS, messageStatement, metaStatement,
  PEER_PATTERN, sign, toBase64Url, utf8, verify,
  type AuthHeader, type Bytes, type ClientFrame, type Envelope, type RelayFrame, type SealedMeta, type WirePeer,
} from "./protocol";
import { fingerprint, type Device, type RoomKeys } from "./store";

export interface Peer {
  id: string;
  /** Device public key. */
  device: string;
  fingerprint: string;
  /** Chosen by the peer; ends in part of its session id. */
  name: string;
  /** Program, such as "omp" or "claude-code". */
  kind: string;
  /** Name of the folder it works in, never the full path. */
  folder: string;
}

export interface Message {
  id: string;
  from: Peer;
  text: string;
  sentAt: Date;
  replyTo?: string;
  expectsReply: boolean;
}

export interface SendOptions {
  replyTo?: string;
  expectsReply?: boolean;
  /** Wait this long for the answer. It is then returned, not passed to onMessage. */
  waitMs?: number;
  signal?: AbortSignal;
}

export interface SendResult {
  id: string;
  /** "delivered": the agent's program has it. "queued": the relay keeps it for up to a day. */
  state: "delivered" | "queued";
  reply?: Message;
}

export type Status = "connecting" | "online" | "offline";

export interface ClientOptions {
  room: RoomKeys;
  device: Device;
  name: string;
  kind: string;
  folder: string;
  /** Asked per message, so approving a device takes effect without a restart. */
  isTrusted(devicePub: string): boolean;
  onMessage(message: Message): void;
  /** A device nobody here approved sent something. Its text is withheld. */
  onHeld?(from: Peer): void;
  onStatus?(status: Status, reason?: string): void;
}

interface Pending {
  /** The relay has stored it: from here on it can only be delivered or queued. */
  stored: boolean;
  resolve(state: SendResult["state"]): void;
  reject(error: Error): void;
}

interface Waiter {
  to: string;
  resolve(reply: Message): void;
}

const PING_MS = 30_000;
const HELD_MAX = 100;
const SEEN_MAX = 5_000;
/** How long send() waits for the other side's acknowledgement before answering "queued". */
const ACK_WAIT_MS = 4_000;

export class MeshClient {
  readonly id: string;
  readonly name: string;
  status: Status = "offline";
  reason: string | undefined;

  private readonly session = crypto.getRandomValues(new Uint8Array(8)).toHex();
  private readonly roster = new Map<string, Peer>();
  private readonly pending = new Map<string, Pending>();
  private readonly waiters = new Map<string, Waiter>();
  private readonly held = new Map<string, Message>();
  private readonly seen = new Set<string>();
  private socket: WebSocket | null = null;
  private stopped = false;
  private attempts = 0;
  private lastPong = 0;
  private retry: NodeJS.Timeout | undefined;
  private readonly timers: NodeJS.Timeout[] = [];
  /** Frames are handled one at a time: decrypting must not reorder them. */
  private work: Promise<void> = Promise.resolve();
  /** The same for sending: messages leave in the order send() was called. */
  private outbox: Promise<void> = Promise.resolve();

  constructor(private readonly options: ClientOptions) {
    this.id = `${options.device.pub}.${this.session}`;
    this.name = `${cleanName(options.name, 40)}-${this.session.slice(0, 4)}`;
  }

  start(): void {
    this.timers.push(
      setInterval(() => this.heartbeat(), PING_MS),
      setInterval(() => {
        // A half-closed socket can stay in CLOSING without a close event.
        if (this.socket && this.socket.readyState >= WebSocket.CLOSING) this.drop("the connection closed");
        this.releaseHeld();
      }, 3_000),
    );
    for (const timer of this.timers) timer.unref();
    void this.connect();
  }

  /** Leaves the room. Undelivered messages to this session are dropped. */
  stop(): void {
    this.stopped = true;
    clearTimeout(this.retry);
    for (const timer of this.timers) clearInterval(timer);
    if (this.socket?.readyState === WebSocket.OPEN) this.push({ t: "bye" });
    this.socket?.close();
    this.failPending("The mesh connection was closed");
    this.setStatus("offline");
  }

  peers(): Peer[] {
    return [...this.roster.values()];
  }

  isTrusted(peer: Peer): boolean {
    return peer.device === this.options.device.pub || this.options.isTrusted(peer.device);
  }

  /** Finds an online peer by exact id or by name. Refuses to guess. */
  find(target: string): Peer {
    const byId = this.roster.get(target);
    if (byId) return byId;
    const wanted = target.trim().toLowerCase();
    const exact = this.peers().filter((peer) => peer.name === wanted);
    // "beta" for "beta-1f2e", but only among approved devices: a stranger must
    // not receive messages by picking a familiar name.
    const matches = exact.length ? exact : this.peers().filter((peer) => peer.name.slice(0, -5) === wanted && this.isTrusted(peer));
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) throw new Error(`Several agents are called "${target}". Use the peer id from mesh_peers.`);
    throw new Error(`No agent called "${target}" is online. Use mesh_peers to see who is.`);
  }

  async send(target: string, text: string, options: SendOptions = {}): Promise<SendResult> {
    assertSendable(text);
    if (this.socket?.readyState !== WebSocket.OPEN) {
      throw new Error(`Not connected to the mesh${this.reason ? `: ${this.reason}` : ". Try again shortly."}`);
    }
    options.signal?.throwIfAborted();
    // A reply may go to a peer that just dropped off: the relay still knows it.
    const to = PEER_PATTERN.test(target) ? target : this.find(target).id;
    const id = crypto.getRandomValues(new Uint8Array(16)).toHex();
    const waitMs = options.waitMs ?? 0;
    const body = JSON.stringify({
      text,
      ...(options.replyTo ? { replyTo: options.replyTo } : {}),
      expectsReply: options.expectsReply ?? waitMs > 0,
    });
    const { promise, resolve, reject } = Promise.withResolvers<SendResult["state"]>();
    const transmit = async () => {
      const unsigned = { id, from: this.id, to, ts: Date.now(), ...(await this.seal(utf8(body))) };
      const env: Envelope = { ...unsigned, s: await sign(this.options.device.key, messageStatement(this.options.room.id, unsigned)) };
      // The connection may have dropped meanwhile; nothing would answer then.
      if (this.socket?.readyState !== WebSocket.OPEN) throw new Error("The mesh connection dropped before the message was sent");
      this.pending.set(id, { stored: false, resolve, reject });
      this.push({ t: "send", env });
    };

    // Registered before sending: a fast peer can answer before the ack is handled.
    const reply = waitMs > 0 ? this.waitForReply(id, to, waitMs, options.signal) : undefined;
    try {
      this.outbox = this.outbox.then(transmit).catch(reject);
      const state = await promise;
      return { id, state, reply: await reply };
    } catch (error) {
      this.waiters.delete(id);
      throw error;
    } finally {
      this.pending.delete(id);
    }
  }

  private waitForReply(id: string, to: string, waitMs: number, signal?: AbortSignal): Promise<Message | undefined> {
    const { promise, resolve } = Promise.withResolvers<Message | undefined>();
    const finish = (reply?: Message) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      this.waiters.delete(id);
      resolve(reply);
    };
    const onAbort = () => finish();
    const timer = setTimeout(finish, waitMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    this.waiters.set(id, { to, resolve: finish });
    return promise;
  }

  // ------------------------------------------------------------- connection

  private async connect(): Promise<void> {
    if (this.stopped) return;
    this.setStatus("connecting");
    const { room } = this.options;
    const url = `${room.relay}/v1/rooms/${room.id}`;
    try {
      const socket = new WebSocket(url.replace(/^http/, "ws"), {
        headers: { authorization: `Bearer ${room.access}`, [AUTH_HEADER]: await this.authHeader() },
      } as unknown as string[]);
      if (this.stopped) return socket.close();
      this.socket = socket;
      let opened = false;
      socket.onopen = () => {
        opened = true;
        this.lastPong = Date.now();
      };
      socket.onmessage = (event) => {
        if (event.data === "pong") {
          this.lastPong = Date.now();
          return;
        }
        this.work = this.work.then(() => this.handle(String(event.data))).catch(() => {
          // A frame that cannot be handled must not stop the ones after it.
        });
      };
      socket.onclose = (event) => {
        if (this.socket !== socket) return;
        this.socket = null;
        void this.lost(url, opened ? event.reason : undefined);
      };
    } catch (error) {
      void this.lost(url, error instanceof Error ? error.message : String(error));
    }
  }

  /** Gives up on the current socket without waiting for its close event. */
  private drop(reason: string, final = false): void {
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    void this.lost("", reason, final);
  }

  private async lost(url: string, reason?: string, final = false): Promise<void> {
    if (this.stopped) return;
    this.roster.clear();
    this.failPending("The mesh connection dropped before the relay confirmed the message; it may not have arrived");
    // A refused upgrade carries no reason; a plain request gets it.
    let why = reason;
    if (why === undefined) {
      const response = await fetch(url, {
        headers: { authorization: `Bearer ${this.options.room.access}` },
        signal: AbortSignal.timeout(5_000),
      }).catch(() => null);
      if (!response) why = "the relay cannot be reached";
      else if (response.status !== 426) {
        why = ((await response.json().catch(() => null)) as { error?: string } | null)?.error ?? `HTTP ${response.status}`;
        final = response.status === 401;
      }
    }
    this.setStatus("offline", why || undefined);
    // The room is gone or the invite is wrong: retrying cannot help.
    if (final || this.stopped) return;
    const delay = Math.min(60_000, 1_000 * 2 ** Math.min(this.attempts++, 6));
    this.retry = setTimeout(() => void this.connect(), delay * (0.5 + Math.random() / 2));
    this.retry.unref();
  }

  private heartbeat(): void {
    const socket = this.socket;
    if (socket?.readyState !== WebSocket.OPEN) return;
    if (Date.now() - this.lastPong > PING_MS * 2.5) {
      // Half-open connection (sleep, network change): do not wait for a close frame.
      return this.drop("the connection timed out");
    }
    socket.send("ping");
  }

  private async authHeader(): Promise<string> {
    const { device, room, kind, folder } = this.options;
    const presence = { name: this.name, kind: cleanName(kind, 24), folder: cleanName(folder, 40) };
    const sealed = await this.seal(utf8(JSON.stringify(presence)));
    const meta: SealedMeta = { ...sealed, s: await sign(device.key, metaStatement(room.id, this.id, sealed)) };
    const unsigned: Omit<AuthHeader, "sig"> = { pub: device.pub, session: this.session, ts: Date.now(), meta };
    return toBase64Url(utf8(JSON.stringify({ ...unsigned, sig: await sign(device.key, authStatement(room.id, unsigned)) })));
  }

  // ----------------------------------------------------------------- frames

  private async handle(data: string): Promise<void> {
    const frame = JSON.parse(data) as RelayFrame;
    switch (frame.t) {
      case "ready": {
        this.attempts = 0;
        const peers = await Promise.all(frame.peers.map((peer) => this.openPeer(peer)));
        this.roster.clear();
        for (const peer of peers) if (peer) this.roster.set(peer.id, peer);
        this.setStatus("online");
        return;
      }
      case "join": {
        const peer = await this.openPeer(frame.peer);
        if (peer) this.roster.set(peer.id, peer);
        return;
      }
      case "leave":
        this.roster.delete(frame.id);
        return;
      case "sent": {
        const pending = this.pending.get(frame.id);
        if (!pending) return;
        pending.stored = true;
        setTimeout(() => pending.resolve("queued"), ACK_WAIT_MS);
        return;
      }
      case "acked":
        this.pending.get(frame.id)?.resolve("delivered");
        return;
      case "end":
        return this.drop(frame.reason, true);
      case "error":
        if (frame.id) this.pending.get(frame.id)?.reject(new Error(frame.message));
        return;
      case "msg":
        return this.receive(frame.env);
    }
  }

  /** The relay is not trusted: everything it hands over is checked here. */
  private async receive(env: Envelope): Promise<void> {
    if (!isEnvelope(env) || env.to !== this.id) return;
    if (this.seen.has(env.id)) return this.push({ t: "ack", id: env.id });
    if (this.held.has(env.id)) return;
    const device = env.from.split(".")[0]!;
    const { room } = this.options;
    const authentic = await verify(device, messageStatement(room.id, env), env.s);
    const body = authentic ? await this.open(env.n, env.c) : null;
    // Forged, damaged, or far too old to be honest: clear it from the queue.
    if (!body || Date.now() - env.ts > LIMITS.retainMs * 2) return this.push({ t: "ack", id: env.id });

    const content = JSON.parse(body) as { text?: unknown; replyTo?: unknown; expectsReply?: unknown };
    if (typeof content.text !== "string") return this.push({ t: "ack", id: env.id });
    const message: Message = {
      id: env.id,
      from: this.roster.get(env.from) ?? {
        id: env.from, device, fingerprint: await fingerprint(device), name: "offline-agent", kind: "unknown", folder: "unknown",
      },
      text: content.text,
      sentAt: new Date(env.ts),
      ...(typeof content.replyTo === "string" && /^[a-f0-9]{32}$/.test(content.replyTo) ? { replyTo: content.replyTo } : {}),
      expectsReply: content.expectsReply === true,
    };
    if (this.isTrusted(message.from)) return this.accept(message);
    // Not acknowledged, so the sender sees "queued" and nothing is lost.
    if (this.held.size >= HELD_MAX) return;
    this.held.set(message.id, message);
    this.guarded(() => this.options.onHeld?.(message.from));
  }

  private accept(message: Message): void {
    this.seen.add(message.id);
    if (this.seen.size > SEEN_MAX) this.seen.delete(this.seen.values().next().value!);
    this.push({ t: "ack", id: message.id });
    const waiter = message.replyTo ? this.waiters.get(message.replyTo) : undefined;
    // Only the agent that was asked can answer the question.
    if (waiter?.to === message.from.id) waiter.resolve(message);
    else this.guarded(() => this.options.onMessage(message));
  }

  private releaseHeld(): void {
    for (const [id, message] of this.held) {
      let trusted = false;
      this.guarded(() => (trusted = this.isTrusted(message.from)));
      if (!trusted) continue;
      this.held.delete(id);
      this.accept(message);
    }
  }

  private async openPeer(wire: WirePeer): Promise<Peer | null> {
    if (!PEER_PATTERN.test(wire.id) || !isSealedMeta(wire.meta)) return null;
    const device = wire.id.split(".")[0]!;
    if (!(await verify(device, metaStatement(this.options.room.id, wire.id, wire.meta), wire.meta.s))) return null;
    const body = await this.open(wire.meta.n, wire.meta.c);
    if (!body) return null;
    const meta = JSON.parse(body) as { name?: unknown; kind?: unknown; folder?: unknown };
    return {
      id: wire.id,
      device,
      fingerprint: await fingerprint(device),
      name: cleanName(String(meta.name ?? "")),
      kind: cleanName(String(meta.kind ?? ""), 24),
      folder: cleanName(String(meta.folder ?? ""), 40),
    };
  }

  // ---------------------------------------------------------------- helpers

  private async seal(plain: Bytes): Promise<{ n: string; c: string }> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, this.options.room.box, plain);
    return { n: toBase64Url(iv), c: toBase64Url(new Uint8Array(sealed)) };
  }

  private async open(n: string, c: string): Promise<string | null> {
    try {
      const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64Url(n) }, this.options.room.box, fromBase64Url(c));
      return new TextDecoder().decode(plain);
    } catch {
      return null;
    }
  }

  private push(frame: ClientFrame): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(frame));
  }

  private failPending(message: string): void {
    for (const pending of this.pending.values()) {
      if (pending.stored) pending.resolve("queued");
      else pending.reject(new Error(message));
    }
    this.pending.clear();
  }

  private setStatus(status: Status, reason?: string): void {
    this.status = status;
    this.reason = reason;
    this.guarded(() => this.options.onStatus?.(status, reason));
  }

  /** Host callbacks run on socket events, where a throw would end the agent's process. */
  private guarded(callback: () => void): void {
    try {
      callback();
    } catch (error) {
      console.error("mesh: callback failed:", error instanceof Error ? error.message : error);
    }
  }
}
