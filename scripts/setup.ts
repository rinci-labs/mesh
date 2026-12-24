/**
 * bun run setup: puts the `mesh` command on this machine and adds the mesh to
 * the agent programs it finds. Run it again after an update.
 */
import { rmSync } from "node:fs";
import { delimiter, join } from "node:path";
import { $ } from "bun";
import { installPlugins } from "../src/setup";
import { Store } from "../src/store";

const root = join(import.meta.dir, "..");
// `bun run` puts the clone's own dependencies on the PATH, and omp is one of
// them, for its types. Only programs of this machine count.
process.env.PATH = (process.env.PATH ?? "").split(delimiter).filter((folder) => !folder.includes("node_modules")).join(delimiter);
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
  console.error(`Could not write ${command}. If "mesh relay" is running, stop it and try again.`);
  process.exit(1);
}
console.log(`mesh: ready, at ${command}`);
if (!Bun.which("mesh")) console.log(`Add ${folder} to your PATH to run it by name.`);

const ok = await installPlugins(root, console.log);
if (!new Store().currentLabel()) {
  console.log('\nNext, a room. To make one with its relay on this machine: mesh relay home --tunnel\nTo join one from another machine: mesh join home');
}
process.exit(ok ? 0 : 1);
