/** Tells the user's own panels, on approved devices, what an agent is doing. Only while a panel asks. */
import { statSync } from "node:fs";
import { CLOCKS_APART_MS, type MeshClient, type Peer } from "./client";
import { version } from "../package.json";
import { cleanDetail, readChange, type Change, type Detail, type Task } from "./detail";
import { cleanText, redact } from "./guard";
import type { Look } from "./look";
import type { Repo } from "./repo";
import type { Subagent } from "./subagents";
import type { Usage } from "./usage";
import { action, claudeSessionFile, foldersIn, liveChat, type Program, type Turn } from "./share";

export interface SpawnRequest {
  id: string;
  /** As in the name of an agent on the mesh. */
  name: string;
  task: string;
  folder: string;
  program: string;
  /** Of omp. The new one gets the same model, and not a dearer default. */
  profile: string;
  model: string;
}

/** What a panel on the agent's device may answer for a tool call. */
export type WaitAnswer = "once" | "session" | "deny";

/** Something the agent waits for its user to answer before it goes on. */
export interface Wait {
  /** Its own, to answer it by. */
  id: string;
  /** "approval": a tool call to allow or deny. "ask": a question in its own tab, answered there. */
  kind: "approval" | "ask";
  /** The call or the question. */
  text: string;
  /** Of an approval that a panel may answer. */
  answers?: WaitAnswer[];
  /** Of a question: what it offers to pick from. */
  options?: string[];
}

export interface Activity {
  /** "online" when the program does not say what it does. */
  state: "working" | "idle" | "online";
  /** The session's title. */
  task: string;
  usage?: Usage;
  /** What it does right now, such as "bash: bun test". */
  doing?: string;
  /** How far it is with its own list of tasks. */
  progress?: { done: number; total: number };
  /** The agents it started for parts of its work. */
  subagents?: Subagent[];
  /** The repository it works in. */
  repo?: Repo;
  /** How panels show it. */
  look?: Look;
  /** One more agent it asks the user for. Only panels on its device hear of it. */
  spawn?: SpawnRequest;
  /** What it waits for its user to answer. */
  waits?: Wait[];
}

/** The Tern tab it runs in, for a panel on its device to show it. */
const PANE = /^\d{1,20}$/.test(process.env.TERN_PANE ?? "") ? process.env.TERN_PANE : undefined;

export interface Source {
  file: string;
  program: Program;
}

export interface Watched {
  activity(): Activity | null | Promise<Activity | null>;
  /** The session file, for a panel that has this chat open. */
  chat(): Source | null;
  /** The answer it writes right now, which is not in the file yet. */
  writing?(): string;
  /** Folders it worked in, besides what the file says. */
  folders(): string[];
  /** `own` when it is for a panel on this device. */
  detail(own: boolean): Promise<Detail>;
  change(change: Change): Promise<string>;
  /** Whether that device is this one. */
  isOwn(device: string): boolean;
  /** Whether that device may read a chat that worked in these folders. */
  mayRead(device: string, folders: string[]): boolean;
}

/** A panel asks again within this time, or it is gone. */
export const WATCH_MS = 90_000;
/** How often to look: a chat that is open is to feel live. */
const OPEN_MS = 500;
const EVERY_MS = 2_000;
/**
 * The first change goes out at once, the ones right after it together. All agents
 * of a device share two messages a second, and most of that is for themselves.
 */
const CHAT_SPACE_MS = 2_000;
/** With one chat open there is room for more, and an answer is to flow. */
const ONE_CHAT_SPACE_MS = 1_000;
const SPACE_MS = 4_000;
/** Of an agent whose chat nobody has open. */
const CLOSED_SPACE_MS = 8_000;
/** The start of an answer that tells whether the file has it: there, a long one is cut. */
const KNOWN_BY = 400;
const WRITING_MAX = 8_000;
/** A longer one loses its start in steps this large: a panel draws it anew each time. */
const WRITING_STEP = 4_000;
const WATCHERS_MAX = 40;
const PER_DEVICE_MAX = 5;
/** Chats opened and changes asked for, per device: answers count towards what this device may send. */
const ASKS_MAX = 10;
const ASKS_MS = 30_000;
/** A change is meant for now, not for whenever the relay hands it over. */
const CHANGE_MS = 60_000;
const SWITCH_MS = 30_000;

