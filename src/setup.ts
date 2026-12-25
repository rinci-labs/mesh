/** Adds the mesh to the agent programs on this machine, with their own plugin commands. */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, join } from "node:path";

interface Program {
  name: string;
  command: string;
  /** Commands to run in turn. A failure stops, unless a later one repairs it. */
  steps: { args: string[]; mayFail?: boolean }[];
  /** Succeeds, with output that names the mesh, when it is installed. */
  check: string[];
}

/** `root` is where the package is, or a clone of the repository. */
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
        // From there, so that every program runs the same version.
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
  // A service has a short PATH, without the folders where these programs put themselves.
  const own = path === process.env.PATH ? [join(homedir(), ".bun", "bin"), join(homedir(), ".local", "bin")] : [];
  const folders = [...path.split(delimiter), ...own].filter((folder) => !/node_modules[\\/]\.bin[\\/]?$/.test(folder));
  return Bun.which(command, { PATH: folders.join(delimiter) });
}

async function run(program: string, args: string[]): Promise<{ ok: boolean; output: string }> {
  const child = Bun.spawn([program, ...args], {
    // Not in a project, whose files could set up something else.
    cwd: homedir(), stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: 90_000,
  });
  const [out, err, code] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
  return { ok: code === 0, output: `${out}\n${err}`.trim() };
}

/** The profiles of omp, "" for the one without a name, and whether each has the mesh. */
function ompProfiles(home: string): { name: string; ready: boolean }[] {
  if (!findProgram("omp")) return [];
  const omp = join(home, ".omp");
  const has = (folder: string) => {
    try {
      const { plugins } = JSON.parse(readFileSync(join(folder, "plugins", "omp-plugins.lock.json"), "utf8"));
      return plugins?.["@rinci/mesh"]?.enabled === true;
    } catch {
      return false; // No plugin at all.
    }
  };
  let profiles: string[] = [];
  try {
    // It goes on a command line.
    profiles = readdirSync(join(omp, "profiles")).filter((name) => /^\w[\w.-]*$/.test(name));
  } catch {
    // None made.
  }
  return [{ name: "", ready: has(omp) }, ...profiles.map((name) => ({ name, ready: has(join(omp, "profiles", name)) }))];
}

interface Startable {
  label: string;
  detail: string;
  /** To type in a shell. */
  typed: string;
  /** To run without one. */
  command: string[];
  /** For `mesh start --as=NAME`, which gives it a name. */
  program: string;
  args: string[];
}

/** Runs this same mesh again. */
export function selfCommand(): string[] {
  return basename(process.execPath, ".exe") === "bun"
    ? [process.execPath, "--no-env-file", `--config=${join(import.meta.dir, "bunfig.toml")}`, Bun.main] : [process.execPath];
}

/**
 * What starts an agent that joins the mesh: omp in each profile that has it, and
 * Claude Code. By full path: Windows looks for a bare name in the current folder
 * first, and that is a project, which could bring its own "claude".
 */
export function startable(home = homedir()): Startable[] {
  const found = ompProfiles(home).filter(({ ready }) => ready)
    .map(({ name }) => ({ label: "omp", detail: name && `profile ${name}`, program: "omp", args: name ? ["--profile", name] : [] }));
  return [...found, { label: "Claude Code", detail: "", program: "claude", args: [] as string[] }].flatMap(({ label, detail, program, args }) => {
    const path = findProgram(program);
    if (!path) return [];
    // A script, and the launcher Bun installs, start more programs by name, so they need `mesh start` around them.
    const launcher = /\.(?:cmd|bat)$/i.test(path) || existsSync(path.replace(/\.exe$/i, ".bunx"));
    const command = process.platform === "win32" && launcher ? [...selfCommand(), "start", "--", program, ...args] : [path, ...args];
    return [{ label, detail, typed: [program, ...args].join(" "), command, program, args }];
  });
}

/** Runs a script or launcher on Windows, which then looks for other programs on the PATH only. */
export async function startScript(program: string, args: string[], name?: string): Promise<number> {
  const path = program === "omp" || program === "claude" ? findProgram(program) : null;
  if (!path) throw new Error(`Cannot start "${program}" here`);
  // Keys go to the program; Ctrl+C there must not end this one first.
  process.on("SIGINT", () => {});
  const env = { ...process.env, NoDefaultCurrentDirectoryInExePath: "1", ...(name ? { MESH_NAME: name } : {}) };
  return Bun.spawn([path, ...args], { env, stdin: "inherit", stdout: "inherit", stderr: "inherit" }).exited;
}

/** Adds the mesh to the programs here, and says how to add it to the ones that need a person. */
export async function connectPrograms(log: (line: string) => void): Promise<boolean> {
  // Of the bundle in plugin/, or of this file in src/.
  const root = join(import.meta.dir, "..");
  if (!existsSync(join(root, "scripts", "setup.ts"))) throw new Error("Run rinci-mesh instead, or bun run setup in a clone of the mesh");
  const ok = await installPlugins(root, log);
  const missing = ompProfiles(homedir()).filter(({ ready }) => !ready);
  if (missing.length > 0) {
    log("\nomp profiles without the mesh. Add it to the ones you want:");
    for (const { name } of missing) log(`  omp ${name ? `--profile ${name} ` : ""}plugin link "${root}"`);
  }
  log(`\nOther programs that speak MCP: add a stdio server with this command.\n  "${findProgram("mesh") ?? "mesh"}" mcp`);
  log("Examples for Codex, Cursor and VS Code: https://mesh.rin.ci/docs/mcp/");
  log("\nSessions that are open now join after a restart.");
  return ok;
}

export type SetupState = "missing" | "ready" | "not installed";

export async function checkPrograms(): Promise<{ name: string; state: SetupState }[]> {
  return Promise.all(
    programs("").map(async ({ name, command, check }) => {
      const path = findProgram(command);
      if (!path) return { name, state: "missing" as const };
      // omp lists the plugins of one profile, and a tab does not say which one is used.
      if (command === "omp" && ompProfiles(homedir()).some(({ ready }) => ready)) return { name, state: "ready" as const };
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
