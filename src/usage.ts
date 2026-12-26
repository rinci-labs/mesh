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

/** One of several accounts at a provider, such as two Claude teams. */
export interface Account {
  /** Its organization, or "Account 2". */
  name: string;
  /** Such as "Team 5x", or "". */
  plan: string;
  limits: Limit[];
  /** The agent's last request went through it. */
  using?: boolean;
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
  /** Of the account with most room: omp moves on to it. */
  limits: Limit[];
  /** Each account, when there are several at that provider. */
  accounts?: Account[];
}

const LIMITS_MAX = 4;
const ACCOUNTS_MAX = 4;
const number = (value: unknown, max = 1e15) => (typeof value === "number" && value >= 0 && value <= max ? value : undefined);

/** Usage as another device sent it. */
export function cleanUsage(value: unknown): Usage | null {
  if (typeof value !== "object" || value === null) return null;
  const { model, tokens, window, cost, account, limits, accounts } = value as Record<string, unknown>;
  const cleanLimits = (given: unknown): Limit[] => (Array.isArray(given) ? given.slice(0, LIMITS_MAX) : []).flatMap((limit: Record<string, unknown> | null) => {
    const used = number(limit?.used, 100);
    return used === undefined ? [] : [{ label: cleanText(String(limit!.label ?? "")).slice(0, 30), used, resetsAt: number(limit!.resetsAt) }];
  });
  const several = (Array.isArray(accounts) ? accounts.slice(0, ACCOUNTS_MAX) : []).flatMap((one: Record<string, unknown> | null) => {
    const name = cleanText(String(one?.name ?? "")).replace(/\s+/g, " ").trim().slice(0, 30);
    return name ? [{ name, plan: cleanText(String(one!.plan ?? "")).slice(0, 20), limits: cleanLimits(one!.limits), ...(one!.using === true ? { using: true } : {}) }] : [];
  });
  return {
    model: cleanText(String(model ?? "")).slice(0, 60),
    ...(account ? { account: cleanText(String(account)).slice(0, 30) } : {}),
    tokens: number(tokens), window: number(window), cost: number(cost),
    limits: cleanLimits(limits),
    ...(several.length > 1 ? { accounts: several } : {}),
  };
}

const WINDOWS: Record<string, string> = { "5h": "5 hours", "7d": "7 days", "1d": "Day", "24h": "Day", monthly: "Month" };

/** The limits of one account that count for a model, by their id. */
function limitsOf(report: Record<string, any>, model: string): Map<string, Limit> {
  const found = new Map<string, Limit>();
  for (const { id, label, scope, window, amount } of report.limits ?? []) {
    const only = scope?.tier ?? scope?.modelId;
    if (only && !model.toLowerCase().includes(String(only).toLowerCase())) continue;
    const used = amount?.usedFraction ?? (amount?.limit > 0 ? amount.used / amount.limit : undefined);
    // Extra usage that is not in use says nothing.
    if (typeof used !== "number" || (used === 0 && !(window?.id in WINDOWS))) continue;
    const name = (WINDOWS[window?.id] ?? window?.label ?? label) + (only ? `, ${only}` : "");
    found.set(id, { label: name, used, ...(window?.resetsAt ? { resetsAt: window.resetsAt } : {}) });
  }
  return found;
}

/**
 * What an account is called on a panel: its organization, without an address in it. A personal
 * one is named after its address at Anthropic, such as "me@example.com's Organization".
 */
function accountName(metadata: Record<string, unknown> | undefined, index: number): string {
  const org = typeof metadata?.orgName === "string" ? metadata.orgName.replace(/['’]s Organization$/i, "").trim() : "";
  // Words with an address in them go; a name that is only an address keeps the part before the @.
  const words = org.split(/\s+/).filter((word) => word && !word.includes("@"));
  const name = words.length ? words.join(" ") : org.slice(0, Math.max(0, org.indexOf("@")));
  return cleanText(name).slice(0, 30) || `Account ${index + 1}`;
}

/**
 * The limits in the output of `omp usage --json` that count for a model. With several
 * accounts, omp moves on to one with room, so the least used one counts; each is there too,
 * and `credential` marks the one in use: the id of omp's stored login that its last request went through.
 */
export function readLimits(output: string, provider: string, model: string, credential?: number): { limits: Limit[]; accounts: Account[] } {
  const parsed = JSON.parse(output) as { reports?: unknown };
  const reports = (Array.isArray(parsed) ? parsed : Array.isArray(parsed.reports) ? parsed.reports : []) as Record<string, any>[];
  const least = new Map<string, Limit>();
  const accounts: Account[] = [];
  for (const report of reports) {
    if (report?.provider !== provider) continue;
    const found = limitsOf(report, model);
    if (found.size === 0) continue;
    for (const [id, limit] of found) {
      const known = least.get(id);
      if (!known || limit.used < known.used) least.set(id, limit);
    }
    const plan = typeof report.metadata?.subscriptionPlan === "string" ? cleanText(report.metadata.subscriptionPlan).slice(0, 20) : "";
    const using = credential !== undefined && report.metadata?.credentialId === credential;
    accounts.push({ name: accountName(report.metadata, accounts.length), plan, limits: [...found.values()].slice(0, LIMITS_MAX), ...(using ? { using } : {}) });
  }
  return { limits: [...least.values()].slice(0, LIMITS_MAX), accounts: accounts.length > 1 ? accounts.slice(0, ACCOUNTS_MAX) : [] };
}

const FRESH_MS = 3 * 60_000;
/** A panel can switch the provider back and forth: that must not start one program after the other. */
const PAUSE_MS = 20_000;

/** The limits of omp's accounts, asked now and then and only while someone looks. */
export class OmpLimits {
  private busy = false;
  private asked = 0;
  private readonly known = new Map<string, { at: number; output: string }>();
  /** The last reading, by provider: parsing the whole output on every look costs. */
  private readonly read = new Map<string, { output: string; model: string; credential?: number; result: { limits: Limit[]; accounts: Account[] } }>();

  get(provider: string, model: string, credential?: number): { limits: Limit[]; accounts: Account[] } {
    const known = this.known.get(provider);
    const now = Date.now();
    if (!this.busy && now - this.asked > PAUSE_MS && now - (known?.at ?? 0) > FRESH_MS) {
      this.busy = true;
      this.asked = now;
      this.known.set(provider, { at: now, output: known?.output ?? "" });
      void this.ask(provider).then((output) => {
        readLimits(output, provider, model); // Throws when it is no answer.
        this.known.set(provider, { at: now, output });
      }).catch(() => {}).finally(() => (this.busy = false)); // The last ones stay.
    }
    if (!known?.output) return { limits: [], accounts: [] };
    const last = this.read.get(provider);
    if (last && last.output === known.output && last.model === model && last.credential === credential) return last.result;
    const result = readLimits(known.output, provider, model, credential);
    this.read.set(provider, { output: known.output, model, credential, result });
    return result;
  }

  private async ask(provider: string): Promise<string> {
    const omp = findProgram("omp");
    if (!omp) throw new Error("omp is not on the PATH");
    // Not in the project, and without what its .env could make the program load.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:BUN_|NODE_OPTIONS$|LD_|DYLD_)/i.test(name)));
    // Not redacted, for the names of the organizations. Nothing else of it leaves: see readLimits.
    const child = Bun.spawn([omp, "usage", "--json", "--no-extensions", "--provider", provider], {
      cwd: homedir(), env, stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 20_000, windowsHide: true,
    });
    return child.stdout.text();
  }
}