interface Watcher {
  device: string;
  until: number;
  told: string;
  toldAt: number;
  state: string;
  /** It has this agent's chat open; the state of the file it has seen. */
  chat: boolean;
  seen: string;
  seenAt: number;
  /** The state of the file whose turns it got. After that it only needs what is being written. */
  turns: string;
  detail: string;
  detailAt: number;
}

export class ActivityFeed {
  private readonly watchers = new Map<string, Watcher>();
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  private again = false;
  private toldAll = 0;
  /** The chat as last read. */
  private last: { file: string; stamp: string; turns: Turn[] } | null = null;
  /** Folders the session file names, up to `size`. They add up. */
  private known: { file: string; size: number; folders: Set<string> } | null = null;
  private readonly asks = new Map<string, number[]>();
  /** When the last change of each device was sent, by its own clock. */
  private readonly changed = new Map<string, number>();
  private changing = Promise.resolve();
  private switching = false;
  private learning: Promise<unknown> = Promise.resolve();

  constructor(private readonly client: MeshClient, private readonly watched: Watched) {}

  watchedBy(from: Peer, chat: boolean): void {
    // A panel that was closed must not take the place of a new one.
    const online = new Set(this.client.peers().map(({ id }) => id));
    for (const id of this.watchers.keys()) if (!online.has(id)) this.watchers.delete(id);
    const known = this.watchers.get(from.id);
    const sameDevice = [...this.watchers.values()].filter(({ device }) => device === from.device).length;
    if (!known && (this.watchers.size >= WATCHERS_MAX || sameDevice >= PER_DEVICE_MAX)) return;
    const opened = chat && !known?.chat && this.mayAsk(from.device);
    this.watchers.set(from.id, {
      device: from.device, until: Date.now() + WATCH_MS, told: known?.told ?? "", toldAt: known?.toldAt ?? 0, state: known?.state ?? "", seenAt: opened ? 0 : (known?.seenAt ?? 0), chat: chat && (opened || known?.chat === true), seen: opened ? "" : (known?.seen ?? ""), turns: opened ? "" : (known?.turns ?? ""),
      detail: opened ? "" : (known?.detail ?? ""), detailAt: opened ? 0 : (known?.detailAt ?? 0),
    });
    this.timer ??= setInterval(() => {
      const open = [...this.watchers.values()].some((watcher) => watcher.chat);
      if (open || Date.now() - this.toldAll >= EVERY_MS) void this.tell();
    }, OPEN_MS);
    this.timer.unref();
    if (!known || opened) void this.tell();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.watchers.clear();
  }

  /** Something happened: whoever watches hears it now, not at the next look. */
  poke(): void {
    if (this.watchers.size > 0) void this.tell();
  }

  private async tell(): Promise<void> {
    if (this.busy) return void (this.again = true);
    this.busy = true;
    this.toldAll = Date.now();
    try {
      for (const [id, { until }] of this.watchers) if (Date.now() > until) this.watchers.delete(id);
      if (this.watchers.size === 0) return this.stop();
      await this.tellActivity();
      await this.tellChat();
    } catch {
      // A session file being replaced, say. The next round tries again.
    } finally {
      this.busy = false;
      if (this.again) {
        this.again = false;
        void this.tell();
      }
    }
  }

  private mayAsk(device: string): boolean {
    if (this.watched.isOwn(device)) return true;
    const now = Date.now();
    const recent = (this.asks.get(device) ?? []).filter((at) => now - at < ASKS_MS);
    if (recent.length >= ASKS_MAX) return false;
    this.asks.set(device, [...recent, now]);
    return true;
  }

