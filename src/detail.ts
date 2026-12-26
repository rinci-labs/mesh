/** What a panel shows about the one agent it has open, and what it can change there. */
import { version as own } from "../package.json";
import { cleanText, redact } from "./guard";

export interface Task {
  text: string;
  status: "pending" | "active" | "done" | "dropped";
}

export interface Detail {
  /** Which session it is about: a change has to name it, since the agent can move on to another. */
  session: string;
  tasks: { title: string; items: Task[] }[];
  /** Models it can switch to, as "provider/id". Empty when a panel cannot switch it. */
  models: { id: string; name: string }[];
  model?: string;
  efforts: string[];
  effort?: string;
  /** Devices that get this session, named on its own device only. Null when it is not shared. */
  sharedWith: string[] | null;
  /** Text stands in its own field, not sent yet. */
  typed?: boolean;
}

/** One of these at a time. */
export interface Change {
  session: string;
  model?: string;
  effort?: string;
  share?: boolean;
  /** Its name, animal and color in panels. */
  look?: Record<string, unknown>;
  /** What the user said to a request for one more agent. */
  spawn?: { id: string; allow: boolean };
  /** The answer to a tool call that waits for approval. */
  approval?: { id: string; answer: "once" | "session" | "deny" };
}

const MODELS_MAX = 80;
const TASKS_MAX = 60;

const text = (value: unknown, max: number) => redact(cleanText(String(value ?? ""))).replace(/\s+/g, " ").trim().slice(0, max);
const list = (value: unknown, max: number): Record<string, unknown>[] =>
  (Array.isArray(value) ? value.slice(0, max) : []).filter((entry) => typeof entry === "object" && entry !== null);
const strings = (value: unknown, max: number) => (Array.isArray(value) ? value.slice(0, max).map((entry) => text(entry, 60)) : []);

/**
 * An open agent keeps the version it started with, and one from before 0.14.1 does
 * not tell its own. Then its chat can lack what the panel knows to show.
 */
export function isOutdated(value: unknown): boolean {
  const { version } = (typeof value === "object" && value !== null ? value : {}) as { version?: unknown };
  return typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version) || Bun.semver.order(version, own) < 0;
}

/** As another device sent it, or as put together here: short, and nothing taken as it is. */
export function cleanDetail(value: unknown): Detail {
  const { session, tasks, models, model, efforts, effort, sharedWith, typed } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  return {
    session: text(session, 100),
    tasks: list(tasks, 20).map(({ title, items }) => ({
      title: text(title, 80),
      items: list(items, TASKS_MAX).map(({ text: task, status }) => ({
        text: text(task, 160), status: status === "active" || status === "done" || status === "dropped" ? status : "pending",
      })),
    })),
    models: list(models, MODELS_MAX).map(({ id, name }) => ({ id: text(id, 120), name: text(name, 60) })),
    ...(model ? { model: text(model, 120) } : {}),
    efforts: strings(efforts, 12),
    ...(effort ? { effort: text(effort, 20) } : {}),
    sharedWith: Array.isArray(sharedWith) ? strings(sharedWith, 50) : null,
    ...(typed === true ? { typed } : {}),
  };
}

/** Null when it asks for nothing this version knows. */
export function readChange(value: unknown): Change | null {
  const { session, model, effort, share, look, spawn, approval } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (typeof session !== "string") return null;
  if (typeof model === "string") return { session, model };
  if (typeof effort === "string") return { session, effort };
  if (typeof share === "boolean") return { session, share };
  if (typeof spawn === "object" && spawn !== null) {
    const { id, allow } = spawn as Record<string, unknown>;
    return typeof id === "string" && typeof allow === "boolean" ? { session, spawn: { id, allow } } : null;
  }
  if (typeof approval === "object" && approval !== null) {
    const { id, answer } = approval as Record<string, unknown>;
    return typeof id === "string" && id.length <= 100 && (answer === "once" || answer === "session" || answer === "deny") ? { session, approval: { id, answer } } : null;
  }
  return typeof look === "object" && look !== null ? { session, look: look as Record<string, unknown> } : null;
}
