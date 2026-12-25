/** What every kind of agent gets from the mesh, whichever program hosts it. */
import { basename } from "node:path";
import { ActivityFeed, type Activity, type Watched } from "./activity";
import { KEEPER, MeshClient, MONITOR, type Message } from "./client";
import { renderMessage, WakeBudget } from "./guard";
import type { Change, Detail } from "./detail";
import { cleanLook, lookOf, type Look } from "./look";
import { repoOf } from "./repo";
import { Shelf } from "./share";
import { fingerprint, openInvite, readInvite, refuseProjectSettings, Store } from "./store";
import { ShareSync } from "./sync";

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
  /** What the agent is doing, for the user's panels. */
  activity?(): Activity | null | Promise<Activity | null>;
  /** The folder it is in now, when that can change. */
  where?(): string;
  /** Where the session is saved, for a panel that has its chat open. */
  chat?: Watched["chat"];
  /** The answer the agent is writing. */
  writing?: Watched["writing"];
  /** Folders the session worked in, besides what its file says. */
  folders?: Watched["folders"];
  /** Tasks and models, for a panel that has this agent open. */
  detail?(): Partial<Detail>;
  /** Switches the model or the effort, and says what came of it. */
  change?(change: Change): Promise<string>;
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

interface Received {
  id: string;
  device: string;
  text: string;
}

export class MeshSession {
  readonly client: MeshClient;
  private inbox: Received[] = [];
  private readonly recent: Received[] = [];
  private readonly budget = new WakeBudget();
  private readonly announced = new Set<string>();

  private readonly sync: ShareSync;
  private readonly feed: ActivityFeed;
  private look: Look;
  /** The session the look belongs to, once it is saved. */
  private lookOwner = "";

  private constructor(
    client: (session: MeshSession) => MeshClient, readonly shelf: Shelf, private readonly store: Store,
    private readonly options: SessionOptions, private readonly defaultName: string,
  ) {
    this.client = client(this);
    this.look = lookOf(this.client.id);
    this.sync = new ShareSync(this.client, store, shelf);
    this.feed = new ActivityFeed(this.client, {
      activity: async () => {
        const activity = await options.activity?.();
        if (!activity) return null;
        await this.recall();
        const { look } = this;
        const folder = options.where?.() ?? options.cwd;
        if (store.isExcluded(folder)) return { ...activity, look };
        return { ...activity, look, repo: repoOf(folder, (other) => !store.isExcluded(other)) ?? undefined };
      },
      chat: () => options.chat?.() ?? null,
      writing: () => options.writing?.() ?? "",
      folders: () => options.folders?.() ?? [],
      detail: (own) => this.detail(store, own),
      change: (change) => this.change(change),
      isOwn: (device) => device === shelf.device.pub,
      mayRead: (device, folders) =>
        device === shelf.device.pub || (store.config().chats && !folders.some((folder) => store.isExcluded(folder))),
    });
  }

