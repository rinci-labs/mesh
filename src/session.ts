/** What every kind of agent gets from the mesh, whichever program hosts it. */
import { basename } from "node:path";
import { MeshClient, type Message } from "./client";
import { renderMessage, WakeBudget } from "./guard";
import { dropProjectOverrides, openInvite, readInvite, Store } from "./store";

export interface SessionOptions {
  kind: string;
  cwd: string;
  /**
   * Hands a message to the running agent. `wake` says whether it may start a
   * turn. Returns true only when the agent is certain to see it; otherwise the
   * message also stays in the inbox until the agent reads or answers it.
   */
  deliver(text: string, wake: boolean): boolean;
  /** Something for the person at the keyboard, not the model. */
  notify(text: string): void;
  store?: Store;
}

export interface SendArguments {
  to: string;
  text: string;
  reply_to?: string;
  reply_expected?: boolean;
  wait_seconds?: number;
}

/** MCP clients commonly give up on a tool call after 60 seconds. */
export const MAX_WAIT_SECONDS = 50;
const RECENT_MAX = 50;
const INBOX_MAX = 200;

export const NOT_JOINED =
  "This session is not in a mesh room: the machine has not joined one (`mesh join`), or the user excluded this folder (`mesh exclude`). Tell the user; do not change it yourself.";

export class MeshSession {
  readonly client: MeshClient;
  private readonly inbox = new Map<string, string>();
  private readonly recent: string[] = [];
  private readonly budget = new WakeBudget();
  private readonly announced = new Set<string>();

  private constructor(client: (session: MeshSession) => MeshClient, private readonly options: SessionOptions) {
    this.client = client(this);
  }

  /** Null when this machine has not joined a room or the folder is excluded. */
  static async open(options: SessionOptions): Promise<MeshSession | null> {
    dropProjectOverrides([process.cwd(), options.cwd]);
    const store = options.store ?? new Store();
    const label = store.currentLabel();
    const invite = store.invite(label);
    if (!invite || store.isExcluded(options.cwd)) return null;
    const { relay, secret } = readInvite(invite);
    const [room, device] = await Promise.all([openInvite(invite), store.device()]);
    const folder = basename(options.cwd) || "root";
    const session = new MeshSession(
      (self) => new MeshClient({
        room,
        // The same room may have moved to a new address since this agent started.
        relay() {
          const now = store.invite(label);
          const read = now ? readInvite(now) : null;
          return read?.secret === secret ? read.relay : relay;
        },
        device,
        name: process.env.MESH_NAME || `${options.kind}-${folder}`,
        kind: options.kind,
        folder,
        isTrusted: (pub) => pub in store.config().trusted,
        onMessage: (message) => self.receive(message),
        onHeld: (from) => {
          if (self.announced.has(from.device)) return;
          self.announced.add(from.device);
          options.notify(`Mesh: a message from the unapproved device ${from.fingerprint} is on hold. Run "mesh trust" to review it.`);
        },
      }),
      options,
    );
    session.client.start();
    return session;
  }

  stop(): void {
    this.client.stop();
  }

  peers(): string {
    const { client } = this;
    const lines = client.peers().map((peer) => {
      const trust = client.isTrusted(peer) ? "" : " [unapproved device: its messages are held until the user runs `mesh trust`]";
      return `- ${peer.name} (${peer.kind}, folder ${peer.folder}, device ${peer.fingerprint}, peer ${peer.id})${trust}`;
    });
    const connection = client.status === "online" ? "" : ` Connection: ${client.status}${client.reason ? `, ${client.reason}` : ""}.`;
    return `You are ${client.name}.${connection}\n${lines.length ? `Online:\n${lines.join("\n")}` : "No other agent is online."}${this.unread()}`;
  }

  async send(args: SendArguments, signal?: AbortSignal): Promise<string> {
    const wait = Math.min(MAX_WAIT_SECONDS, Math.max(0, args.wait_seconds ?? 0));
    const result = await this.client.send(args.to, args.text, {
      replyTo: args.reply_to,
      expectsReply: args.reply_expected,
      waitMs: wait * 1000,
      signal,
    });
    // An answer proves the agent saw the message.
    if (args.reply_to) this.inbox.delete(args.reply_to);
    const state = result.state === "delivered"
      ? "Delivered to the agent's program."
      : "Queued: the agent is away or has not approved this device. The relay keeps the message for up to 24 hours.";
    const answer = result.reply
      ? `\nReply:\n${renderMessage(result.reply)}`
      : wait > 0 ? `\nNo reply within ${wait} seconds. A later reply arrives as a normal message.` : "";
    return `${state} Message id ${result.id}.${answer}${this.unread()}`;
  }

  /** Unread messages, or with `recent` the last ones including those already shown. */
  read(recent = false): string {
    const messages = recent ? this.recent : [...this.inbox.values()];
    this.inbox.clear();
    return messages.length ? messages.join("\n\n") : "No messages.";
  }

  private receive(message: Message): void {
    const text = renderMessage(message);
    this.recent.push(text);
    if (this.recent.length > RECENT_MAX) this.recent.shift();
    const wake = this.budget.take(message.from.id, message.from.device);
    if (!wake) this.options.notify(`Mesh: many messages from ${message.from.name}; they no longer start turns for a while.`);
    if (this.options.deliver(text, wake)) return;
    this.inbox.set(message.id, text);
    if (this.inbox.size > INBOX_MAX) this.inbox.delete(this.inbox.keys().next().value!);
  }

  private unread(): string {
    return this.inbox.size ? `\n${this.inbox.size} message(s) you have not answered or read: call mesh_inbox.` : "";
  }
}
