/**
 * Starting agents from another device. The device they run on decides: it has to
 * be turned on there, and picks the program from its own list. The folder is one
 * that is there, a repository to clone, or one the user found by looking through
 * the folders there. A command never comes over the mesh.
 */
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { CLOCKS_APART_MS, type Peer } from "./client";
import { cleanText, redact } from "./guard";
import { remoteName, repoOf } from "./repo";
import { reopen } from "./reopen";
import { findProgram, selfCommand, startable } from "./setup";
import type { Store } from "./store";

export interface Place {
  folder: string;
  repo: string;
  branch: string;
}

export interface Places {
  /** Its user let approved devices start agents there. */
  allowed: boolean;
  programs: { id: string; label: string; detail: string }[];
  folders: Place[];
  /** How git can reach private repositories there, or "". */
  git: string;
  /** Repositories on GitHub that are not there yet, the last changed first. */
  github: string[];
}

/** The folders in one folder, for a panel to look through. */
export interface Browsed {
  path: string;
  /** The folder above, or "" at the top of a drive. */
  parent: string;
  folders: { name: string; git: boolean }[];
  /** More than were sent. */
  more: number;
  /** Where to begin looking: the home folder, and the drives or "/". */
  roots: string[];
  error: string;
}

/** What a panel asks for. The agent works in the first repository, and can reach the others. */
export interface Wish {
  program: string;
  repos?: { folder?: string; clone?: string }[];
  session?: string;
}

const REPOS_MAX = 8;

const FOLDERS_MAX = 40;
/** One page of GitHub's list. */
const GITHUB_MAX = 100;
/** Folders to look into for repositories, so that a large home does not hold it up. */
const LOOKS_MAX = 3_000;
const DEPTH_MAX = 3;
const SKIPPED = /^(?:\.|node_modules$|AppData$|Library$|snap$|go$)/;
const FRESH_MS = 60_000;
const CLONE_MS = 5 * 60_000;
const STARTS_MAX = 20;
const HOUR_MS = 60 * 60_000;
/** Folders in one, sent at once. A folder with more is searched by typing its path. */
const LISTED_MAX = 300;
/** Asks to look through folders, from another device, in a minute. */
const BROWSES_MAX = 120;

/** Where to begin looking for a folder. On Windows, each drive there is. */
function roots(): string[] {
  if (process.platform !== "win32") return [homedir(), "/"];
  const drives: string[] = [];
  for (let letter = 67; letter <= 90; letter++) {
    const drive = `${String.fromCharCode(letter)}:\\`;
    if (existsSync(drive)) drives.push(drive);
  }
  return [homedir(), ...drives];
}

const isFolder = (path: string) => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** A link to a folder that can be opened. Windows keeps links such as "Application Data" that nobody may open. */
function isOpenLink(path: string): boolean {
  try {
    readdirSync(path);
    return true;
  } catch {
    return false;
  }
}

/** The folders in that one, by name. Hidden ones and those kept out of the mesh are left out. */
export function browse(store: Store, path: string): Browsed {
  const at = path ? resolve(path) : homedir();
  const parent = dirname(at) === at ? "" : dirname(at);
  const base = { path: at, parent, folders: [], more: 0, roots: roots() };
  if (!isAbsolute(path || at)) return { ...base, error: "Name the whole path" };
  let entries;
  try {
    entries = readdirSync(at, { withFileTypes: true });
  } catch {
    return { ...base, error: isFolder(at) ? "That folder cannot be read" : "There is no such folder" };
  }
  const folders: { name: string; git: boolean }[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".") || entry.name.startsWith("$")) continue;
    const folder = join(at, entry.name);
    // A link to a folder, such as a junction on Windows, is one too.
    if (!(entry.isDirectory() || (entry.isSymbolicLink() && isOpenLink(folder))) || store.isExcluded(folder)) continue;
    folders.push({ name: entry.name, git: false });
  }
  folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }));
  const shown = folders.slice(0, LISTED_MAX);
  for (const folder of shown) folder.git = existsSync(join(at, folder.name, ".git"));
  return { ...base, folders: shown, more: folders.length - shown.length, error: "" };
}

