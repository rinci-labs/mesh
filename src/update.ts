/**
 * The mesh updates itself from npm: `mesh update`, which the Agents panel offers when a newer one is out.
 * A clone of the repository is left alone: its owner pulls it.
 */
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { version } from "../package.json";

/** Set when setup builds `mesh`, which has no folder of its own to look at. */
declare const MESH_ROOT: string | undefined;

const LATEST = "https://registry.npmjs.org/@rinci/mesh/latest";
const ASK_MS = 10_000;

/** Where the package is, or the clone it was built from. */
export function packageRoot(): string {
  return typeof MESH_ROOT === "string" ? MESH_ROOT : join(import.meta.dir, "..");
}

export const isClone = (root = packageRoot()): boolean => existsSync(join(root, ".git"));

/** The newest version on npm, when it is newer than this one. */
export async function newerVersion(): Promise<string | null> {
  const response = await fetch(LATEST, { signal: AbortSignal.timeout(ASK_MS), headers: { accept: "application/json" } });
  if (!response.ok) throw new Error(`npm answered ${response.status}`);
  const { version: latest } = (await response.json()) as { version?: unknown };
  if (typeof latest !== "string" || !/^\d+\.\d+\.\d+$/.test(latest)) throw new Error("npm named no version");
  return Bun.semver.order(latest, version) > 0 ? latest : null;
}

/**
 * Installs the newer one where this one is, then runs its setup, which builds `mesh` and connects the programs again.
 * That setup moves a `mesh` that runs aside, and puts it back if the new one cannot be built.
 */
export async function update(log: (line: string) => void): Promise<boolean> {
  const root = packageRoot();
  const newer = await newerVersion().catch((error: unknown) => {
    throw new Error(`Could not ask npm for the newest mesh: ${error instanceof Error ? error.message : error}`);
  });
  if (!newer) {
    log(`mesh ${version} is the newest.`);
    return true;
  }
  if (isClone(root)) {
    log(`mesh ${newer} is out. This one runs from the clone at ${root}: git pull there, then bun run setup.`);
    return true;
  }
  const bun = Bun.which("bun");
  if (!bun) throw new Error("Updating needs Bun on the PATH: https://bun.sh");
  log(`Updating mesh ${version} to ${newer}\n`);
  // Not in the package, whose folder is replaced, and with no settings of the folder it was started in.
  const quiet = [bun, "--no-env-file", `--config=${join(root, "plugin", "bunfig.toml")}`];
  // That version exactly: the one checked is the one installed.
  const added = await Bun.spawn([...quiet, "add", "--global", `@rinci/mesh@${newer}`], { cwd: tmpdir(), stdio: ["ignore", "inherit", "inherit"] }).exited;
  if (added !== 0) return false;
  const installed = (await Bun.file(join(root, "package.json")).json().catch(() => ({}))) as { version?: unknown };
  if (installed.version !== newer) {
    throw new Error(`Bun installed mesh ${newer} somewhere else than ${root}. Run rinci-mesh to use it.`);
  }
  log("");
  const setup = Bun.spawn([...quiet, join(root, "scripts", "setup.ts")], { cwd: tmpdir(), stdio: ["inherit", "inherit", "inherit"] });
  return (await setup.exited) === 0;
}
