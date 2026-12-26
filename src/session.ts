/** What every kind of agent gets from the mesh, whichever program hosts it. */
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { ActivityFeed, type Activity, type SpawnRequest, type Watched } from "./activity";
import { KEEPER, MeshClient, MONITOR, type Message, type Peer } from "./client";
import { cleanName, cleanText, renderMessage, SHORT_ID, WakeBudget } from "./guard";
import type { Change, Detail } from "./detail";
import { cleanLook, lookOf, type Look } from "./look";
import { Images, imagesIn, whereabouts, withoutNames } from "./images";
import { repoOf } from "./repo";
import { Asking, findSaved, readSaved, recentHere, savedId, sessionName } from "./local";
import { ExcludedError, Shelf, showPage } from "./share";
import { fingerprint, openInvite, readInvite, refuseProjectSettings, Store } from "./store";
import { ShareSync } from "./sync";

export interface SessionOptions {
  kind: string;
  cwd: string;
  /**
   * Hands a message to the running agent. `wake` says whether it may start a
   * turn. Returns true only when the agent is certain to see it; otherwise the
   * message also stays in the inbox until the agent reads or answers it.
   * `images` are files that came with it; the text says where they are, too.
   */
  deliver(text: string, wake: boolean, message?: Message, images?: string[]): boolean;
  /** The host keeps the peer of a message beside its text, so the model need not read it. */
  keepsPeer?: boolean;
  /** The profile the program runs with, to start another one alike. */
  profile?(): { profile: string; model: string };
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
  /** The agent is about to read a session that worked in these folders, which the user keeps out of the mesh. */
  reads?(folders: string[]): void;
  /** Tasks and models, for a panel that has this agent open. */
  detail?(): Partial<Detail>;
  /** Switches the model or the effort, and says what came of it. */
  change?(change: Change): Promise<string>;
  store?: Store;
  /** Where omp and Claude Code keep their sessions, if not in the home folder. */
  home?: string;
  /** Starts agents for approved devices. True when the data was about that. */
  starts?(from: Peer, data: unknown, sentAt: number): boolean;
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
/** Agents one session can bring in, and how long its user has to answer. */
const SPAWN_MAX = 8;
const SPAWN_WAIT_MS = 15 * 60_000;
/** From the click until the new agent is online. */
const JOIN_WAIT_MS = 3 * 60_000;
const TASK_MAX = 4_000;

export interface SpawnArguments {
  name: string;
  task: string;
  folder?: string;
}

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
  private readonly images: Images;
  private readonly asking: Asking;
  private readonly feed: ActivityFeed;
  private look: Look;
  /** The session the look belongs to, once it is saved. */
  private lookOwner = "";
  /** It began without a saved session, and has none yet. */
  private started = false;
  private spawning: (SpawnRequest & { at: number }) | null = null;
  private spawned = 0;