/** Folders agents worked in before, then repositories in the home folder. A folder that is no repository has no `repo`. */
function repositories(store: Store): Place[] {
  const found = new Map<string, Place>();
  const add = (folder: string, plain = false) => {
    if (found.size >= FOLDERS_MAX || found.has(folder) || store.isExcluded(folder)) return;
    if (!existsSync(join(folder, ".git"))) {
      if (plain && isFolder(folder)) found.set(folder, { folder, repo: "", branch: "" });
      return;
    }
    const repo = repoOf(folder, (other) => !store.isExcluded(other));
    if (repo) found.set(folder, { folder, repo: repo.name, branch: repo.branch ?? "" });
  };
  for (const folder of store.config().places) add(folder, true);
  let level = [homedir()];
  let looks = 0;
  for (let depth = 0; depth < DEPTH_MAX; depth++) {
    const next: string[] = [];
    for (const parent of level) {
      if (++looks > LOOKS_MAX) return [...found.values()];
      try {
        for (const entry of readdirSync(parent, { withFileTypes: true })) {
          if (!entry.isDirectory() || SKIPPED.test(entry.name)) continue;
          const folder = join(parent, entry.name);
          add(folder);
          if (!found.has(folder)) next.push(folder);
        }
      } catch {
        // Not readable.
      }
    }
    level = next;
  }
  return [...found.values()];
}

async function run(command: string[], cwd: string, timeout: number): Promise<{ ok: boolean; output: string }> {
  const child = Bun.spawn(command, {
    cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout,
    // Nobody is there to type a password.
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_SSH_COMMAND: "ssh -o BatchMode=yes" },
  });
  const [out, err, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
  return { ok: code === 0, output: `${out}\n${err}`.trim() };
}

export async function signedIn(): Promise<{ how: string; gh: string | null }> {
  const gh = findProgram("gh");
  if (gh && (await run([gh, "auth", "status"], homedir(), 10_000)).ok) return { how: "gh, to GitHub", gh };
  // Only whether there is a key. What it opens, the clone tells.
  const keys = existsSync(join(homedir(), ".ssh")) && readdirSync(join(homedir(), ".ssh")).some((name) => /^id_\w+\.pub$/.test(name));
  return { how: keys ? "an SSH key" : "", gh: null };
}

/** An address to clone, from "owner/name" or an address. Null for anything else: git takes options and commands there. */
export function cloneAddress(text: string): string | null {
  const wanted = text.trim();
  if (/^[\w][\w.-]*\/[\w][\w.-]*$/.test(wanted)) return `https://github.com/${wanted.replace(/\.git$/, "")}.git`;
  // Without a user or token in it: that would end up in the settings of the clone.
  return /^(?:https:\/\/[\w][\w.-]*(?::\d+)?\/|git@[\w][\w.-]*:)[\w][\w./~-]*$/.test(wanted) && !wanted.includes("..") ? wanted : null;
}

async function clone(store: Store, text: string): Promise<string> {
  const address = cloneAddress(text);
  if (!address) throw new Error("Give a repository as owner/name, or its https or git@ address");
  const git = findProgram("git");
  if (!git) throw new Error("There is no git on that device");
  const name = remoteName(address);
  const own = name.split("/").at(-1) ?? "";
  if (!/^\w[\w.-]{0,99}$/.test(own)) throw new Error("That address names no repository");
  const folder = join(homedir(), "code", own);
  if (store.isExcluded(folder)) throw new Error("That device keeps this folder out of the mesh");
  if (existsSync(folder)) {
    if (repoOf(folder)?.name === name) return folder;
    throw new Error(`There is another folder at ${folder} already`);
  }
  mkdirSync(join(homedir(), "code"), { recursive: true });
  const { gh } = await signedIn();
  const { ok, output } = await run([
    git, "-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "-c", "protocol.ssh.allow=always",
    ...(gh ? ["-c", "credential.https://github.com.helper=", "-c", `credential.https://github.com.helper=!"${gh.replaceAll("\\", "/")}" auth git-credential`] : []),
    "clone", "--", address, folder,
  ], homedir(), CLONE_MS);
  if (!ok) {
    const private_ = /could not read Username|Permission denied|Authentication failed|not found/i.test(output);
    throw new Error(private_
      ? `That device cannot reach ${name}. If it is private, sign in there first with the GitHub CLI: gh auth login`
      : `git could not clone ${name}: ${redact(cleanText(output)).split("\n").findLast((line) => line.trim()) ?? ""}`);
  }
  return folder;
}

