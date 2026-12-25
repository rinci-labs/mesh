/** Tells the user's own panels, on approved devices, what an agent is doing. Only while a panel asks. */
import { statSync } from "node:fs";
import { CLOCKS_APART_MS, type MeshClient, type Peer } from "./client";
import { cleanDetail, readChange, type Change, type Detail } from "./detail";
import { redact } from "./guard";
import type { Usage } from "./usage";
import { action, claudeSessionFile, foldersIn, liveChat, type Program, type Turn } from "./share";

export interface Activity {
  state: "working" | "idle";
  /** The session's title. */
  task: string;
  usage?: Usage;
  /** What it does right now, such as "bash: bun test". */
  doing?: string;
  /** How far it is with its own list of tasks. */
  progress?: { done: number; total: number };
}

export interface Source {
  file: string;
  program: Program;
}

export interface Watched {
  activity(): Activity | null | Promise<Activity | null>;
  /** The session file, for a panel that has this chat open. */
  chat(): Source | null;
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
const EVERY_MS = 2_000;
const WATCHERS_MAX = 40;
const PER_DEVICE_MAX = 5;
/** Chats opened and changes asked for, per device: answers count towards what this device may send. */
const ASKS_MAX = 10;
const ASKS_MS = 30_000;
/** A change is meant for now, not for whenever the relay hands it over. */
const CHANGE_MS = 60_000;

interface Watcher {
  device: string;
  until: number;
  told: string;
  /** It has this agent's chat open; the state of the file it has seen. */
  chat: boolean;
  seen: string;
  detail: string;
}

export class ActivityFeed {
  private readonly watchers = new Map<string, Watcher>();
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  /** The chat as last read. */
  private last: { file: string; stamp: string; turns: Turn[] } | null = null;
  /** Folders the session file names, up to `size`. They add up. */
  private known: { file: string; size: number; folders: Set<string> } | null = null;
  private readonly asks = new Map<string, number[]>();
  /** When the last change of each device was sent, by its own clock. */
  private readonly changed = new Map<string, number>();
  private changing = Promise.resolve();
  private learning: Promise<unknown> = Promise.resolve();

  constructor(private readonly client: MeshClient, private readonly watched: Watched) {}

  watchedBy(from: Peer, chat: boolean): void {
    const known = this.watchers.get(from.id);
    const sameDevice = [...this.watchers.values()].filter(({ device }) => device === from.device).length;
    if (!known && (this.watchers.size >= WATCHERS_MAX || sameDevice >= PER_DEVICE_MAX)) return;
    const opened = chat && !known?.chat && this.mayAsk(from.device);
    this.watchers.set(from.id, {
      device: from.device, until: Date.now() + WATCH_MS, told: known?.told ?? "", chat: chat && (opened || known?.chat === true), seen: opened ? "" : (known?.seen ?? ""),
      detail: opened ? "" : (known?.detail ?? ""),
    });
    this.timer ??= setInterval(() => void this.tell(), EVERY_MS);
    this.timer.unref();
    if (!known || opened) void this.tell();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
    this.watchers.clear();
  }

