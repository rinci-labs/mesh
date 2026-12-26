#!/usr/bin/env bun
/**
 * bun run setup, or rinci-mesh when installed as a package: puts the `mesh` command on this machine and adds the mesh to
 * the agent programs it finds. Run it again after an update.
 */
import { existsSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { $ } from "bun";
import { restartKeeper } from "../src/keeper";
import { connectPrograms } from "../src/setup";
import { Store } from "../src/store";

const root = join(import.meta.dir, "..");
const folder = (await $`${process.execPath} pm bin -g`.text()).trim();
const command = join(folder, process.platform === "win32" ? "mesh.exe" : "mesh");

// Earlier versions used `bun link`, whose command reads settings and code from
// the folder it is run in. A standalone program with both switched off does not.
await $`${process.execPath} unlink`.cwd(root).quiet().nothrow();
rmSync(join(folder, "mesh.bunx"), { force: true });
// A `mesh` that runs, such as `mesh keep`, an MCP server or the one that updates, cannot be written over
// on Windows. It can be moved aside, and goes at the next setup once it no longer runs.
const leave = (file: string) => {
  try {
    rmSync(file, { force: true });
  } catch {
    // Still running.
  }
};
for (const name of readdirSync(folder)) if (/^mesh(?:\.exe)?\.\d+\.old$/.test(name)) leave(join(folder, name));
const aside = `${command}.${Date.now()}.old`;
if (existsSync(command)) renameSync(command, aside);
// It is told where the package is: the folder of a compiled program is not on the disk.
const build = await $`${process.execPath} build src/cli.ts --compile --minify --no-compile-autoload-dotenv --no-compile-autoload-bunfig --define ${`MESH_ROOT=${JSON.stringify(root)}`} --outfile ${command}`
  .cwd(root).quiet().nothrow();
if (build.exitCode !== 0) {
  if (existsSync(aside) && !existsSync(command)) renameSync(aside, command);
  console.error(build.stderr.toString().trim());
  console.error(`Could not write ${command}.`);
  process.exit(1);
}
leave(aside);
console.log(`mesh: ready, at ${command}`);
if (!Bun.which("mesh")) console.log(`Add ${folder} to your PATH to run it by name.`);

if (restartKeeper()) console.log("mesh keep: restarted");

const ok = await connectPrograms(console.log);
const store = new Store();
if (!store.currentLabel()) await firstRoom();
else if (!store.config().starts && Object.keys(store.config().trusted).length > 0) console.log("\nTo start agents here from your other devices: mesh starts on");
process.exit(ok ? 0 : 1);

/** Agents need a room to meet in. At a terminal it asks for one thing and does the rest. */
async function firstRoom(): Promise<void> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    return console.log("\nNext, a room. To make one: mesh relay home --tunnel, or without --tunnel for this machine only.\nTo join one from another machine: mesh join home");
  }
  console.log(`
Last step: a room, where your agents meet.

  1  Make one, for all my machines
  2  Make one, for this machine only
  3  Join one, with the invite from another machine
`);
  const answer = prompt("1, 2 or 3 (Enter: later):")?.trim();
  const run = (...args: string[]) => Bun.spawn([command, ...args], { stdio: ["inherit", "inherit", "inherit"] }).exited;
  if (answer === "3") {
    if ((await run("join", "home")) !== 0) return console.log("To try again: mesh join home");
    if (process.platform === "linux" && Bun.which("systemctl") && confirm("\nIs this a server, to keep reachable and to start agents on?")) return void (await run("server"));
    return console.log(`
Now approve each other. Open an agent on both machines, then run on both: mesh trust
To see and start agents here from your other machines: mesh chats on, and mesh starts on`);
  }
  if (answer !== "1" && answer !== "2") return console.log("Later: mesh relay home --tunnel, or mesh join home");
  if (answer === "1" && !Bun.which("cloudflared")) {
    return console.log("This needs cloudflared, for the tunnel. No account.\nInstall it: https://developers.cloudflare.com/tunnel/downloads/\nThen run: mesh relay home --tunnel");
  }
  console.log("\nThe room runs in this window, so keep it open. Now start two agents, and tell one to ask the other what it is working on.\n");
  await run("relay", "home", ...(answer === "1" ? ["--tunnel"] : []));
}
