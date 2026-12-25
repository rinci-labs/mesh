/** Which repository and branch a folder belongs to, read from git's own files without running git. */
import { readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { cleanText, redact } from "./guard";

export interface Repo {
  /** "owner/name" from the remote, or the name of its folder. */
  name: string;
  branch?: string;
}

const SIZE_MAX = 64 * 1024;
const FRESH_MS = 10_000;

// The folder can come from anyone: only small, plain files are read, since a pipe
// or a device never ends, and nothing on the network.
const read = (file: string) => {
  const stat = statSync(file, { throwIfNoEntry: false });
  return stat?.isFile() && stat.size <= SIZE_MAX ? readFileSync(file, "utf8") : "";
};
const isRemote = (path: string) => /^[\\/]{2}/.test(path);
const short = (text: string) => redact(cleanText(text)).replace(/\s+/g, " ").trim().slice(0, 80);

/** Owner and name, without the host, and without a user or token an address can hold. */
export function remoteName(url: string): string {
  const path = url.trim().slice(0, 1_000).replace(/[?#].*$/, "")
    .replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "") // https://user:token@host
    .replace(/^[^/:]*:/, ""); // git@host:
  const [name = "", owner] = path.replace(/\/+$/, "").split("/").filter(Boolean).reverse();
  const found = `${owner ? `${owner}/` : ""}${name.replace(/\.git$/, "")}`;
  return /[@:\\]/.test(found) ? "" : found;
}

function originOf(config: string): string {
  let inside = false;
  for (const line of config.split("\n")) {
    const text = line.trim();
    if (text.startsWith("[")) inside = text === '[remote "origin"]';
    else if (inside && /^url\s*=/.test(text)) return text.slice(text.indexOf("=") + 1);
  }
  return "";
}

function look(folder: string, allowed: (folder: string) => boolean): Repo | null {
  for (let at = resolve(folder); ; at = dirname(at)) {
    const git = join(at, ".git");
    const stat = isRemote(at) ? undefined : statSync(git, { throwIfNoEntry: false });
    if (stat) {
      // A worktree or submodule has a file there that says where its folder is.
      const target = stat.isFile() ? /^gitdir: (.+)$/m.exec(read(git))?.[1]?.trim() : ".git";
      if (!target || isRemote(target)) return null;
      const own = isAbsolute(target) ? target : resolve(at, target);
      const shared = read(join(own, "commondir")).trim();
      if (isRemote(shared)) return null;
      const common = shared ? resolve(own, shared) : own;
      if (!allowed(common)) return null;
      const branch = /^ref: refs\/heads\/(.+)$/m.exec(read(join(own, "HEAD")))?.[1];
      return { name: short(remoteName(originOf(read(join(common, "config")))) || basename(at) || "root"), ...(branch ? { branch: short(branch) } : {}) };
    }
    if (dirname(at) === at) return null;
  }
}

let known: { folder: string; at: number; repo: Repo | null } | null = null;

/** Null outside of a repository, or when it lies in a folder that is not allowed. */
export function repoOf(folder: string, allowed: (folder: string) => boolean = () => true): Repo | null {
  if (known?.folder === folder && Date.now() - known.at < FRESH_MS) return known.repo;
  let repo: Repo | null = null;
  try {
    repo = look(folder, allowed);
  } catch {
    // Not readable: then nobody hears of it.
  }
  known = { folder, at: Date.now(), repo };
  return repo;
}
