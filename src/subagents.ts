/**
 * omp's subagents, for the panel to show under the agent that started them. omp binds this
 * extension again in each subagent session of the same process, so they meet here.
 */
import type { ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { cleanText, redact } from "./guard";

export type SubagentStatus = "running" | "done" | "failed" | "aborted";

export interface Subagent {
  /** Its name, as omp's Agent Hub shows it. */
  id: string;
  /** Its full omp id, such as `Reviewer.Scout`: names repeat under different parents. */
  key: string;
  /** Its definition, such as "task" or "scout". */
  agent: string;
  /** What it was asked, in a line. */
  task: string;
  status: SubagentStatus;
  /** 0 under the main session, 1 under one of its subagents, and so on. */
  depth: number;
  /** The tool it runs now, or ran last. */
  tool?: { name: string; intent: string };
  model?: string;
  /** Tool calls so far. */
  tools: number;
  /** How full its context is, 0 to 1. */
  context?: number;
  cost?: number;
  /** Milliseconds since the epoch. */
  started: number;
  ended?: number;
}

interface Entry extends Subagent {
  ctx: ExtensionContext | null;
}

/** A done one stays this long, so that a look later still finds it. */
const KEEP_MS = 30 * 60_000;
const MAX = 16;
const TASK_MAX = 160;

const oneLine = (text: string, max: number) => {
  const line = redact(cleanText(text)).replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

/** The first line that says something: a task often opens with a heading such as "# Target". */
function summary(task: string): string {
  const lines = task.split("\n").map((line) => line.replace(/^[\s#>*-]+/, "").trim());
  return oneLine(lines.find((line) => line && !/^(target|goal|task|change|context)$/i.test(line)) ?? "", TASK_MAX);
}

const briefKey = (name: string) => name.replace(/[^A-Za-z0-9_-]+/g, "").slice(0, 48).toLowerCase();
/** A full id as a brief key: each part cleaned, the parent first. */
const fullBriefKey = (id: string) => id.split(".").map(briefKey).filter(Boolean).join(".");
const cleanKey = (id: string) => id.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 64);

export class Subagents {
  private readonly all = new Map<string, Entry>();
  /** What the task tool asked of each, by `parent.name` (or by name when the parent is unknown), until that one starts. */
  private readonly briefs = new Map<string, { agent: string; task: string }>();
  /** Tells the main session's panels at once. Only a start or an end: the rest goes with their next look. */
  onChange: (() => void) | null = null;

  /** From the arguments of a call of the task tool, by any agent. */
  assign(args: unknown, parent?: string): void {
    const prefix = parent ? fullBriefKey(parent) : "";
    const given = (args ?? {}) as { tasks?: unknown };
    const items = Array.isArray(given.tasks) ? given.tasks : [args];
    for (const item of items) {
      const { name, agent, task } = (item ?? {}) as { name?: unknown; agent?: unknown; task?: unknown };
      if (typeof name !== "string" || !briefKey(name)) continue;
      this.briefs.set(prefix ? `${prefix}.${briefKey(name)}` : briefKey(name), { agent: typeof agent === "string" ? agent : "task", task: typeof task === "string" ? summary(task) : "" });
    }
  }

  private entry(ctx: ExtensionContext): Entry | null {
    const { id, name, kind, depth } = ctx.agent;
    // An advisor watches the session; it is not an agent of its own.
    if (kind !== "sub" || id === "advisor" || name === "advisor") return null;
    let entry = this.all.get(id);
    if (!entry) {
      // omp names a spawn `Parent.Name`, or `Name-2` when that one is taken.
      const shown = id.slice(id.lastIndexOf(".") + 1);
      const full = fullBriefKey(id);
      const exact = briefKey(shown);
      const bare = exact.replace(/-\d+$/, "");
      const under = full.slice(0, full.length - exact.length);
      // Under its parent first; the main agent's own id is not a prefix of its spawns, so then by the name alone.
      const key = [full, under + bare, exact, bare].find((each) => this.briefs.has(each))
        ?? [...this.briefs.keys()].find((each) => each.endsWith(`.${exact}`) || each.endsWith(`.${bare}`));
      const brief = key === undefined ? undefined : this.briefs.get(key);
      if (key !== undefined) this.briefs.delete(key);
      entry = { id: shown, key: cleanKey(id), agent: brief?.agent ?? name, task: brief?.task ?? "", status: "running", depth: Math.max(0, depth - 1), tools: 0, started: Date.now(), ctx };
      this.all.set(id, entry);
    }
    entry.ctx = ctx;
    return entry;
  }

  /** It starts, or takes a turn again. */
  turn(ctx: ExtensionContext): void {
    const entry = this.entry(ctx);
    if (!entry) return;
    const was = entry.status;
    entry.status = "running";
    entry.ended = undefined;
    if (was !== "running" || entry.tools === 0) this.onChange?.();
  }

  tool(ctx: ExtensionContext, name: string, intent: string): void {
    const entry = this.entry(ctx);
    if (!entry) return;
    entry.status = "running";
    entry.tool = { name, intent: oneLine(intent, 120) };
    entry.tools++;
  }

  /** A reply of its own came in: what it used changed. Counting tokens costs, so not more often. */
  replied(ctx: ExtensionContext): void {
    const entry = this.all.get(ctx.agent.id);
    if (entry) this.measure(entry);
  }

  /** Its turn is over: how it ended says the last answer. */
  end(ctx: ExtensionContext, messages: readonly unknown[]): void {
    const entry = this.entry(ctx);
    if (!entry) return;
    const last = messages.findLast((message) => typeof message === "object" && message !== null && "role" in message && message.role === "assistant");
    const reason = typeof last === "object" && last !== null && "stopReason" in last ? last.stopReason : undefined;
    entry.status = reason === "error" ? "failed" : reason === "aborted" ? "aborted" : "done";
    entry.ended = Date.now();
    this.measure(entry);
    this.onChange?.();
  }

  /** Its session closes: what it used stays as it was. */
  close(ctx: ExtensionContext): void {
    const entry = this.all.get(ctx.agent.id);
    if (!entry) return;
    this.measure(entry);
    entry.ctx = null;
    if (entry.status === "running") Object.assign(entry, { status: "aborted", ended: Date.now() });
    this.onChange?.();
  }

  /** A new session of the main agent: those of the last one are not its. */
  clear(): void {
    this.all.clear();
    this.briefs.clear();
  }

  private measure(entry: Entry): void {
    const { ctx } = entry;
    if (!ctx) return;
    try {
      const usage = ctx.getContextUsage();
      entry.model = ctx.model ? ctx.model.name || ctx.model.id : entry.model;
      // Rounded: a panel is told only when something it shows changes.
      entry.context = usage?.contextWindow ? Math.round((usage.tokens / usage.contextWindow) * 100) / 100 : entry.context;
      entry.cost = Math.round(ctx.sessionManager.getUsageStatistics().cost * 100) / 100;
    } catch {
      // A session that is closing.
    }
  }

  /** The ones to show, in the order they started; old done ones go first when there are too many. */
  list(): Subagent[] {
    if (this.all.size === 0) return [];
    const now = Date.now();
    let over = this.all.size - MAX;
    for (const [key, entry] of this.all) {
      if (entry.ended && (now - entry.ended > KEEP_MS || over > 0)) {
        this.all.delete(key);
        over--;
      }
    }
    const shown: Subagent[] = [];
    for (const { ctx: _, ...entry } of this.all.values()) shown.push(entry);
    return shown;
  }
}

/** One per process: its main session reports them all. */
export const subagents = new Subagents();