  /** A panel wants to switch the model, or share the session. One at a time, in the order they came. */
  change(from: Peer, value: unknown, sentAt: number): Promise<void> {
    const change = readChange(value);
    if (!change || !this.mayAsk(from.device)) return Promise.resolve();
    this.changing = this.changing.then(async () => {
      const answer = await this.apply(from.device, change, sentAt).then(
        (text) => ({ ok: true, text }),
        (error: unknown) => ({ ok: false, text: error instanceof Error ? error.message : String(error) }),
      );
      await this.client.share(from.id, { t: "changed", ...answer, ...(change.spawn ? { spawn: change.spawn.id } : {}) });
      void this.tell();
    }).catch(() => {}); // The panel left.
    return this.changing;
  }

  private async apply(device: string, change: Change, sentAt: number): Promise<string> {
    const own = this.watched.isOwn(device);
    if (!own && change.spawn) throw new Error("An agent is started from its own device only");
    if (!own && change.approval) throw new Error("A tool call is allowed from its own device only");
    // Sharing too: a copy goes to the devices approved there, and those may read the chat already.
    if (!own && !this.mayRead(device, await this.learn())) {
      throw new Error("That agent's device does not let this one change it: run `mesh chats on` there");
    }
    if (Date.now() - sentAt > CHANGE_MS + (own ? 0 : CLOCKS_APART_MS) || sentAt <= (this.changed.get(device) ?? 0)) {
      throw new Error("That arrived too late and was not done. Try again.");
    }
    this.changed.set(device, sentAt);
    // Not held up by a model being switched.
    if (change.share !== undefined || change.approval) return this.watched.change(change);
    // One that hangs must not hold up the rest, nor finish after a later one.
    if (this.switching) throw new Error("The last switch is not done yet. Try again in a moment.");
    this.switching = true;
    const work = this.watched.change(change).finally(() => (this.switching = false));
    return Promise.race([work, Bun.sleep(SWITCH_MS).then((): never => {
      throw new Error("This takes long. It can still happen.");
    })]);
  }

  /** Brings the folders of the session up to date, which decide who may read it. */
  private learn(): Promise<Source | null> {
    const next = this.learning.then(() => this.readFolders());
    this.learning = next.catch(() => null);
    return next;
  }

  private async readFolders(): Promise<Source | null> {
    const source = this.watched.chat();
    if (!source) return null;
    const size = statSync(source.file, { throwIfNoEntry: false })?.size ?? 0;
    const last = this.known?.file === source.file ? this.known : null;
    if (last?.size === size) return source;
    const from = last && last.size < size ? last.size : 0;
    const found = size > 0 ? await foldersIn(source.file, from) : [];
    this.known = { file: source.file, size, folders: new Set([...(last?.folders ?? []), ...found]) };
    return source;
  }

  /** Not as long as the folders of that session are unknown. */
  private mayRead(device: string, source: Source | null): boolean {
    if (this.watched.isOwn(device)) return true;
    if (source && this.known?.file !== source.file) return false;
    return this.watched.mayRead(device, [...(source ? this.known!.folders : []), ...this.watched.folders()]);
  }

  /** Whether any of them is on another device that may read chats at all. */
  private forOthers(watchers: Iterable<Watcher>): boolean {
    return [...watchers].some(({ device }) => !this.watched.isOwn(device) && this.watched.mayRead(device, []));
  }

