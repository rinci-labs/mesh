/** One agent session's connection to a room. */
import { assertSendable, cleanName, cleanUser } from "./guard";
import {
  accessProof, ackStatement, AUTH_HEADER, authStatement, fromBase64Url, isEnvelope, isSealedMeta, KEY_PATTERN, LIMITS, MESSAGE_ID_PATTERN, messageStatement, metaStatement,
  PEER_PATTERN, sha256, sign, toBase64Url, utf8, verify,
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
  /** It takes part in keeping copies of shared sessions. */
  keeps?: boolean;
  /** Who writes in it, for a panel. */
  user?: string;
}

/** The kind of `mesh keep`: a program that keeps copies, with no agent behind it. */
export const KEEPER = "keeper";
/** The kind of `mesh watch`, which a panel runs. */
export const MONITOR = "monitor";
export const hasAgent = ({ kind }: Pick<Peer, "kind">) => kind !== KEEPER && kind !== MONITOR;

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
  /** Where the relay is now. A relay behind a quick tunnel moves when it restarts. */
  relay?(): string;
  device: Device;
  name: string;
  kind: string;
  folder: string;
  /** Who writes in it, for a panel. */
  user?: string;
  /** Asked per message, so approving a device takes effect without a restart. */
  isTrusted(devicePub: string): boolean;
  onMessage(message: Message): void;
  /** A device nobody here approved sent something. Its text is withheld. */
  onHeld?(from: Peer): void;
  onStatus?(status: Status, reason?: string): void;
  /** Whether it takes part in keeping copies of shared sessions. */
  keeps?: boolean;
  /** Data from another program of the mesh on an approved device, not meant for the agent. */
  /** `sentAt` is signed by the sender: the relay can hold a message back, but not date it anew. */
  onShare?(from: Peer, data: unknown, sentAt: number): void;
}

/**
 * What this side says about the relay's answers. The relay's own words are
 * never shown: they would reach the model without a signature or an approval.
 */
const RELAY_ERRORS: Record<string, string> = {
  rate_limited: "This device is sending too fast. Wait a few seconds.",
  unknown_peer: "That agent is no longer in the room.",
  queue_full: "Too many messages are waiting to be read. Try again later.",
};
const REFUSALS: Record<number, string> = {
  400: "the relay refused this machine: check that its clock is right and that the mesh is up to date",
  401: "the relay does not know this room or invite",
  410: "this mesh is out of date: update it, then restart the agent",
  429: "too many connections from here; trying again shortly",
  503: "the room is full",
};
const ROOM_ENDED = "the room was deleted";

interface Pending {
  to: string;
  /** The relay has stored it: from here on it can only be delivered or queued. */
  stored: boolean;
  resolve(state: SendResult["state"]): void;
  reject(error: Error): void;
}

interface Waiter {
  to: string;
  resolve(reply?: Message): void;
}

async function newSessionKey(): Promise<{ key: CryptoKey; pub: string }> {
  const pair = (await crypto.subtle.generateKey("X25519", false, ["deriveBits"])) as CryptoKeyPair;
  return { key: pair.privateKey, pub: toBase64Url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))) };
}

async function seal(key: CryptoKey, plain: Bytes): Promise<{ n: string; c: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain);
  return { n: toBase64Url(iv), c: toBase64Url(new Uint8Array(sealed)) };
}

async function open(key: CryptoKey, box: { n: string; c: string }): Promise<string | null> {
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64Url(box.n) }, key, fromBase64Url(box.c));
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}