async function githubRepos(gh: string): Promise<string[]> {
  const { ok, output } = await run([gh, "api", `user/repos?sort=pushed&per_page=${GITHUB_MAX}`, "--jq", ".[].full_name"], homedir(), 15_000);
  return ok ? output.split("\n").filter((name) => /^[\w.-]+\/[\w.-]+$/.test(name)) : [];
}

const strings = (value: unknown) => (Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : []);

export class StartHost {
  private known: { at: number; places: Places } | null = null;
  private starts: number[] = [];
  private busy = false;
  private last = 0;

  constructor(private readonly store: Store, private readonly answer: (to: Peer, data: object) => Promise<void>) {}

  /** True when it was about this. Only approved devices get here. */
  receive(from: Peer, data: unknown, sentAt: number): boolean {
    const { t, path } = (data ?? {}) as { t?: unknown; path?: unknown };
    if (t === "browse") {
      void this.answer(from, { t: "folders", ...this.browse(typeof path === "string" ? path : "") }).catch(() => {});
      return true;
    }
    if (t !== "places" && t !== "begin" && t !== "reopen") return false;
    const work = t === "places" ? this.tell(from) : t === "begin" ? this.begin(from, data as Record<string, unknown>, sentAt) : this.reopen(from, data as Record<string, unknown>, sentAt);
    void work.catch((error: unknown) => this.answer(from, { t: t === "reopen" ? "reopened" : "begun", ok: false, text: error instanceof Error ? error.message : String(error) })).catch(() => {});
    return true;
  }

  private browses: number[] = [];

  /** For another device: only where it may start agents, and not without end. */
  private browse(path: string): Browsed {
    const nothing = { path, parent: "", folders: [], more: 0, roots: [] };
    if (!this.store.config().starts) return { ...nothing, error: "That device does not let others start agents: run `mesh starts on` there" };
    this.browses = this.browses.filter((at) => Date.now() - at < 60_000);
    if (this.browses.length >= BROWSES_MAX) return { ...nothing, error: "Too many at once. Try again in a minute." };
    this.browses.push(Date.now());
    return browse(this.store, path);
  }

  async places(): Promise<Places> {
    if (this.known && Date.now() - this.known.at < FRESH_MS) return this.known.places;
    const { how, gh } = await signedIn();
    const folders = repositories(this.store);
    const here = new Set(folders.map(({ repo }) => repo.toLowerCase()));
    const places: Places = {
      allowed: true, folders, git: how,
      programs: startable().map(({ program, args, label, detail }) => ({ id: [program, ...args].join(" "), label, detail })),
      github: gh ? (await githubRepos(gh)).filter((name) => !here.has(name.toLowerCase())) : [],
    };
    this.known = { at: Date.now(), places };
    return places;
  }

  /** The folder to start in, and what to run there. A folder is any that is there, as one found by looking through them. */
  async prepare(wish: Record<string, unknown>): Promise<{ folder: string; command: string[] }> {
    const chosen = startable().find(({ program, args }) => [program, ...args].join(" ") === wish.program);
    if (!chosen) throw new Error("That program is not there any more");
    const repos = (Array.isArray(wish.repos) ? wish.repos : []) as ({ folder?: unknown; clone?: unknown } | null)[];
    if (repos.length > REPOS_MAX) throw new Error(`Pick at most ${REPOS_MAX} folders`);
    // All of them first, so that nothing is cloned for a wish that cannot be met.
    for (const repo of repos) {
      const folder = repo?.folder;
      if (typeof folder !== "string") continue;
      // Not an option of the program, which a folder can be after --add-dir.
      if (!isAbsolute(folder) || !isFolder(folder) || folder.startsWith("-")) throw new Error(`There is no such folder: ${folder}`);
      if (this.store.isExcluded(folder)) throw new Error("That folder is kept out of the mesh");
    }
    const folders: string[] = [];
    for (const repo of repos) {
      if (typeof repo?.folder === "string") folders.push(repo.folder);
      else if (typeof repo?.clone === "string") folders.push(await clone(this.store, repo.clone));
    }
    const [folder, ...others] = folders;
    if (!folder) throw new Error("Pick a folder first");
    this.known = null;
    const { session } = wish;
    const prompt = typeof session === "string" && /^[a-f0-9]{4,16}$/.test(session) ? [`Read the shared session ${session} with mesh_sessions and continue its work.`] : [];
    // The prompt goes first: Claude Code takes all that follows --add-dir for folders.
    return { folder, command: [...selfCommand(), "start", "--", chosen.program, ...chosen.args, ...prompt, ...others.map((other) => `--add-dir=${other}`)] };
  }