  private async tellActivity(): Promise<void> {
    const activity = await this.watched.activity();
    if (!activity) return;
    const task = redact(activity.task).replace(/\p{Co}/gu, "").trim().slice(0, 120);
    const { usage, doing, progress, subagents, repo, look, spawn, waits } = activity;
    // A new state or look is worth a message of its own, and so is a subagent that starts or ends, and a question.
    const state = `${activity.state} ${JSON.stringify([look, spawn?.id, subagents?.map(({ id, status }) => `${id} ${status}`), waits?.map(({ id }) => id)])}`;
    // After the activity, so that its folder is among them.
    const source = this.forOthers(this.watchers.values()) ? await this.learn() : this.watched.chat();
    for (const [id, watcher] of this.watchers) {
      // A command says as much as the chat it is in. That it waits for an answer, every panel may know.
      const [own, reads] = [this.watched.isOwn(watcher.device), this.mayRead(watcher.device, source)];
      const asks = waits?.map(({ answers, text, options, ...wait }) => ({ ...wait, text: reads ? text : "", ...(own && answers ? { answers } : {}), ...(reads && options ? { options } : {}) }));
      const frame = {
        t: "activity", state: activity.state, task, usage, repo, look, ...(reads ? { doing, progress, subagents } : {}), ...(spawn && own ? { spawn } : {}),
        ...(asks?.length ? { waits: asks } : {}), ...(own && PANE ? { pane: PANE } : {}),
      };
      const text = JSON.stringify(frame);
      if (watcher.told === text || (watcher.state === state && Date.now() - watcher.toldAt < (watcher.chat ? SPACE_MS : CLOSED_SPACE_MS))) continue;
      Object.assign(watcher, { told: text, toldAt: Date.now(), state });
      this.client.share(id, frame).catch(() => void (watcher.told = ""));
    }
  }

  private async tellChat(): Promise<void> {
    const space = [...this.watchers.values()].filter(({ chat }) => chat).length > 1 ? CHAT_SPACE_MS : ONE_CHAT_SPACE_MS;
    const open = [...this.watchers].filter(([, { chat, seenAt }]) => chat && Date.now() - seenAt >= space);
    if (open.length === 0) return;
    const others = this.forOthers(open.map(([, watcher]) => watcher));
    // Nobody may read it: do not read the file either.
    if (!others && !open.some(([, { device }]) => this.watched.isOwn(device))) {
      for (const [id, watcher] of open) this.tellTurns(id, watcher, "private", { t: "chat", private: true });
      return;
    }
    const source = this.watched.chat();
    if (source) await this.readChat(source);
    // After the chat, so that no folder in it is missed.
    const learned = others ? await this.learn() : source;
    if (learned?.file !== source?.file) return; // Another session by now: the next round.
    const last = source ? this.last : null;
    const writing = this.writing(last?.turns.findLast(({ role, to }) => role === "agent" && !to));
    const turns = `${source?.file} ${last?.stamp}`;
    for (const [id, watcher] of open) {
      if (!this.mayRead(watcher.device, source)) {
        this.tellTurns(id, watcher, "private", { t: "chat", private: true });
        continue;
      }
      const detail = { t: "detail", version, ...cleanDetail(await this.watched.detail(this.watched.isOwn(watcher.device))) };
      if (this.watched.chat()?.file !== source?.file) return;
      const text = JSON.stringify(detail);
      if (watcher.detail !== text && Date.now() - watcher.detailAt >= CHAT_SPACE_MS) {
        Object.assign(watcher, { detail: text, detailAt: Date.now() });
        this.client.share(id, detail).catch(() => void (watcher.detail = ""));
      }
      this.tellTurns(id, watcher, `${turns} ${writing.length}`,
        watcher.turns === turns ? { t: "writing", text: writing } : { t: "chat", turns: last?.turns ?? [], writing }, turns);
    }
  }

  private tellTurns(id: string, watcher: Watcher, seen: string, what: object, turns = ""): void {
    if (watcher.seen === seen) return;
    Object.assign(watcher, { seen, seenAt: Date.now(), turns });
    this.client.share(id, what).catch(() => void Object.assign(watcher, { seen: "", turns: "" }));
  }

