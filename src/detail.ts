/** What a panel shows about the one agent it has open, and what it can change there. */
import { cleanText } from "./guard";

export interface Task {
  text: string;
  status: "pending" | "active" | "done" | "dropped";
}

export interface Detail {
  tasks: { title: string; items: Task[] }[];
  /** Models it can switch to, as "provider/id". Empty when a panel cannot switch it. */
  models: { id: string; name: string }[];
  model?: string;
  efforts: string[];
  effort?: string;
  /** Devices that get this session, or null when it is not shared. */
  sharedWith: string[] | null;
}

/** One of these at a time. */
export interface Change {
  model?: string;
  effort?: string;
  share?: boolean;
}

const MODELS_MAX = 80;
const TASKS_MAX = 60;

const text = (value: unknown, max: number) => cleanText(String(value ?? "")).replace(/\s+/g, " ").trim().slice(0, max);
const list = (value: unknown, max: number): Record<string, unknown>[] =>
  (Array.isArray(value) ? value.slice(0, max) : []).filter((entry) => typeof entry === "object" && entry !== null);
const strings = (value: unknown, max: number) => (Array.isArray(value) ? value.slice(0, max).map((entry) => text(entry, 60)) : []);

/** As another device sent it, or as put together here: short, and nothing taken as it is. */
export function cleanDetail(value: unknown): Detail {
  const { tasks, models, model, efforts, effort, sharedWith } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  return {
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
  };
}

/** Null when it asks for nothing this version knows. */
export function readChange(value: unknown): Change | null {
  const { model, effort, share } = (typeof value === "object" && value !== null ? value : {}) as Record<string, unknown>;
  if (typeof model === "string") return { model };
  if (typeof effort === "string") return { effort };
  return typeof share === "boolean" ? { share } : null;
}