/** Null for anything but a JSON object. */
function parseObject(json: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(json);
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const messageKey = (from: string, id: string) => `${from} ${id}`;

const KEYS_MAX = 1024;
/** Two clocks that the relay each accepts can differ this much. */
export const CLOCKS_APART_MS = 2 * LIMITS.authSkewMs;
/** Far above an honest relay's largest frame, the list of everyone online. */
const FRAME_MAX = 1024 * 1024;
const BACKLOG_MAX = 1_000;
/** How long the relay may take to say it stored a message. */
const STORE_WAIT_MS = 10_000;
const PING_MS = 30_000;
const HELD_MAX = 100;
/** How long send() waits for the other side's acknowledgement before answering "queued". */
const ACK_WAIT_MS = 4_000;

export class MeshClient {
  readonly id: string;
  name: string;
  status: Status = "offline";
  reason: string | undefined;

  private readonly session = crypto.getRandomValues(new Uint8Array(8)).toHex();
  /** Lives only in this process: once it ends, its messages cannot be decrypted. */
  private readonly sessionKey = newSessionKey();
  /** Session keys of peers seen in this room, those that dropped off included. */
  private readonly peerKeys = new Map<string, string>();
  private readonly pairKeys = new Map<string, Promise<CryptoKey>>();
  private readonly roster = new Map<string, Peer>();
  private readonly pending = new Map<string, Pending>();
  private readonly waiters = new Map<string, Waiter>();
  /** By sender and id, as is `seen`: one device must not use up another's ids. */
  private readonly held = new Map<string, Message>();
  /** Accepted messages, for as long as a copy of them would still be accepted. */
  private readonly seen = new Map<string, number>();
  private backlog = 0;
  private socket: WebSocket | null = null;
  /** Of the last attempt, to ask the relay why it was refused. */
  private headers: Record<string, string> = {};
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
    this.name = this.named(options.name);
  }

  private named(name: string): string {
    return `${cleanName(name, 40)}-${this.session.slice(0, 4)}`;
  }

  rename(name: string): void {
    if (this.named(name) === this.name) return;
    this.name = this.named(name);
    // Before the first connection, that one tells it.
    if (this.socket) this.rejoin();
  }

  setUser(user: string): void {
    if (user === this.options.user) return;
    this.options.user = user;
    this.rejoin();
  }

  /** Others learn a name when an agent joins, so this joins again. Messages to it wait at the relay. */
  private rejoin(): void {
    // What is on its way out, such as the answer to a panel, goes first.
    setTimeout(() => this.socket && this.drop("its name changed"), 500).unref();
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

  isTrusted(peer: Pick<Peer, "device">): boolean {
    return peer.device === this.options.device.pub || this.options.isTrusted(peer.device);
  }

  /** Finds an online peer by exact id or by name. Refuses to guess. */
  find(target: string): Peer {
    const byId = this.roster.get(target);
    if (byId) return byId;
    const wanted = cleanName(target, 45);
    // Approved devices first: a stranger can copy a name, but not get in its way.
    const exact = this.peers().filter((peer) => peer.name === wanted);
    const approved = this.peers().filter((peer) => this.isTrusted(peer));
    const matches = [
      approved.filter((peer) => peer.name === wanted),
      exact,
      // "beta" or "Beta" for "beta-1f2e".
      approved.filter((peer) => peer.name.slice(0, -5).toLowerCase() === wanted.toLowerCase()),
    ].find((found) => found.length > 0) ?? [];
    if (matches.length === 1) return matches[0]!;
    if (matches.length > 1) throw new Error(`Several agents are called "${target}". Use the peer id from mesh_peers.`);
    if (this.peers().some((peer) => peer.name.slice(0, -5).toLowerCase() === wanted.toLowerCase())) {
      throw new Error(`"${target}" is online, but its device is not approved here. Ask the user to run \`mesh trust\`.`);
    }
    throw new Error(`No agent called "${target}" is online. Use mesh_peers to see who is.`);
  }

  async send(target: string, text: string, options: SendOptions = {}): Promise<SendResult> {
    assertSendable(text);
    if (options.replyTo && !MESSAGE_ID_PATTERN.test(options.replyTo)) {
      throw new Error("Not sent: reply_to takes the id of a message, 32 letters and digits");
    }
    if (this.socket?.readyState !== WebSocket.OPEN) {
      throw new Error(`Not connected to the mesh${this.reason ? `: ${this.reason}` : ". Try again shortly."}`);
    }
    options.signal?.throwIfAborted();
    // A reply may go to a peer that just dropped off: the relay still knows it.
    const to = PEER_PATTERN.test(target) ? target : this.find(target).id;
    const device = to.split(".")[0]!;
    if (device !== this.options.device.pub && !this.options.isTrusted(device)) {
      throw new Error(`Not sent: the device ${await fingerprint(device)} is not approved here. Ask the user to run \`mesh trust\`.`);
    }
    const known = this.roster.get(to);
    if (known && !hasAgent(known)) throw new Error("Not sent: there is no agent behind that name.");
    const id = crypto.getRandomValues(new Uint8Array(16)).toHex();
    const waitMs = options.waitMs ?? 0;
    const content = {
      text,
      ...(options.replyTo ? { replyTo: options.replyTo } : {}),
      expectsReply: options.expectsReply ?? waitMs > 0,
    };
    // Registered before sending: a fast peer can answer before the ack is handled.
    const reply = waitMs > 0 ? this.waitForReply(id, to, waitMs, options.signal) : undefined;
    try {
      return { id, state: await this.post(id, to, content, options.signal), reply: await reply };
    } catch (error) {
      this.waiters.get(id)?.resolve();
      // An answer may be in already, and its sender told so: it must not get lost.
      const answer = await reply;
      if (answer) this.guarded(() => this.options.onMessage(answer));
      throw error;
    }
  }

  /** Sends data for the program, not its agent, to a session of an approved device. */
  async share(to: string, data: object): Promise<void> {
    if (!this.isTrusted({ device: to.split(".")[0]! })) throw new Error("That device is not approved here");
    await this.post(crypto.getRandomValues(new Uint8Array(16)).toHex(), to, { share: data });
  }

  private async post(id: string, to: string, content: object, signal?: AbortSignal): Promise<SendResult["state"]> {
    const peerKey = this.peerKeys.get(to);
    if (!peerKey) throw new Error("That agent is not in the room. Use mesh_peers to see who is.");
    const body = JSON.stringify(content);
    const { promise, resolve, reject } = Promise.withResolvers<SendResult["state"]>();
    const transmit = async () => {
      const { pub } = await this.sessionKey;
      const key = await this.pairKey(this.id, pub, to, peerKey);
      const unsigned = { id, from: this.id, to, ts: Date.now(), k: pub, ...(await seal(key, utf8(body))) };
      // The relay hangs up on a larger frame.
      if (unsigned.c.length > LIMITS.frameBytes - 1_024) throw new Error("The message is too long. Send a summary and where to find the rest.");
      const env: Envelope = { ...unsigned, s: await sign(this.options.device.key, messageStatement(this.options.room.id, unsigned)) };
      // The connection may have dropped meanwhile; nothing would answer then.
      if (this.socket?.readyState !== WebSocket.OPEN) throw new Error("The mesh connection dropped before the message was sent");
      this.pending.set(id, { to, stored: false, resolve, reject });
      this.push({ t: "send", env });
    };
    try {
      this.outbox = this.outbox.then(transmit).catch(reject);
      return await this.settled(promise, signal);
    } finally {
      this.pending.delete(id);
    }
  }

  /** A relay that goes silent must not leave an agent's tool call hanging. */
  private async settled<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
    const { promise, reject } = Promise.withResolvers<never>();
    const timer = setTimeout(
      () => reject(new Error("The relay did not confirm the message in time; it may not have arrived")),
      STORE_WAIT_MS,
    );
    const onAbort = () => reject(new Error("Cancelled; the message may still arrive"));
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      return await Promise.race([work, promise]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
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
    let url = "";
    try {
      url = `${this.options.relay?.() ?? room.relay}/v2/rooms/${room.id}`;
      const auth = await this.authHeader();
      const headers = { authorization: await accessProof(await sha256(room.access), auth), [AUTH_HEADER]: auth };
      this.headers = headers;
      const socket = new WebSocket(url.replace(/^http/, "ws"), { headers });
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
        const data = String(event.data);
        if (data.length > FRAME_MAX || this.backlog >= BACKLOG_MAX) {
          if (this.socket === socket) this.drop("the relay sent more than it should");
          return;
        }
        this.backlog++;
        this.work = this.work
          .then(() => this.handle(data))
          // A frame that cannot be handled must not stop the ones after it.
          .catch(() => {})
          .finally(() => void this.backlog--);
      };
      socket.onclose = () => {
        if (this.socket !== socket) return;
        this.socket = null;
        void this.lost(url, opened ? "the connection closed" : undefined);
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
        headers: this.headers,
        redirect: "manual",
        signal: AbortSignal.timeout(5_000),
      }).catch(() => null);
      if (!response) why = "the relay cannot be reached";
      // The relay accepts this machine now: whatever refused it has passed.
      else if (response.status === 426) why = "the connection was cut off; trying again shortly";
      else {
        why = REFUSALS[response.status] ?? `the relay answered HTTP ${response.status}`;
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
    const { pub: key } = await this.sessionKey;
    const presence = { name: this.name, kind: cleanName(kind, 24), folder: cleanName(folder, 40), key, keeps: this.options.keeps === true, user: this.options.user };
    const sealed = await seal(room.box, utf8(JSON.stringify(presence)));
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
      case "acked": {
        const pending = this.pending.get(frame.id);
        if (!pending || typeof frame.s !== "string") return;
        // Signed by the recipient: the relay alone cannot claim a delivery.
        const statement = ackStatement(this.options.room.id, frame.id, this.id, pending.to);
        if (await verify(pending.to.split(".")[0]!, statement, frame.s)) pending.resolve("delivered");
        return;
      }
      case "end":
        return this.drop(ROOM_ENDED, true);
      case "error":
        if (!frame.id) return;
        this.pending.get(frame.id)?.reject(new Error(
          Object.hasOwn(RELAY_ERRORS, frame.code) ? RELAY_ERRORS[frame.code] : "The relay refused the message.",
        ));
        return;
      case "msg":
        return this.receive(frame.env);
    }
  }

  /** The relay is not trusted: everything it hands over is checked here. */
  private async receive(env: Envelope): Promise<void> {
    if (!isEnvelope(env) || env.to !== this.id) return;
    const key = messageKey(env.from, env.id);
    if (this.held.has(key)) return;
    const device = env.from.split(".")[0]!;
    const { room } = this.options;
    const authentic = await verify(device, messageStatement(room.id, env), env.s);
    const body = authentic
      ? await this.pairKey(env.from, env.k, this.id, (await this.sessionKey).pub).then((key) => open(key, env), () => null)
      : null;
    // Forged, damaged, or with a time no honest sender has: clear it from the queue.
    const age = Date.now() - env.ts;
    if (!body || age > LIMITS.acceptMs || age < -CLOCKS_APART_MS) return this.push({ t: "ack", id: env.id });
    // Its acknowledgement was lost: repeat that, but not the message.
    if (this.seen.has(key)) return this.acknowledge(env.id, env.from);

    const content = parseObject(body);
    if (content?.share !== undefined) {
      // Never held: an approved device offers it again.
      if (!this.isTrusted({ device })) return this.push({ t: "ack", id: env.id });
      this.remember(key);
      void this.acknowledge(env.id, env.from);
      const from = this.roster.get(env.from);
      if (from) this.guarded(() => this.options.onShare?.(from, content.share, env.ts));
      return;
    }
    if (typeof content?.text !== "string") return this.push({ t: "ack", id: env.id });
    const message: Message = {
      id: env.id,
      from: this.roster.get(env.from) ?? {
        id: env.from, device, fingerprint: await fingerprint(device), name: "offline-agent", kind: "unknown", folder: "unknown",
      },
      text: content.text,
      sentAt: new Date(env.ts),
      ...(typeof content.replyTo === "string" && MESSAGE_ID_PATTERN.test(content.replyTo) ? { replyTo: content.replyTo } : {}),
      expectsReply: content.expectsReply === true,
    };
    if (this.isTrusted(message.from)) return this.accept(message);
    // Set aside, not acknowledged: the sender sees "queued".
    this.push({ t: "hold", id: message.id });
    if (this.held.size >= HELD_MAX) this.held.delete(this.held.keys().next().value!);
    this.held.set(key, message);
    this.guarded(() => this.options.onHeld?.(message.from));
  }

  private async acknowledge(id: string, from: string): Promise<void> {
    this.push({ t: "ack", id, s: await sign(this.options.device.key, ackStatement(this.options.room.id, id, from, this.id)) });
  }

  private remember(message: string): void {
    const now = Date.now();
    for (const [key, at] of this.seen) {
      if (now - at <= LIMITS.acceptMs + CLOCKS_APART_MS) break;
      this.seen.delete(key);
    }
    this.seen.set(message, now);
  }

  private accept(message: Message): void {
    this.remember(messageKey(message.from.id, message.id));
    void this.acknowledge(message.id, message.from.id);
    // Models forget reply_to. With one open question to this agent, its next
    // message is handed over, without a claim that it is the answer: the relay
    // could have kept an old one back. With several, it could be to any of them.
    const open = [...this.waiters.values()].filter((entry) => entry.to === message.from.id);
    const waiter = message.replyTo ? this.waiters.get(message.replyTo) : open.length === 1 ? open[0] : undefined;
    // Only the agent that was asked can answer the question.
    if (waiter?.to === message.from.id) waiter.resolve(message);
    else this.guarded(() => this.options.onMessage(message));
  }

  private releaseHeld(): void {
    for (const [key, message] of this.held) {
      let trusted = false;
      this.guarded(() => (trusted = this.isTrusted(message.from)));
      if (!trusted) continue;
      this.held.delete(key);
      this.accept(message);
    }
  }

  private async openPeer(wire: WirePeer): Promise<Peer | null> {
    if (!PEER_PATTERN.test(wire.id) || !isSealedMeta(wire.meta)) return null;
    const device = wire.id.split(".")[0]!;
    if (!(await verify(device, metaStatement(this.options.room.id, wire.id, wire.meta), wire.meta.s))) return null;
    const body = await open(this.options.room.box, wire.meta);
    if (!body) return null;
    // One member's bad presence must not cost the others the list it is in.
    const meta = parseObject(body);
    if (typeof meta?.key !== "string" || !KEY_PATTERN.test(meta.key)) return null;
    const name = (value: unknown, max?: number) => cleanName(typeof value === "string" ? value : "", max);
    if (this.peerKeys.size >= KEYS_MAX) {
      // The oldest that is not online.
      for (const id of this.peerKeys.keys()) {
        if (this.roster.has(id)) continue;
        this.peerKeys.delete(id);
        break;
      }
    }
    this.peerKeys.delete(wire.id); // Moves it to the end: the oldest goes first.
    this.peerKeys.set(wire.id, meta.key);
    return {
      id: wire.id,
      device,
      fingerprint: await fingerprint(device),
      name: name(meta.name),
      kind: name(meta.kind, 24),
      folder: name(meta.folder, 40),
      keeps: meta.keeps === true,
      ...(typeof meta.user === "string" ? { user: cleanUser(meta.user) } : {}),
    };
  }

  // ---------------------------------------------------------------- helpers

  /**
   * The key for messages in one direction between two sessions. It takes both
   * a session's private key and the room secret, so neither the relay nor
   * another member of the room can derive it.
   */
  private pairKey(from: string, fromKey: string, to: string, toKey: string): Promise<CryptoKey> {
    const info = JSON.stringify([from, fromKey, to, toKey]);
    let key = this.pairKeys.get(info);
    if (!key) {
      key = this.derivePairKey(info, from === this.id ? toKey : fromKey);
      key.catch(() => this.pairKeys.delete(info));
      if (this.pairKeys.size >= KEYS_MAX) this.pairKeys.delete(this.pairKeys.keys().next().value!);
      this.pairKeys.set(info, key);
    }
    return key;
  }

  private async derivePairKey(info: string, theirs: string): Promise<CryptoKey> {
    const { key } = await this.sessionKey;
    const peer = await crypto.subtle.importKey("raw", fromBase64Url(theirs), "X25519", false, []);
    const shared = await crypto.subtle.deriveBits({ name: "X25519", public: peer }, key, 256);
    const root = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    const params = { name: "HKDF", hash: "SHA-256", salt: this.options.room.salt, info: utf8(info) };
    return crypto.subtle.deriveKey(params, root, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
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
