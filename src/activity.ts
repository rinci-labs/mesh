/** Tells the user's own panels, on approved devices, what an agent is doing. Only while a panel asks. */
import { statSync } from "node:fs";
import type { MeshClient, Peer } from "./client";
import { redact } from "./guard";
import type { Usage } from "./usage";
import { claudeSessionFile, liveChat, type Program, type Turn } from "./share";

export interface Activity {
  state: "working" | "idle";
  /** The session's title. */
  task: string;
  usage?: Usage;
}

export interface Source {
  file: string;
  program: Program;
  /** Folders it worked in, besides what the file says. */
  folders?: string[];
}

export interface Watched {
  activity(): Activity | null | Promise<Activity | null>;
  /** The session file, for a panel that has this chat open. */
  chat(): Source | null;
  /** Whether that device may read a chat that worked in these folders. */
  mayRead(device: string, folders: string[]): boolean;
}

/** A panel asks again within this time, or it is gone. */
export const WATCH_MS = 90_000;
const EVERY_MS = 2_000;
const WATCHERS_MAX = 40;
const PER_DEVICE_MAX = 5;

interface Watcher {
  device: string;
  until: number;
  told: string;
  /** It has this agent's chat open; the state of the file it has seen. */
  chat: boolean;
  seen: string;
}

export class ActivityFeed {
  private readonly watchers = new Map<string, Watcher>();
  private timer: NodeJS.Timeout | undefined;
  private busy = false;
  /** The chat as last read. Folders add up: the file is read from its end only. */
  private last: { file: string; stamp: string; turns: Turn[]; folders: Set<string> } | null = null;

  constructor(private readonly client: MeshClient, private readonly watched: Watched) {}

  watchedBy(from: Peer, chat: boolean): void {
    const known = this.watchers.get(from.id);
    const sameDevice = [...this.watchers.values()].filter(({ device }) => device === from.device).length;
    if (!known && (this.watchers.size >= WATCHERS_MAX || sameDevice >= PER_DEVICE_MAX)) return;
    const opened = chat && !known?.chat;
    this.watchers.set(from.id, {
      device: from.device, until: Date.now() + WATCH_MS, told: known?.told ?? "", chat, seen: opened ? "" : (known?.seen ?? ""),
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

  private async tellActivity(): Promise<void> {
    const activity = await this.watched.activity();
    if (!activity) return;
    const task = redact(activity.task).replace(/\p{Co}/gu, "").trim().slice(0, 120);
    const { state, usage } = activity;
    const frame = { t: "activity", state, task, usage };
    const text = JSON.stringify(frame);
    for (const [id, watcher] of this.watchers) {
      if (watcher.told === text) continue;
      watcher.told = text;
      this.client.share(id, frame).catch(() => void (watcher.told = ""));
    }
  }

  private async tellChat(): Promise<void> {
    const open = [...this.watchers].filter(([, { chat }]) => chat);
    if (open.length === 0) return;
    const source = this.watched.chat();
    // Nobody may read it anyway: do not read the file either.
    if (source && open.some(([, { device }]) => this.watched.mayRead(device, []))) await this.readChat(source);
    const last = source && this.last?.file === source.file ? this.last : null;
    for (const [id, watcher] of open) {
      const allowed = this.watched.mayRead(watcher.device, [...(last?.folders ?? []), ...(source?.folders ?? [])]);
      const seen = allowed ? `${source?.file} ${last?.stamp}` : "private";
      if (watcher.seen === seen) continue;
      watcher.seen = seen;
      this.client.share(id, allowed ? { t: "chat", turns: last?.turns ?? [] } : { t: "chat", private: true })
        .catch(() => void (watcher.seen = ""));
    }
  }

  private async readChat({ file, program }: Source): Promise<void> {
    const stat = statSync(file, { throwIfNoEntry: false });
    const stamp = stat ? `${stat.mtimeMs} ${stat.size}` : "none";
    const last = this.last?.file === file ? this.last : null;
    if (last?.stamp === stamp) return;
    const { turns, folders } = stat ? await liveChat(file, program) : { turns: [], folders: [] };
    this.last = { file, stamp, turns, folders: new Set([...(last?.folders ?? []), ...folders]) };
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
      if (entry.type === "assistant") state = entry.message?.stop_reason === "tool_use" || !entry.message?.stop_reason ? "working" : "idle";
      else state = /\[Request interrupted|"<(?:local-)?command-/.test(JSON.stringify(entry.message?.content ?? "")) ? "idle" : "working";
    }
    task = title || task;
    return { state: state === "working" && Date.now() - mtimeMs < SILENT_MS ? "working" : "idle", task, ...(usage ? { usage: { ...usage, cost } } : {}) };
  };
}
