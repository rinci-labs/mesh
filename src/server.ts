/** `mesh server`: one command that makes a Linux machine a place where agents can start and stay reachable. */
import { mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { installKeeper } from "./keeper";
import { signedIn } from "./places";
import { findProgram, startable } from "./setup";
import type { Store } from "./store";

const RELEASES = "https://github.com/cli/cli/releases";
const FETCH_MS = 60_000;

const say = (mark: "ok" | "do" | "-", text: string) => console.log(`${mark.padEnd(4)} ${text}`);

/** Runs a program with this terminal, so that a person can answer it. */
const attached = (command: string[]) => Bun.spawn(command, { stdio: ["inherit", "inherit", "inherit"] }).exited;

function quiet(command: string[]): string | null {
  const { exitCode, stdout } = Bun.spawnSync(command, { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  return exitCode === 0 ? stdout.toString().trim() : null;
}

async function get(url: string): Promise<Response> {
  const response = await fetch(url, { signal: AbortSignal.timeout(FETCH_MS) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response;
}

/** The hash a list from `sha256sum` has for a file. */
export function listedHash(list: string, file: string): string | null {
  for (const line of list.split("\n")) {
    const [hash, name] = line.trim().split(/\s+\*?/);
    if (name === file && /^[a-f0-9]{64}$/.test(hash!)) return hash!;
  }
  return null;
}

/** The GitHub CLI from its own releases, for this user only: no sudo, and newer than what most systems carry. */
async function installGh(): Promise<string> {
  const arch = ({ x64: "amd64", arm64: "arm64" } as Record<string, string>)[process.arch];
  if (!arch) throw new Error(`There is no ready-made GitHub CLI for ${process.arch}`);
  const version = /\/tag\/v([\d.]+)$/.exec((await get(`${RELEASES}/latest`)).url)?.[1];
  if (!version) throw new Error("GitHub did not say which version is the latest");
  const name = `gh_${version}_linux_${arch}`;
  const base = `${RELEASES}/download/v${version}`;
  const [archive, list] = await Promise.all([
    get(`${base}/${name}.tar.gz`).then((response) => response.bytes()),
    get(`${base}/gh_${version}_checksums.txt`).then((response) => response.text()),
  ]);
  if (new Bun.CryptoHasher("sha256").update(archive).digest("hex") !== listedHash(list, `${name}.tar.gz`)) throw new Error("The download does not match its checksum");
  const bin = join(homedir(), ".local", "bin");
  mkdirSync(bin, { recursive: true });
  // Next to its place, so that the last step is a rename.
  const work = mkdtempSync(join(bin, ".gh-"));
  try {
    await Bun.write(join(work, "gh.tar.gz"), archive);
    if (quiet(["tar", "xzf", join(work, "gh.tar.gz"), "-C", work, `${name}/bin/gh`]) === null) throw new Error("tar could not unpack it");
    renameSync(join(work, name, "bin", "gh"), join(bin, "gh"));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return join(bin, "gh");
}

async function github(): Promise<void> {
  let gh = findProgram("gh");
  if (!gh) {
    if (!confirm("\nInstall the GitHub CLI for your user? Agents use it for your repositories.")) return say("-", "GitHub: skipped, so public repositories only");
    gh = await installGh();
    say("ok", `GitHub CLI: installed at ${gh}`);
  }
  if (quiet([gh, "auth", "status"]) === null) {
    console.log("\nSign in to GitHub. It shows a code to enter in a browser on any device.\n");
    if ((await attached([gh, "auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web"])) !== 0) return say("do", "GitHub: not signed in. Later: gh auth login");
  }
  // git asks gh from here on, so agents can also push.
  quiet([gh, "auth", "setup-git"]);
  say("ok", "GitHub: signed in, for git too");

  const git = findProgram("git");
  if (!git || quiet([git, "config", "--global", "user.email"])) return;
  const user = JSON.parse(quiet([gh, "api", "user"]) ?? "null") as { login: string; id: number; name: string | null } | null;
  if (!user) return;
  const name = user.name || user.login;
  // GitHub's own address for the account, so that commits do not show a private one by default.
  const hidden = `${user.id}+${user.login}@users.noreply.github.com`;
  // Keys pressed while the sign-in was open are no answer to this.
  await attached(["bash", "-c", "while read -rt 0.1; do :; done"]);
  const typed = prompt(`\nCommits show a name and an address. Yours: ${name} <${hidden}>\nAnother address (Enter: keep this one):`)?.trim();
  const email = typed && /^[^\s@<>]+@[^\s@<>]+$/.test(typed) ? typed : hidden;
  if (typed && email !== typed) console.log(`"${typed}" is not an address. To change it: git config --global user.email ADDRESS`);
  quiet([git, "config", "--global", "user.name", name]);
  quiet([git, "config", "--global", "user.email", email]);
  say("ok", `git: commits as ${name} <${email}>`);
}

/** Every step says so when it is done already, so running it again is safe. */
export async function setUpServer(store: Store): Promise<void> {
  if (process.platform !== "linux") throw new Error("`mesh server` is for Linux. On this machine an open Agents panel does the same.");
  console.log("This keeps the machine reachable for your other devices, and gets it ready for agents.\n");
  say("ok", `Room: ${store.currentLabel()}`);
  say("ok", `Always on: ${installKeeper()}`);

  const { starts, chats, trusted } = store.config();
  if (starts && chats) say("ok", "Your approved devices can start agents here and read their chats");
  else if (confirm("\nLet all devices you approved start agents here, with your accounts, in any folder here that is not hidden or kept out of the mesh, look through the names of those folders, and read their chats?")) {
    store.update((config) => void (config.starts = config.chats = true));
    say("ok", "Your approved devices can start agents here and read their chats");
  } else say("-", "Only this machine starts agents. To change that: mesh starts on");

  await github().catch((error: unknown) => say("do", `GitHub: ${error instanceof Error ? error.message : error}`));

  const programs = [...new Set(startable().map(({ label }) => label))];
  if (programs.length > 0) say("ok", `Agents: ${programs.join(", ")}. Sign in to each once, by starting it here`);
  else say("do", "Agents: install omp or Claude Code, then run: rinci-mesh");
  if (findProgram("tern")) say("ok", "Tern: installed");
  else say("do", "Tern: agents open in it. In Tern on your computer, choose Add remote host…, which installs it here");
  if (Object.keys(trusted).length === 0) say("do", "Devices: none approved yet. With an agent open on both machines, run on both: mesh trust");
  const { how } = await signedIn();
  if (programs.length > 0 && findProgram("tern") && Object.keys(trusted).length > 0) {
    console.log(`\nReady${how ? "" : ", for public repositories"}. On your computer: Agents panel, New, then this machine.`);
  } else console.log("\nDo the lines with \"do\", then run this again to check: mesh server");
}