  /** What it is writing, up to the last whole word: half a credential would not be known as one. */
  private writing(last: Turn | undefined): string {
    const text = this.watched.writing?.() ?? "";
    const clean = redact(cleanText(text.slice(0, text.search(/\s\S*$/) + 1))).trim();
    if (!clean || (last?.role === "agent" && last.text.includes(clean.slice(0, KNOWN_BY)))) return "";
    return clean.length > WRITING_MAX ? `…${clean.slice(Math.ceil((clean.length - WRITING_MAX) / WRITING_STEP) * WRITING_STEP)}` : clean;
  }

  private async readChat({ file, program }: Source): Promise<void> {
    const stat = statSync(file, { throwIfNoEntry: false });
    const stamp = stat ? `${stat.mtimeMs} ${stat.size}` : "none";
    if (this.last?.file === file && this.last.stamp === stamp) return;
    this.last = { file, stamp, turns: stat ? await liveChat(file, program) : [] };
  }
}

const TAIL = 256 * 1024;
/** A turn that wrote nothing for this long was most likely cut off. */
const SILENT_MS = 15 * 60_000;

/**
 * Claude Code does not tell its MCP servers what the session is doing, but its
 * session file shows whose turn it is. After /clear the session has a new file
 * that this process does not learn about; it then stays idle here.
 */
export function claudeChat(id = process.env.CLAUDE_CODE_SESSION_ID): Source | null {
  try {
    return id ? { file: claudeSessionFile(id), program: "claude-code" } : null;
  } catch {
    return null; // Nothing was said yet.
  }
}

/** Claude Code's own list of tasks, as its session file tells it. Only what is new is read. */
export class ClaudeTasks {
  private file = "";
  private size = 0;
  private items = new Map<string, Task>();
  private busy = false;

  get list(): Detail["tasks"] {
    return this.items.size ? [{ title: "Tasks", items: [...this.items.values()] }] : [];
  }

  get progress(): Activity["progress"] {
    const items = [...this.items.values()].filter(({ status }) => status !== "dropped");
    return items.length ? { done: items.filter(({ status }) => status === "done").length, total: items.length } : undefined;
  }

  async read(file: string, size: number): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      if (file !== this.file || size < this.size) Object.assign(this, { file, size: 0, items: new Map() });
      const STEP = 8 * 1024 * 1024;
      while (this.size < size) {
        const bytes = await Bun.file(file).slice(this.size, Math.min(size, this.size + STEP)).bytes();
        const end = bytes.lastIndexOf(10) + 1;
        // A line longer than that holds no task; one still being written comes later.
        if (end === 0 && bytes.length < STEP) return;
        for (const line of new TextDecoder().decode(bytes.subarray(0, end)).split("\n")) if (/"Task(?:Update|Create)"|"TodoWrite"|"toolUseResult":\{"task":/.test(line)) this.take(line);
        this.size += end || bytes.length;
      }
    } finally {
      this.busy = false;
    }
  }

  private take(line: string): void {
    let entry: Record<string, any>;
    try {
      entry = JSON.parse(line);
    } catch {
      return;
    }
    if (entry.isSidechain) return;
    const made = entry.toolUseResult?.task;
    if (made?.id && made.subject) this.items.set(String(made.id), { text: String(made.subject), status: "pending" });
    const STATUS: Record<string, Task["status"]> = { pending: "pending", in_progress: "active", completed: "done", deleted: "dropped" };
    for (const { name, input } of Array.isArray(entry.message?.content) ? entry.message.content : []) {
      const item = name === "TaskUpdate" ? this.items.get(String(input?.taskId)) : undefined;
      if (item) {
        item.status = STATUS[input.status] ?? item.status;
        item.text = input.subject ? String(input.subject) : item.text;
      } else if (name === "TodoWrite" && Array.isArray(input?.todos)) {
        // Older versions write the whole list each time.
        this.items = new Map(input.todos.map((todo: any, at: number) => [`todo ${at}`, { text: String(todo?.content ?? ""), status: STATUS[todo?.status] ?? "pending" }]));
      }
    }
  }
}

