#!/usr/bin/env bun
/**
 * bun run setup, or rinci-mesh when installed as a package: puts the `mesh` command on this machine and adds the mesh to
 * the agent programs it finds. Run it again after an update.
 */
import { rmSync } from "node:fs";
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
const build = await $`${process.execPath} build src/cli.ts --compile --minify --no-compile-autoload-dotenv --no-compile-autoload-bunfig --outfile ${command}`
  .cwd(root).quiet().nothrow();
if (build.exitCode !== 0) {
  console.error(build.stderr.toString().trim());
  console.error(`Could not write ${command}. Something may be running it: "mesh relay", "mesh keep", or a program with the mesh as its MCP server. Close it and try again.`);
  process.exit(1);
}
console.log(`mesh: ready, at ${command}`);
if (!Bun.which("mesh")) console.log(`Add ${folder} to your PATH to run it by name.`);

if (restartKeeper()) console.log("mesh keep: restarted");

const ok = await connectPrograms(console.log);
if (!new Store().currentLabel()) {
  console.log('\nNext, a room. To make one with its relay on this machine: mesh relay home --tunnel\n(Without --tunnel only this machine can reach it, and nothing else has to be installed.)\nTo join one from another machine: mesh join home');
}
process.exit(ok ? 0 : 1);