  /** Null when this machine has not joined a room or the folder is excluded. */
  static async open(options: SessionOptions): Promise<MeshSession | null> {
    refuseProjectSettings([process.cwd(), options.cwd]);
    const store = options.store ?? new Store();
    const label = store.currentLabel();
    const invite = store.invite(label);
    if (!invite || store.isExcluded(options.cwd)) return null;
    const { relay, secret } = readInvite(invite);
    const [room, device] = await Promise.all([openInvite(invite), store.device()]);
    const folder = basename(options.cwd) || "root";
    const name = process.env.MESH_NAME || `${options.kind}-${folder}`;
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
        name,
        kind: options.kind,
        folder,
        isTrusted: (pub) => pub in store.config().trusted,
        onMessage: (message) => self.receive(message),
        keeps: true,
        onShare(from, data, sentAt) {
          const { t, chat } = (data ?? {}) as { t?: unknown; chat?: unknown };
          if (t === "watch") self.feed.watchedBy(from, chat === true);
          else if (t === "set") void self.feed.change(from, data, sentAt);
          else self.sync.receive(from, data);
        },
        onHeld: (from) => {
          if (self.announced.has(from.device)) return;
          self.announced.add(from.device);
          options.notify(`Mesh: a message from the unapproved device ${from.fingerprint} is on hold. Run "mesh trust" to review it.`);
        },
      }),
      new Shelf(store, device),
      store,
      options,
      name,
    );
    // Before it joins, so that a resumed session has its name from the start.
    await session.recall().catch(() => {});
    session.client.start();
    return session;
  }

  stop(): void {
    this.sync.stop();
    this.feed.stop();
    this.client.stop();
  }

  /** The agent started, stopped or went on to something else. */
  changed(): void {
    this.feed.poke();
  }

  peers(): string {
    const { client } = this;
    const lines = client.peers().filter(({ kind }) => kind !== MONITOR).map((peer) => {
      // A stranger picks its own name, so the agent does not get to read it.
      if (!client.isTrusted(peer)) return `- an agent on the unapproved device ${peer.fingerprint}: its messages are held until the user runs \`mesh trust\``;
      if (peer.kind === KEEPER) return `- ${peer.name}: no agent, only keeps copies of shared sessions (device ${peer.fingerprint})`;
      return `- ${peer.name} (${peer.kind}, folder ${peer.folder}, device ${peer.fingerprint}, peer ${peer.id})`;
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
    if (args.reply_to) this.inbox = this.inbox.filter(({ id }) => id !== args.reply_to);
    const state = result.state === "delivered"
      ? "Delivered to the agent's program."
      : "Queued: the agent is away or has not approved this device. The relay keeps the message for up to 24 hours.";
    const answer = result.reply
      ? `\n${result.reply.replyTo ? "Reply:" : "This arrived while waiting. It does not say which message it answers:"}\n${renderMessage(result.reply)}`
      : wait > 0 ? `\nNo reply within ${wait} seconds. A later reply arrives as a normal message.` : "";
    return `${state} Message id ${result.id}.${answer}${this.unread()}`;
  }

  /** Unread messages, or with `recent` the last ones including those already shown. */
  read(recent = false): string {
    const messages = recent ? this.recent : this.inbox;
    this.inbox = this.inbox.filter((message) => !messages.includes(message));
    return messages.length ? messages.map(({ text }) => text).join("\n\n") : "No messages.";
  }

  /** The sessions the user shared, or one of them. */
  sessions(id?: string, page?: number): Promise<string> {
    return id ? this.shelf.show(id, page) : this.shelf.list();
  }

  /** The key of the session the agent is in now, or "" while it is not saved. */
  private async current(): Promise<string> {
    const file = this.options.chat?.()?.file;
    return file ? this.shelf.keyOf(file) : "";
  }

  /** The look of the session that is open now: an agent can go on to another. */
  private async recall(): Promise<void> {
    const session = await this.current();
    if (!session || session === this.lookOwner) return;
    const known = this.store.config().looks[session];
    // Given before the session was saved for the first time.
    if (!known && !this.lookOwner && (this.look.name || this.look.color)) return this.dress(session, this.look);
    this.lookOwner = session;
    this.look = cleanLook(known ?? {}, lookOf(session))!;
    this.client.rename(this.look.name || this.defaultName);
  }

  private dress(session: string, look: Look): void {
    this.look = look;
    this.lookOwner = session;
    if (session) {
      this.store.keepLook(session, look);
    }
    this.client.rename(look.name || this.defaultName);
  }

  /** `/mesh name`, and the panel. */
  async rename(name: string): Promise<string> {
    this.dress(await this.current(), cleanLook({ name }, this.look)!);
    this.changed();
    return this.look.name ? `This agent is now called "${this.look.name}". Other agents reach it as ${this.client.name}.` : "This agent has no name of its own any more.";
  }

  private async detail(store: Store, own: boolean): Promise<Detail> {
    const session = await this.current();
    const { shared, trusted } = store.config();
    return {
      tasks: [], models: [], efforts: [], ...this.options.detail?.(), session,
      sharedWith: session in shared ? (own ? await Promise.all(Object.entries(trusted).map(([pub, note]) => note || fingerprint(pub))) : []) : null,
    };
  }

  private async change(change: Change): Promise<string> {
    if (change.look) {
      this.dress(await this.current(), cleanLook(change.look, this.look)!);
      return "Saved";
    }
    if ((await this.current()) !== change.session) throw new Error("The agent is in another session now. Try again.");
    if (change.share === undefined) {
      if (!this.options.change) throw new Error("This program does not let others switch its model");
      return this.options.change(change);
    }
    const file = this.options.chat?.()?.file;
    if (!file || (await this.shelf.keyOf(file)) !== change.session) throw new Error("This session is not saved, so it cannot be shared");
    if (change.share) {
      await this.shelf.share(file, this.options.folders?.());
      return "Shared. It follows this session until you stop";
    }
    await this.shelf.unshare(change.session);
    return "No longer shared";
  }

  private receive(message: Message): void {
    const text = renderMessage(message);
    const received = { id: message.id, device: message.from.device, text };
    this.recent.push(received);
    if (this.recent.length > RECENT_MAX) this.recent.shift();
    const wake = this.budget.take(message.from.id, message.from.device);
    if (!wake) this.options.notify(`Mesh: many messages from ${message.from.name}; they no longer start turns for a while.`);
    if (this.options.deliver(text, wake)) return;
    this.inbox.push(received);
    if (this.inbox.length > INBOX_MAX) this.dropOne();
  }

  /** The oldest of the device that takes up the most, so it cannot push out the others. */
  private dropOne(): void {
    const devices = Map.groupBy(this.inbox, ({ device }) => device);
    const [first] = [...devices.values()].reduce((most, list) => (list.length > most.length ? list : most));
    this.inbox.splice(this.inbox.indexOf(first!), 1);
    this.options.notify("Mesh: the inbox is full; an old unread message was dropped.");
  }

  private unread(): string {
    return this.inbox.length ? `\n${this.inbox.length} message(s) you have not answered or read: call mesh_inbox.` : "";
  }
}
