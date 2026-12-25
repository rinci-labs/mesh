/** Adds the mesh to the agent programs on this machine, with their own plugin commands. */
import { delimiter, join } from "node:path";

interface Program {
  name: string;
  command: string;
  /** Commands to run in turn. A failure stops, unless a later one repairs it. */
  steps: { args: string[]; mayFail?: boolean }[];
  /** Succeeds, with output that names the mesh, when it is installed. */
  check: string[];
}

/** `root` is a clone of the repository. */
function programs(root: string): Program[] {
  return [
    {
      name: "omp",
      command: "omp",
      steps: [{ args: ["plugin", "link", root] }],
      check: ["plugin", "list"],
    },
    {
      name: "Claude Code",
      command: "claude",
      steps: [
        // From the clone: a server often has no access to the private repository.
        // Fails when it was added before; the update then brings it up to date.
        { args: ["plugin", "marketplace", "add", root], mayFail: true },
        { args: ["plugin", "marketplace", "update", "rinci"] },
        { args: ["plugin", "install", "mesh@rinci"], mayFail: true },
        { args: ["plugin", "update", "mesh@rinci"] },
      ],
      check: ["plugin", "list"],
    },
    {
      name: "Tern",
      command: "tern",
      steps: [{ args: ["plugin", "link", join(root, "plugin")] }],
      check: ["plugin", "list"],
    },
  ];
}

/**
 * A program of this machine. `bun run` puts node_modules/.bin on the PATH, and
 * the clone has omp there, for its types; that one does not count.
 */
export function findProgram(command: string, path = process.env.PATH ?? ""): string | null {
  const folders = path.split(delimiter).filter((folder) => !/node_modules[\\/]\.bin[\\/]?$/.test(folder));
  return Bun.which(command, { PATH: folders.join(delimiter) });
}

async function run(program: string, args: string[]): Promise<{ ok: boolean; output: string }> {
  const child = Bun.spawn([program, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 90_000 });
  const [out, err, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
  return { ok: code === 0, output: `${out}\n${err}`.trim() };
}

export type SetupState = "missing" | "ready" | "not installed";

export async function checkPrograms(): Promise<{ name: string; state: SetupState }[]> {
  return Promise.all(
    programs("").map(async ({ name, command, check }) => {
      const path = findProgram(command);
      if (!path) return { name, state: "missing" as const };
      const { ok, output } = await run(path, check);
      return { name, state: ok && /\bmesh\b/.test(output) ? ("ready" as const) : ("not installed" as const) };
    }),
  );
}

export async function installPlugins(root: string, log: (line: string) => void): Promise<boolean> {
  let allOk = true;
  for (const { name, command, steps } of programs(root)) {
    const path = findProgram(command);
    if (!path) {
      log(`${name}: not on this machine, skipped`);
      continue;
    }
    let failure = "";
    for (const { args, mayFail } of steps) {
      const { ok, output } = await run(path, args);
      if (ok || mayFail) continue;
      failure = output.split("\n").at(-1) ?? "failed";
      break;
    }
    allOk &&= !failure;
    log(failure ? `${name}: failed. ${failure}` : `${name}: ready, from the next session on`);
  }
  return allOk;
}
