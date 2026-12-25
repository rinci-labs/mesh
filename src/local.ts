/**
 * Sessions saved on this machine, shared or not, for the user's own agents.
 *
 * An agent names one by what the user gave it: a link, a path, an id or words of
 * the title. It is only ever looked up by its name in the folders where omp and
 * Claude Code keep sessions, so no other file can be read this way.
 *
 * One on another device: the agent asks the Agents panels there, and nothing
 * leaves that device until its user allows it in that panel.
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { CLOCKS_APART_MS, MONITOR, type MeshClient, type Peer } from "./client";
import { cleanName, cleanText, redact } from "./guard";
import { ago, cleanPage, defuse, pageOf, readTranscript, type Page, type Program } from "./share";
import type { Store } from "./store";

export interface Saved {
  file: string;
  program: Program;
  at: number;
}

const RECENT_MS = 14 * 24 * 3600_000;
const LISTED = 8;
/** Of these the titles are read, for words of a title. */
const SEARCHED = 300;
const END = 64 * 1024;

const folders = (path: string) => (existsSync(path) ? readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => join(path, name)) : []);

/** All of them, newest first. Those of subagents lie deeper and stay out. */
export function savedSessions(home = homedir()): Saved[] {
  const omp = join(home, ".omp");
  const roots: [Program, string][] = [
    ["claude-code", join(process.env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects")],
    ...[omp, ...folders(join(omp, "profiles"))].map((root): [Program, string] => ["omp", join(root, "agent", "sessions")]),
  ];
  const found: Saved[] = [];
  for (const [program, root] of roots) {
    for (const folder of folders(root)) {
      for (const name of readdirSync(folder)) {
        const stat = name.endsWith(".jsonl") ? statSync(join(folder, name), { throwIfNoEntry: false }) : undefined;
        if (stat?.isFile()) found.push({ file: join(folder, name), program, at: stat.mtimeMs });
      }
    }
  }
  return found.sort((a, b) => b.at - a.at);
}

const nameOf = (file: string) => basename(file, ".jsonl");
/** The end of its id: ids that begin alike were made at about the same time. */
const shortName = (file: string) => nameOf(file).slice(-8);

/** The name of a session in a link of Tern, a path from any system, or an id. Null for words. */
export function sessionName(given: string): string | null {
  const text = given.trim();
  const linked = /^tern:\/\/\S*?[?&]session=([^&\s]+)/.exec(text)?.[1];
  let path = linked ?? text;
  if (linked) {
    try {
      path = decodeURIComponent(linked);
    } catch {
      return null;
    }
  }
  const name = path.split(/[\\/]/).at(-1)!.replace(/\.jsonl$/, "");
  // Words of a title have no digits in such a row.
  return /^[\w.-]{8,200}$/.test(name) && (path !== name || /^[\da-f]{8,}$/i.test(name) || /[\da-f]{4}-[\da-f]{4,}/i.test(name)) ? name : null;
}

const named = (all: Saved[], name: string) => all.filter(({ file }) => nameOf(file) === name || nameOf(file).endsWith(name) || nameOf(file).startsWith(name) || nameOf(file).includes(`_${name}`));

interface Head {
  title: string;
  folder: string;
}

/** Its title and folder, from both ends of the file. */
async function headOf(file: string): Promise<Head> {
  const whole = Bun.file(file);
  const start = await whole.slice(0, END).text();
  const lines = `${start}\n${whole.size > END ? await whole.slice(Math.max(END, whole.size - END)).text() : ""}`.split("\n");
  const head: Head = { title: "", folder: "" };
  for (const line of lines) {
    let entry: Record<string, unknown>;
    try {
      entry = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue; // Cut, or empty.
    }
    if (typeof entry !== "object" || entry === null) continue;
    const { type, title, customTitle, aiTitle, cwd } = entry;
    const named = type === "title" || type === "session" || type === "title_change" ? title : customTitle ?? aiTitle;
    if (typeof named === "string" && named) head.title = redact(cleanText(named)).replace(/\p{Co}|\s+/gu, " ").trim().slice(0, 80);
    if (!head.folder && typeof cwd === "string") head.folder = cwd;
  }
  return head;
}

const describe = (saved: Saved, { title, folder }: Head) =>
  `- ${shortName(saved.file)}  ${defuse(title || "untitled")}  (${saved.program}, folder ${defuse(basename(folder.replaceAll("\\", "/")) || "root")}, ${ago(saved.at)})`;

/** The last ones here that are not shared, for the list an agent gets. */
export async function recentHere(store: Store, except: (string | undefined)[], home?: string): Promise<string> {
  const hidden = new Set([...except, ...Object.values(store.config().shared).map(({ file }) => file)]);
  const lines: string[] = [];
  for (const saved of savedSessions(home)) {
    if (lines.length === LISTED || Date.now() - saved.at > RECENT_MS) break;
    if (hidden.has(saved.file)) continue;
    const head = await headOf(saved.file);
    if (head.folder && !store.isExcluded(head.folder)) lines.push(describe(saved, head));
  }
  return lines.length ? `Saved on this device, not shared:\n${lines.join("\n")}` : "";
}

/** The one that `given` stands for. Null when it is not on this device. */
export async function findSaved(given: string, store: Store, home?: string): Promise<Saved | null> {
  const all = savedSessions(home);
  const name = sessionName(given);
  const found: [Saved, Head | null][] = name ? named(all, name).map((saved) => [saved, null]) : [];
  if (!name) {
    const words = given.toLowerCase().split(/\s+/).filter(Boolean);
    for (const saved of words.length ? all.slice(0, SEARCHED) : []) {
      const head = await headOf(saved.file);
      const title = head.title.toLowerCase();
      if (words.every((word) => title.includes(word)) && !store.isExcluded(head.folder)) found.push([saved, head]);
    }
  }
  if (found.length < 2) return found[0]?.[0] ?? null;
  const lines = await Promise.all(found.slice(0, LISTED).map(async ([saved, head]) => describe(saved, head ?? (await headOf(saved.file)))));
  throw new Error(`Several sessions match. Name one by its id:\n${lines.join("\n")}`);
}

export async function readSaved({ file, at }: Saved, wanted?: number): Promise<{ page: Page; folders: string[] }> {
  const read = await readTranscript(file);
  if (!read) throw new Error("Nothing was said in that session yet");
  return { page: pageOf(read.transcript, at, wanted), folders: read.folders };
}

export const savedId = ({ file }: Saved) => shortName(file);

// ---------------------------------------------------------- another device

const ANSWER_MS = 45_000;
/** How long a question stands in a panel, and an answer still counts for the agent. */
export const ASK_MS = 15 * 60_000;
const ALLOWED_MS = 3600_000;
const ASKS_MAX = 5;

type State = "none" | "asking" | "denied" | "page";

/** The side of the agent that wants to read. */
export class Asking {
  private readonly open = new Map<string, { at: number; heard(from: Peer, state: State, page: Page | null): void }>();

  constructor(private readonly client: MeshClient, private readonly own: string, private readonly late: (text: string) => void) {}

  /** True when it was about this. */
  receive(from: Peer, data: unknown): boolean {
    const { t, ask, state, page } = (data ?? {}) as Record<string, unknown>;
    if (t !== "reading") return false;
    const asked = this.open.get(String(ask));
    if (asked && Date.now() - asked.at < ASK_MS && ["none", "asking", "denied", "page"].includes(String(state))) {
      asked.heard(from, state as State, state === "page" ? cleanPage(page) : null);
    }
    return true;
  }

  async read(given: string, page?: number): Promise<{ page: Page; from: Peer }> {
    const name = sessionName(given);
    if (!name) throw new Error("No session on this device has that title. One on another device needs its link or id.");
    const panels = this.client.peers().filter((peer) => peer.kind === MONITOR && peer.device !== this.own && this.client.isTrusted(peer));
    const here = "That session is not on this device.";
    if (panels.length === 0) throw new Error(`${here} On the device that has it, the user has to open the Agents panel to allow this, or share the session with /mesh share.`);
    const ask = crypto.randomUUID();
    for (const [id, { at }] of this.open) if (Date.now() - at > ASK_MS) this.open.delete(id);
    const { promise, resolve, reject } = Promise.withResolvers<{ page: Page; from: Peer }>();
    const waiting = new Set(panels.map(({ id }) => id));
    let asking = "";
    let over = false;
    this.open.set(ask, {
      at: Date.now(),
      heard: (from, state, page) => {
        if (!waiting.has(from.id)) return; // Only those that were asked.
        if (state === "asking") return void (asking ||= from.id);
        if (state === "none") {
          waiting.delete(from.id);
          if (waiting.size === 0) reject(new Error(`${here} No other device with an open Agents panel has it.`));
          return;
        }
        this.open.delete(ask);
        if (over) return this.late(state === "page" ? "(The user allowed it: read that session with mesh_sessions now.)" : "(The user said no to reading that session. Do not ask again.)");
        if (page) resolve({ page, from });
        else reject(new Error("The user said no to reading that session. Do not ask again."));
      },
    });
    for (const { id } of panels) {
      this.client.share(id, { t: "read", ask, session: name, ...(page === undefined ? {} : { page }) }).catch(() => {
        waiting.delete(id);
        if (waiting.size === 0) reject(new Error("The other device could not be asked. Try again."));
      });
    }
    const timer = setTimeout(() => {
      over = true;
      reject(new Error(asking
        ? "The user has to allow this in the Agents panel on the device that has the session. Tell them and end your turn. Read it again once they did."
        : `${here} The other devices did not answer.`));
    }, ANSWER_MS);
    return promise.finally(() => clearTimeout(timer));
  }
}

/** What a panel shows its user. */
export interface Ask {
  id: string;
  who: string;
  device: string;
  title: string;
  folder: string;
  /** Its folder is one the user keeps out of the mesh. */
  kept: boolean;
}

/** The side of the panel, on the device that has the session. */
export class Answering {
  private readonly asks = new Map<string, Ask & { from: Peer; saved: Saved; page: number | undefined; at: number }>();
  /** Agent and file, until when. Forgotten with the panel. */
  private readonly allowed = new Map<string, number>();

  constructor(
    private readonly store: Store, private readonly answer: (to: string, data: object) => Promise<void>,
    private readonly noteOf: (device: string) => Promise<string>, private readonly changed: () => void, private readonly home?: string,
  ) {}

  list(): Ask[] {
    for (const [id, { at }] of this.asks) if (Date.now() - at > ASK_MS) this.asks.delete(id);
    return [...this.asks.values()].map(({ id, who, device, title, folder, kept }) => ({ id, who, device, title, folder, kept }));
  }

  /** True when it was about this. Only approved devices get here. */
  receive(from: Peer, data: unknown, sentAt: number): boolean {
    const { t, ask, session, page } = (data ?? {}) as Record<string, unknown>;
    if (t !== "read") return false;
    // The relay can hold a message back, or send it again.
    if (typeof ask !== "string" || !/^[\w-]{8,64}$/.test(ask) || typeof session !== "string" || Date.now() - sentAt > ANSWER_MS + CLOCKS_APART_MS) return true;
    void this.consider(from, ask, session, Number.isInteger(page) ? (page as number) : undefined).catch(() => this.say(from, ask, "none"));
    return true;
  }

  async decide(id: string, allow: boolean): Promise<void> {
    const asked = this.asks.get(id);
    if (!asked) return;
    this.asks.delete(id);
    this.changed();
    if (!allow) return this.say(asked.from, id, "denied");
    this.allowed.set(`${asked.from.id} ${asked.saved.file}`, Date.now() + ALLOWED_MS);
    await this.send(asked.from, id, asked.saved, asked.page);
  }

  private async consider(from: Peer, id: string, session: string, page: number | undefined): Promise<void> {
    // By its name only: words of a title would tell what else is here.
    const found = sessionName(session) === session ? named(savedSessions(this.home), session) : [];
    const [saved] = found;
    if (!saved || found.length > 1) return this.say(from, id, "none");
    if ((this.allowed.get(`${from.id} ${saved.file}`) ?? 0) > Date.now()) return this.send(from, id, saved, page);
    const read = await readTranscript(saved.file);
    if (!read) return this.say(from, id, "none");
    // Asked again: the newer question takes the place of the older one.
    for (const [other, asked] of this.asks) if (asked.from.id === from.id && asked.saved.file === saved.file) this.asks.delete(other);
    if (this.list().length >= ASKS_MAX) return this.say(from, id, "none");
    this.asks.set(id, {
      id, from, saved, page, at: Date.now(), who: cleanName(from.name), device: await this.noteOf(from.device), title: read.transcript.title,
      folder: read.folders[0] ?? "", kept: read.folders.some((folder) => this.store.isExcluded(folder)),
    });
    this.changed();
    await this.say(from, id, "asking");
  }

  private async send(from: Peer, ask: string, saved: Saved, wanted: number | undefined): Promise<void> {
    const { page } = await readSaved(saved, wanted);
    await this.answer(from.id, { t: "reading", ask, state: "page", page });
  }

  private say(to: Peer, ask: string, state: State): Promise<void> {
    return this.answer(to.id, { t: "reading", ask, state }).catch(() => {});
  }
}
