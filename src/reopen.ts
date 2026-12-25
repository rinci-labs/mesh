/**
 * Has an omp agent restart itself in its tab of Tern, so that it runs the version
 * installed now: it types /restart there, with which omp goes on with the same
 * session. Without one certain tab, nothing is typed.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { sha256 } from "./protocol";
import { findProgram } from "./setup";

const BY_HAND = "Type /restart in it yourself.";

export interface OmpSession {
  file: string;
  title: string;
}

interface Block {
  id: number;
  title: string;
  live: boolean;
}

/** Notes which tab an agent is in. Its file is named after the tab, which has one agent at a time. */
export function notePane(dir: string, file: string | undefined, pane = process.env.TERN_PANE): void {
  if (!file || !pane || !/^\d+$/.test(pane)) return;
  try {
    mkdirSync(join(dir, "panes"), { recursive: true });
    writeFileSync(join(dir, "panes", pane), JSON.stringify({ file: basename(file), pid: process.pid }));
  } catch {
    // Then it is found by its title, or not at all.
  }
}

const alive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

/** The tab where a running agent said it has that session. */
export function notedPane(dir: string, file: string): { pane: number; pid: number } | null {
  const folder = join(dir, "panes");
  if (!existsSync(folder)) return null;
  for (const name of readdirSync(folder)) {
    try {
      const { file: noted, pid } = JSON.parse(readFileSync(join(folder, name), "utf8")) as { file: string; pid: number };
      if (!alive(pid)) rmSync(join(folder, name), { force: true });
      else if (noted === basename(file)) return { pane: Number(name), pid };
    } catch {
      // Being written.
    }
  }
  return null;
}

/** The session of omp here that a panel names by its key. */
export async function ompSession(key: string, home = homedir()): Promise<OmpSession | null> {
  const wanted = /^[\w-]{43}\.([a-f0-9]{16})$/.exec(key)?.[1];
  if (!wanted) return null;
  const omp = join(home, ".omp");
  const profiles = existsSync(join(omp, "profiles")) ? readdirSync(join(omp, "profiles")).filter((name) => /^\w[\w.-]*$/.test(name)) : [];
  for (const profile of ["", ...profiles]) {
    const root = join(omp, ...(profile ? ["profiles", profile] : []), "agent", "sessions");
    if (!existsSync(root)) continue;
    for (const folder of readdirSync(root)) {
      if (!statSync(join(root, folder), { throwIfNoEntry: false })?.isDirectory()) continue;
      for (const name of readdirSync(join(root, folder))) {
        if (!name.endsWith(".jsonl") || (await sha256(name)).subarray(0, 8).toHex() !== wanted) continue;
        const file = join(root, folder, name);
        let title = "";
        for (const line of (await Bun.file(file).slice(0, 65_536).text()).split("\n")) {
          let entry: Record<string, unknown>;
          try {
            entry = JSON.parse(line) as Record<string, unknown>;
          } catch {
            continue;
          }
          if (entry.type === "title") title = String(entry.title ?? "");
          if (entry.type === "session") return { file, title: title || String(entry.title ?? "") };
        }
        return null;
      }
    }
  }
  return null;
}

/** Agents from before 0.15 did not note their tab, but omp puts the title of the session on it. */
export function titledPane(blocks: Block[], title: string): number | null {
  const wanted = title.trim();
  if (wanted.length < 6) return null;
  const found = blocks.filter((block) => block.live && block.title.endsWith(wanted));
  return found.length === 1 ? found[0]!.id : null;
}

async function tern<T>(program: string, ...args: string[]): Promise<T | null> {
  const child = Bun.spawn([program, ...args], { cwd: homedir(), stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 10_000 });
  const [out, code] = await Promise.all([child.stdout.text(), child.exited]);
  if (code !== 0) return null;
  try {
    return JSON.parse(out) as T;
  } catch {
    return {} as T;
  }
}

interface Processes {
  foreground?: { pid: number; name: string };
}

export async function reopen(dir: string, key: string): Promise<string> {
  const program = findProgram("tern");
  if (!program) throw new Error(`That device has no Tern to do this with. ${BY_HAND}`);
  const session = await ompSession(key);
  if (!session) throw new Error(`Its session was not found on that device. ${BY_HAND}`);
  const listed = await tern<{ sessions?: { tabs: { blocks: Block[] }[] }[] }>(program, "ls", "--json");
  const blocks = (listed?.sessions ?? []).flatMap(({ tabs }) => tabs.flatMap(({ blocks }) => blocks));
  const noted = notedPane(dir, session.file);
  const pane = noted && blocks.some(({ id }) => id === noted.pane) ? noted.pane : noted ? null : titledPane(blocks, session.title);
  const front = pane === null ? undefined : (await tern<Processes>(program, "process", String(pane), "--json"))?.foreground;
  // What is typed must not end up in a shell.
  if (pane === null || !front || /^(?:pwsh|powershell|cmd|(?:ba|z|fi|da|tc|k)?sh|nu)(?:\.exe)?$/i.test(front.name)) throw new Error(`Its tab was not found in Tern on that device. ${BY_HAND}`);
  const type = (...what: string[]) => tern(program, "send", String(pane), ...what);
  // Whatever stands in its field would become part of the command.
  if (!(await type("keys", "ctrl+c"))) throw new Error(`Tern could not type in its tab. ${BY_HAND}`);
  await Bun.sleep(700);
  await type("text", "/restart");
  await Bun.sleep(500);
  await type("keys", "enter");
  return "Restarting";
}