  private async tell(from: Peer): Promise<void> {
    // What is there is nobody's business until its user says so.
    const places = this.store.config().starts ? await this.places() : { allowed: false, programs: [], folders: [], git: "", github: [] };
    await this.answer(from, { t: "here", ...places });
  }

  /** Throws unless another device may do this now. */
  private admit(sentAt: number): void {
    if (!this.store.config().starts) throw new Error("That device does not let others start agents: run `mesh starts on` there");
    // The relay can hold a message back, or send it again.
    if (Date.now() - sentAt > 30_000 + CLOCKS_APART_MS || sentAt <= this.last) throw new Error("That arrived too late and was not done. Try again.");
    this.last = sentAt;
    this.starts = this.starts.filter((at) => Date.now() - at < HOUR_MS);
    if (this.busy) throw new Error("That device is still busy with the last one");
    if (this.starts.length >= STARTS_MAX) throw new Error(`That device started ${STARTS_MAX} agents in the last hour. Try again later.`);
  }

  private async reopen(from: Peer, { session }: Record<string, unknown>, sentAt: number): Promise<void> {
    this.admit(sentAt);
    this.busy = true;
    this.starts.push(Date.now());
    try {
      await this.answer(from, { t: "reopened", ok: true, text: await reopen(this.store.dir, String(session)) });
    } finally {
      this.busy = false;
    }
  }

  private async begin(from: Peer, wish: Record<string, unknown>, sentAt: number): Promise<void> {
    this.admit(sentAt);
    const tern = findProgram("tern");
    if (!tern) throw new Error("Agents start in Tern, which that device does not have");
    this.busy = true;
    this.starts.push(Date.now());
    try {
      const { folder, command } = await this.prepare(wish);
      const { ok, output } = await run([tern, "new", "tab", "--json", "--cwd", folder, "--", ...command], folder, 20_000);
      if (!ok) throw new Error(`Tern could not open a tab there: ${cleanText(output).split("\n")[0]}`);
      await this.answer(from, { t: "begun", ok: true, text: `Starting in ${folder}` });
    } finally {
      this.busy = false;
    }
  }
}

/** From another device, so it is only what a panel can show. */
export function cleanBrowsed(value: unknown): Browsed {
  const { path, parent, folders, more, roots: tops, error } = (value ?? {}) as Record<string, unknown>;
  const text = (part: unknown, max: number) => cleanText(typeof part === "string" ? part : "").replace(/\s+/g, " ").slice(0, max);
  const list = Array.isArray(folders) ? folders.slice(0, LISTED_MAX).filter((one) => typeof one === "object" && one !== null) as Record<string, unknown>[] : [];
  return {
    path: text(path, 400), parent: text(parent, 400),
    folders: list.map(({ name, git }) => ({ name: text(name, 120), git: git === true })).filter(({ name }) => name && !/[/\\]/.test(name)),
    more: typeof more === "number" && Number.isFinite(more) && more > 0 ? Math.min(Math.floor(more), 1e6) : 0,
    roots: strings(tops).slice(0, 30).map((one) => text(one, 400)),
    error: text(error, 200),
  };
}

export function cleanPlaces(value: unknown): Places {
  const { allowed, programs, folders, git, github } = (value ?? {}) as Record<string, unknown>;
  const text = (part: unknown, max: number) => cleanText(typeof part === "string" ? part : "").replace(/\s+/g, " ").slice(0, max);
  const list = (all: unknown, max: number) => (Array.isArray(all) ? all.slice(0, max).filter((one) => typeof one === "object" && one !== null) : []) as Record<string, unknown>[];
  return {
    allowed: allowed === true,
    programs: list(programs, 20).map(({ id, label, detail }) => ({ id: text(id, 120), label: text(label, 40), detail: text(detail, 60) })),
    folders: list(folders, FOLDERS_MAX).map(({ folder, repo, branch }) => ({ folder: text(folder, 400), repo: text(repo, 80), branch: text(branch, 80) })),
    git: text(git, 60),
    github: strings(github).slice(0, GITHUB_MAX).map((name) => text(name, 120)),
  };
}