  private async tell(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const [id, { until }] of this.watchers) if (Date.now() > until) this.watchers.delete(id);
      if (this.watchers.size === 0) return this.stop();
      await this.tellActivity();
      await this.tellChat();
    } catch {
      // A session file being replaced, say. The next round tries again.
    } finally {
      this.busy = false;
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
      await this.client.share(from.id, { t: "changed", ...answer });
      void this.tell();
    }).catch(() => {}); // The panel left.
    return this.changing;
  }

  private async apply(device: string, change: Change, sentAt: number): Promise<string> {
    const own = this.watched.isOwn(device);
    // Sharing sends the session on to more devices: only the one it runs on decides that.
    if (!own && change.share !== undefined) throw new Error("A session is shared from its own device only");
    if (!own && !this.mayRead(device, await this.learn())) {
      throw new Error("That agent's device does not let this one change it: run `mesh chats on` there");
    }
    if (Date.now() - sentAt > CHANGE_MS + (own ? 0 : CLOCKS_APART_MS) || sentAt <= (this.changed.get(device) ?? 0)) {
      throw new Error("That arrived too late and was not done. Try again.");
    }
    this.changed.set(device, sentAt);
    // One that hangs must not hold up the next.
    return Promise.race([this.watched.change(change), Bun.sleep(CHANGE_MS / 2).then((): never => {
      throw new Error("The agent did not answer in time");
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
    const { state, usage, doing, progress } = activity;
    // After the activity, so that its folder is among them.
    const source = this.forOthers(this.watchers.values()) ? await this.learn() : this.watched.chat();
    for (const [id, watcher] of this.watchers) {
      // A command says as much as the chat it is in.
      const frame = { t: "activity", state, task, usage, ...(this.mayRead(watcher.device, source) ? { doing, progress } : {}) };
      const text = JSON.stringify(frame);
      if (watcher.told === text) continue;
      watcher.told = text;
      this.client.share(id, frame).catch(() => void (watcher.told = ""));
    }
  }

  private async tellChat(): Promise<void> {
    const open = [...this.watchers].filter(([, { chat }]) => chat);
    const others = this.forOthers(open.map(([, watcher]) => watcher));
    // Nobody may read it: do not read the file either.
    if (!others && !open.some(([, { device }]) => this.watched.isOwn(device))) {
      for (const [id, watcher] of open) this.tellTurns(id, watcher, "private", { private: true });
      return;
    }
    const source = this.watched.chat();
    if (source) await this.readChat(source);
    // After the chat, so that no folder in it is missed.
    const learned = others ? await this.learn() : source;
    if (learned?.file !== source?.file) return; // Another session by now: the next round.
    const last = source ? this.last : null;
    for (const [id, watcher] of open) {
      if (!this.mayRead(watcher.device, source)) {
        this.tellTurns(id, watcher, "private", { private: true });
        continue;
      }
      const detail = { t: "detail", ...cleanDetail(await this.watched.detail(this.watched.isOwn(watcher.device))) };
      if (this.watched.chat()?.file !== source?.file) return;
      const text = JSON.stringify(detail);
      if (watcher.detail !== text) {
        watcher.detail = text;
        this.client.share(id, detail).catch(() => void (watcher.detail = ""));
      }
      this.tellTurns(id, watcher, `${source?.file} ${last?.stamp}`, { turns: last?.turns ?? [] });
    }
  }

  private tellTurns(id: string, watcher: Watcher, seen: string, what: object): void {
    if (watcher.seen === seen) return;
    watcher.seen = seen;
    this.client.share(id, { t: "chat", ...what }).catch(() => void (watcher.seen = ""));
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

export function claudeActivity(id = process.env.CLAUDE_CODE_SESSION_ID): () => Promise<Activity | null> {
  let task = "";
  return async () => {
    if (!id) return null;
    const file = claudeChat(id)?.file;
    if (!file) return { state: "idle", task };
    const { size, mtimeMs } = statSync(file);
    const lines = (await Bun.file(file).slice(Math.max(0, size - TAIL)).text()).split("\n");
    let state: Activity["state"] | undefined;
    let title = "";
    let usage: Usage | undefined;
    let cost: number | undefined;
    let doing: string | undefined;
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
      }
      if (entry.type === "assistant") state = entry.message?.stop_reason === "tool_use" || !entry.message?.stop_reason ? "working" : "idle";
      else state = /\[Request interrupted|"<(?:local-)?command-/.test(JSON.stringify(entry.message?.content ?? "")) ? "idle" : "working";
    }
    task = title || task;
    const working = state === "working" && Date.now() - mtimeMs < SILENT_MS;
    return { state: working ? "working" : "idle", task, ...(working && doing ? { doing } : {}), ...(usage ? { usage: { ...usage, cost } } : {}) };
  };
}
