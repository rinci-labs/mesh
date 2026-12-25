/** How much an agent has used: its context, its cost, and the limits of the account behind it. */
import { homedir } from "node:os";
import { cleanText } from "./guard";
import { findProgram } from "./setup";

export interface Limit {
  /** Such as "5 hours". */
  label: string;
  /** 0 to 1; above that is overage. */
  used: number;
  /** When it starts over, in milliseconds since 1970. */
  resetsAt?: number;
}

export interface Usage {
  model: string;
  /** Tokens in the context now. */
  tokens?: number;
  /** How many fit, when the program says. */
  window?: number;
  /** Of this session, in US dollars at list price. */
  cost?: number;
  /** Whose limits they are, such as "anthropic". */
  account?: string;
  limits: Limit[];
}

const LIMITS_MAX = 4;
const number = (value: unknown, max = 1e15) => (typeof value === "number" && value >= 0 && value <= max ? value : undefined);

/** Usage as another device sent it. */
export function cleanUsage(value: unknown): Usage | null {
  if (typeof value !== "object" || value === null) return null;
  const { model, tokens, window, cost, account, limits } = value as Record<string, unknown>;
  return {
    model: cleanText(String(model ?? "")).slice(0, 60),
    ...(account ? { account: cleanText(String(account)).slice(0, 30) } : {}),
    tokens: number(tokens), window: number(window), cost: number(cost),
    limits: (Array.isArray(limits) ? limits.slice(0, LIMITS_MAX) : []).flatMap((limit: Record<string, unknown> | null) => {
      const used = number(limit?.used, 100);
      return used === undefined ? [] : [{ label: cleanText(String(limit!.label ?? "")).slice(0, 30), used, resetsAt: number(limit!.resetsAt) }];
    }),
  };
}

const WINDOWS: Record<string, string> = { "5h": "5 hours", "7d": "7 days", "1d": "Day", "24h": "Day", monthly: "Month" };

/**
 * The limits in the output of `omp usage --json` that count for a model. With
 * several accounts, omp moves on to one with room, so the least used one counts.
 */
export function limitsFrom(output: string, provider: string, model: string): Limit[] {
  const parsed = JSON.parse(output) as { reports?: unknown };
  const reports = (Array.isArray(parsed) ? parsed : Array.isArray(parsed.reports) ? parsed.reports : []) as Record<string, any>[];
  const found = new Map<string, Limit>();
  for (const report of reports) {
    if (report?.provider !== provider) continue;
    for (const { id, label, scope, window, amount } of report.limits ?? []) {
      const only = scope?.tier ?? scope?.modelId;
      if (only && !model.toLowerCase().includes(String(only).toLowerCase())) continue;
      const used = amount?.usedFraction ?? (amount?.limit > 0 ? amount.used / amount.limit : undefined);
      // Extra usage that is not in use says nothing.
      if (typeof used !== "number" || (used === 0 && !(window?.id in WINDOWS))) continue;
      const name = (WINDOWS[window?.id] ?? window?.label ?? label) + (only ? `, ${only}` : "");
      const known = found.get(id);
      if (!known || used < known.used) found.set(id, { label: name, used, ...(window?.resetsAt ? { resetsAt: window.resetsAt } : {}) });
    }
  }
  return [...found.values()].slice(0, LIMITS_MAX);
}

const FRESH_MS = 3 * 60_000;

/** The limits of omp's account, asked now and then and only while someone looks. */
export class OmpLimits {
  private asked = 0;
  private about = "";
  private limits: Limit[] = [];

  get(provider: string, model: string): Limit[] {
    const about = `${provider} ${model}`;
    if (about !== this.about) this.limits = [];
    if (about !== this.about || Date.now() - this.asked > FRESH_MS) {
      this.asked = Date.now();
      this.about = about;
      void this.ask(provider, model).then((limits) => {
        if (this.about === about) this.limits = limits;
      }).catch(() => {}); // The last ones stay.
    }
    return this.limits;
  }

  private async ask(provider: string, model: string): Promise<Limit[]> {
    const omp = findProgram("omp");
    if (!omp) return [];
    // Not in the project, whose files could set up something else.
    const child = Bun.spawn([omp, "usage", "--json", "--redact", "--no-extensions", "--provider", provider], {
      cwd: homedir(), stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 20_000, windowsHide: true,
    });
    return limitsFrom(await child.stdout.text(), provider, model);
  }
}