  private constructor(
    client: (session: MeshSession) => MeshClient, readonly shelf: Shelf, private readonly store: Store,
    private readonly options: SessionOptions, private readonly defaultName: string,
  ) {
    this.client = client(this);
    this.look = this.firstLook(this.client.id);
    this.client.rename(this.title(this.look));
    this.images = new Images(store.dir, shelf.device.pub, (to, data) => this.client.share(to, data));
    this.sync = new ShareSync(this.client, store, shelf);
    this.asking = new Asking(this.client, shelf.device.pub, (text) => void options.deliver(text, true));
    this.feed = new ActivityFeed(this.client, {
      activity: async () => {
        const activity = await options.activity?.();
        if (!activity) return null;
        await this.recall();
        const { look } = this;
        if (this.spawning && Date.now() - this.spawning.at > SPAWN_WAIT_MS) this.spawning = null;
        const spawn = this.spawning ?? undefined;
        const folder = options.where?.() ?? options.cwd;
        if (store.isExcluded(folder)) return { ...activity, look, spawn };
        return { ...activity, look, spawn, repo: repoOf(folder, (other) => !store.isExcluded(other)) ?? undefined };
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
          else if (!self.asking.receive(from, data) && !self.images.receive(from, data) && !options.starts?.(from, data, sentAt)) self.sync.receive(from, data);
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
    // Not the home folder itself, where a program starts when no folder was asked for.
    if (options.kind !== KEEPER && resolve(options.cwd) !== resolve(homedir())) store.keepPlace(options.cwd);
    session.started = session.lookOwner === "";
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

  /** What it is called without a name from the user: the animal that the panel shows. */
  private title(look: Look): string {
    return look.name || (this.options.kind === KEEPER ? this.defaultName : look.animal);
  }

  /** For the agent itself, which cannot see how the user's panel shows it. */
  private self(): string {
    const { name, animal } = this.look;
    return `You are ${name || animal[0]!.toUpperCase() + animal.slice(1)} (${this.client.name}), shown to the user as ${/^[aeiou]/.test(animal) ? "an" : "a"} ${animal}.`;
  }

  identity(): string {
    return `On the mesh: ${this.self()} Others have such names, too: "Koala" is koala-1a2b.`;
  }

  /** Short, since agents ask often: ids and fingerprints only where a name does not do. */
  peers(): string {
    const { client } = this;
    const others = client.peers().filter(({ kind }) => kind !== MONITOR && kind !== KEEPER);
    const { trusted } = this.store.config();
    const lines = others.map((peer) => {
      // A stranger picks its own name, so the agent does not get to read it.
      if (!client.isTrusted(peer)) return `- an agent on the unapproved device ${peer.fingerprint}: its messages are held until the user runs \`mesh trust\``;
      const device = peer.device === this.shelf.device.pub ? "this device" : trusted[peer.device] || `device ${peer.fingerprint}`;
      const twin = others.some(({ id, name }) => id !== peer.id && name === peer.name);
      return `- ${peer.name} (${peer.kind} in ${peer.folder}, ${device}${twin ? `, id ${peer.id}` : ""})`;
    });
    const connection = client.status === "online" ? "" : ` Connection: ${client.status}${client.reason ? `, ${client.reason}` : ""}.`;
    return `${this.self()}${connection}\n${lines.length ? `Online:\n${lines.join("\n")}` : "No other agent is online."}${this.unread()}`;
  }

  async send(args: SendArguments, signal?: AbortSignal): Promise<string> {
    // Models see the start of an id.
    const replyTo = args.reply_to && (this.recent.findLast(({ id }) => id.startsWith(args.reply_to!))?.id ?? args.reply_to);
    const wait = Math.min(MAX_WAIT_SECONDS, Math.max(0, args.wait_seconds ?? 0));
    const result = await this.client.send(args.to, args.text, {
      replyTo,
      expectsReply: args.reply_expected,
      waitMs: wait * 1000,
      signal,
    });
    // An answer proves the agent saw the message.
    if (replyTo) this.inbox = this.inbox.filter(({ id }) => id !== replyTo);
    const state = result.state === "delivered"
      ? "Delivered."
      : "Queued: the agent is away or has not approved this device. The relay keeps it for up to 24 hours.";
    const answer = result.reply
      ? `\n${result.reply.replyTo ? "Reply:" : "This arrived while waiting. It does not say which message it answers:"}\n${renderMessage(result.reply)}`
      : wait > 0 ? `\nNo reply within ${wait} seconds. A later reply arrives as a normal message.` : "";
    return `${state} Id ${result.id.slice(0, SHORT_ID)}.${answer}${this.unread()}`;
  }

  /** Asks the user for one more agent. A panel shows it and starts the agent: nothing here can. */
  spawn({ name, task, folder }: SpawnArguments): string {
    if (this.spawning && Date.now() - this.spawning.at < SPAWN_WAIT_MS) throw new Error("The user has not answered your last request yet. Do not ask again.");
    if (this.spawned >= SPAWN_MAX) throw new Error(`This session brought in ${SPAWN_MAX} agents already. Give the work to one of them.`);
    const text = cleanText(task).trim();
    if (!text || text.length > TASK_MAX) throw new Error(`Give a task of at most ${TASK_MAX} characters`);
    const cwd = this.options.where?.() ?? this.options.cwd;
    const where = resolve(cwd, folder ?? ".");
    if (!statSync(where, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`No such folder: ${where}`);
    if (this.store.isExcluded(where)) throw new Error("The user keeps that folder out of the mesh");
    this.spawning = {
      id: crypto.randomUUID(), name: cleanName(name, 24), task: text, folder: where, program: this.options.kind, ...(this.options.profile?.() ?? { profile: "", model: "" }), at: Date.now(),
    };
    this.changed();
    const watched = this.client.peers().some(({ kind, device }) => kind === MONITOR && device === this.client.id.split(".")[0]);
    this.options.notify(`Mesh: this agent asks to start "${this.spawning.name}". Allow it in the Agents panel.`);
    return `Asked the user${watched ? "" : ", who has to open the Agents panel to see it"}. If they allow it, the agent gets the task by itself and answers you here. Go on or end your turn; do not wait or ask again.`;
  }

  private answerSpawn({ id, allow }: { id: string; allow: boolean }): string {
    const request = this.spawning;
    // Another panel can have been first.
    if (request?.id !== id) throw new Error("That request is answered already");
    this.spawning = null;
    if (!allow) {
      this.options.deliver(`(The user said no to starting "${request.name}". Do not ask for it again.)`, false);
      return "Not started";
    }
    this.spawned++;
    void this.brief(request);
    return `Starting ${request.name}`;
  }

  /** Gives the new agent its task once it is online, at no cost to either model. */
  private async brief({ name, task }: SpawnRequest): Promise<void> {
    const own = this.client.id.split(".")[0];
    const before = new Set(this.client.peers().map(({ id }) => id));
    for (const end = Date.now() + JOIN_WAIT_MS; Date.now() < end; await Bun.sleep(500)) {
      const joined = this.client.peers().find((peer) => peer.device === own && !before.has(peer.id) && peer.name.slice(0, -5) === name);
      if (!joined) continue;
      try {
        await this.client.send(joined.id, `The user let me start you for this task. Tell me the result in a few lines when it is done.\n\n${task}`, { expectsReply: true });
        this.options.deliver(`(${joined.name} is online and has its task. Its answer arrives here.)`, false);
        return;
      } catch {
        // It joins again under another connection, say.
      }
    }
    this.options.deliver(`("${name}" did not come online, so it did not get its task. Tell the user.)`, true);
  }

  /** Unread messages, or with `recent` the last ones including those already shown. */
  read(recent = false): string {
    const messages = recent ? this.recent : this.inbox;
    this.inbox = this.inbox.filter((message) => !messages.includes(message));
    return messages.length ? messages.map(({ text }) => text).join("\n\n") : "No messages.";
  }

  /** The sessions the user shared and the last ones here, or one of any device by its id, link, path or title. */
  async sessions(given?: string, page?: number): Promise<string> {
    const wanted = given?.trim();
    if (!wanted) return [await this.shelf.list(), await recentHere(this.store, [this.options.chat?.()?.file], this.options.home)].filter(Boolean).join("\n\n");
    if (this.shelf.has(wanted)) return this.shelf.show(wanted, page);
    const saved = await findSaved(wanted, this.store, this.options.home);
    if (!saved) {
      const { page: read, from } = await this.asking.read(wanted, page);
      return showPage(read, sessionName(wanted)!.slice(-8), from.fingerprint, "The user allowed you to read it.");
    }
    const { page: read, folders } = await readSaved(saved, page);
    const kept = folders.filter((folder) => this.store.isExcluded(folder));
    if (kept.length > 0) {
      // From here on this session knows what is in there, so it must not be shown elsewhere either.
      if (!this.options.reads) throw new ExcludedError("That session worked in a folder that the user keeps out of the mesh. Tell the user.");
      this.options.reads(kept);
    }
    return showPage(read, savedId(saved), "this device", kept.length > 0 ? "The user keeps its folder out of the mesh: pass nothing of it on to other agents." : "");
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
    // Saved for the first time now. It stays who it was until then, also when it is resumed.
    const { started } = this;
    this.started = false;
    if (!known && started) return this.dress(session, this.look);
    this.lookOwner = session;
    this.look = cleanLook(known ?? {}, this.firstLook(session))!;
    this.client.rename(this.title(this.look));
  }

  /** MESH_NAME also names it on its card. */
  private firstLook(seed: string): Look {
    return cleanLook({ name: process.env.MESH_NAME }, lookOf(seed))!;
  }

  private dress(session: string, look: Look): void {
    this.look = look;
    this.lookOwner = session;
    if (session) {
      this.store.keepLook(session, look);
    }
    this.client.rename(this.title(look));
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
    if (change.spawn) return this.answerSpawn(change.spawn);
    if (change.approval) {
      if (!this.options.change) throw new Error("This program does not take answers from a panel");
      return this.options.change(change);
    }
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
    const path = (name: string) => this.images.path(name);
    const images = imagesIn(message.text).filter((name) => name.endsWith(".webp") && !name.includes("/")).flatMap((name) => path(name) ?? []);
    const text = [renderMessage({ ...message, text: withoutNames(message.text) }, !this.options.keepsPeer), ...whereabouts(message.text, path)].join("\n");
    const received = { id: message.id, device: message.from.device, text };
    this.recent.push(received);
    if (this.recent.length > RECENT_MAX) this.recent.shift();
    const wake = this.budget.take(message.from.id, message.from.device);
    if (!wake) this.options.notify(`Mesh: many messages from ${message.from.name}; they no longer start turns for a while.`);
    if (this.options.deliver(text, wake, message, images)) return;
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
