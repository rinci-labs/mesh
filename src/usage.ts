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
/** A panel can switch the provider back and forth: that must not start one program after the other. */
const PAUSE_MS = 20_000;

/** The limits of omp's accounts, asked now and then and only while someone looks. */
export class OmpLimits {
  private busy = false;
  private asked = 0;
  private readonly known = new Map<string, { at: number; output: string }>();

  get(provider: string, model: string): Limit[] {
    const known = this.known.get(provider);
    const now = Date.now();
    if (!this.busy && now - this.asked > PAUSE_MS && now - (known?.at ?? 0) > FRESH_MS) {
      this.busy = true;
      this.asked = now;
      this.known.set(provider, { at: now, output: known?.output ?? "" });
      void this.ask(provider).then((output) => {
        limitsFrom(output, provider, model); // Throws when it is no answer.
        this.known.set(provider, { at: now, output });
      }).catch(() => {}).finally(() => (this.busy = false)); // The last ones stay.
    }
    return known?.output ? limitsFrom(known.output, provider, model) : [];
  }

  private async ask(provider: string): Promise<string> {
    const omp = findProgram("omp");
    if (!omp) throw new Error("omp is not on the PATH");
    // Not in the project, and without what its .env could make the program load.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:BUN_|NODE_OPTIONS$|LD_|DYLD_)/i.test(name)));
    const child = Bun.spawn([omp, "usage", "--json", "--redact", "--no-extensions", "--provider", provider], {
      cwd: homedir(), env, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 20_000, windowsHide: true,
    });
    return child.stdout.text();
  }
}