export function claudeActivity(id = process.env.CLAUDE_CODE_SESSION_ID, tasks = new ClaudeTasks()): () => Promise<Activity | null> {
  let task = "";
  let known: ({ stamp: string } & Awaited<ReturnType<typeof read>>) | null = null;
  return async () => {
    if (!id) return null;
    const file = claudeChat(id)?.file;
    if (!file) return { state: "idle", task };
    const { size, mtimeMs } = statSync(file);
    // Just changed: it can change again within the same millisecond, and look the same.
    const settled = Date.now() - mtimeMs > 100;
    const stamp = settled ? `${file} ${size} ${mtimeMs}` : "";
    if (!known || !settled || known.stamp !== stamp) known = { stamp, ...(await read(file, size)) };
    const { state, title, usage, doing, asks } = known;
    await tasks.read(file, size);
    const { progress } = tasks;
    task = title || task;
    // A question keeps the file still for as long as the user takes.
    const working = state === "working" && (asks !== undefined || Date.now() - mtimeMs < SILENT_MS);
    return {
      state: working ? "working" : "idle", task, ...(working && doing ? { doing } : {}), ...(usage ? { usage } : {}), ...(progress ? { progress } : {}),
      ...(working && asks ? { waits: [asks] } : {}),
    };
  };

  async function read(file: string, size: number): Promise<{ state?: Activity["state"]; title: string; usage?: Usage; doing?: string; asks?: Wait }> {
    const lines = (await Bun.file(file).slice(Math.max(0, size - TAIL)).text()).split("\n");
    let state: Activity["state"] | undefined;
    let title = "";
    let usage: Usage | undefined;
    let cost: number | undefined;
    let doing: string | undefined;
    let asks: Wait | undefined;
    for (const line of lines.reverse()) {
      if (state && title && usage && cost !== undefined) break;
      let entry: Record<string, any>;
      try {
        entry = JSON.parse(line);
      } catch {
        continue; // Cut at the start of the tail, or still being written.
      }
      title ||= String(entry.customTitle ?? entry.aiTitle ?? "");
      if (entry.type === "cost-state") cost ??= entry.totalCostUSD;
      const spent = entry.message?.usage;
      if (!usage && entry.type === "assistant" && !entry.isSidechain && spent) {
        const tokens = (spent.input_tokens ?? 0) + (spent.cache_read_input_tokens ?? 0) + (spent.cache_creation_input_tokens ?? 0);
        // Claude Code does not tell its plugins how large the context may get, nor the account's limits.
        usage = { model: String(entry.message.model ?? ""), tokens, limits: [] };
      }
      if (state || entry.isSidechain || entry.isMeta || (entry.type !== "assistant" && entry.type !== "user")) continue;
      if (entry.type === "assistant") {
        const call = entry.message?.content?.findLast?.((block: any) => block?.type === "tool_use");
        if (call) doing = action(call.name, call.input);
        // Its last word, still without an answer.
        if (call?.name === "AskUserQuestion" && typeof call.id === "string") {
          const words = redact(cleanText(String(call.input?.questions?.[0]?.question ?? "It asks you something"))).replace(/\s+/g, " ").trim().slice(0, 400);
          const offered: unknown = call.input?.questions?.[0]?.options;
          const options = Array.isArray(offered)
            ? offered.slice(0, 8).map((option: { label?: unknown }) => redact(cleanText(String(option?.label ?? ""))).replace(/\s+/g, " ").trim().slice(0, 80)).filter(Boolean)
            : [];
          asks = { id: call.id.slice(0, 100), kind: "ask", text: words, ...(options.length ? { options } : {}) };
        }
      }
      if (entry.type === "assistant") state = entry.message?.stop_reason === "tool_use" || !entry.message?.stop_reason ? "working" : "idle";
      else state = /\[Request interrupted|"<(?:local-)?command-/.test(JSON.stringify(entry.message?.content ?? "")) ? "idle" : "working";
    }
    return { state, title, doing, ...(asks ? { asks } : {}), ...(usage ? { usage: { ...usage, cost } } : {}) };
  }
}
