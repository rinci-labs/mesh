/** `mesh keep`: holds copies of shared sessions on a machine that is always on. */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { KEEPER } from "./client";
import { StartHost } from "./places";
import { MeshSession, NOT_JOINED } from "./session";
import { Store } from "./store";

const UNIT = "mesh-keep.service";
const unitFile = () => join(homedir(), ".config/systemd/user", UNIT);
/** After this long without a connection, end: a service starts it again with the current settings. */
const GIVE_UP_MS = 10 * 60_000;

export async function keep(): Promise<never> {
  const store = new Store();
  const host = new StartHost(store, async (to, data) => session?.client.share(to.id, data));
  const session = await MeshSession.open({
    kind: KEEPER, cwd: homedir(), deliver: () => true, notify: (text) => console.error(text), store,
    starts: (from, data, sentAt) => host.receive(from, data, sentAt),
  });
  if (!session) throw new Error(NOT_JOINED);
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      session.stop();
      process.exit(0);
    });
  }
  console.log("Keeping copies of shared sessions. Ctrl+C stops it.");
  for (let online = Date.now(); Date.now() - online < GIVE_UP_MS; await Bun.sleep(5_000)) {
    if (session.client.status === "online") online = Date.now();
  }
  throw new Error(`No connection for 10 minutes${session.client.reason ? `: ${session.client.reason}` : ""}`);
}

function systemctl(...args: string[]): void {
  const { exitCode, stderr } = Bun.spawnSync(["systemctl", "--user", ...args], { stderr: "pipe" });
  if (exitCode !== 0) throw new Error(`systemctl ${args.join(" ")} failed: ${stderr.toString().trim()}`);
}

/** Runs it as a service of this user, from boot on. */
export function installKeeper(): string {
  if (process.platform !== "linux" || !Bun.which("systemctl")) {
    throw new Error("--install needs Linux with systemd. Elsewhere, have your system run `mesh keep` when you sign in.");
  }
  if (basename(process.execPath) !== "mesh") throw new Error("Run `rinci-mesh` first, or `bun run setup` in a clone, then this with the installed `mesh`.");
  const settings = ["MESH_HOME", "MESH_ROOM"].filter((name) => process.env[name])
    .map((name) => `Environment=${JSON.stringify(`${name}=${process.env[name]!.replaceAll("%", "%%")}`)}\n`).join("");
  mkdirSync(dirname(unitFile()), { recursive: true });
  writeFileSync(unitFile(), `[Unit]
Description=Rinci Mesh: copies of shared sessions

[Service]
ExecStart="${process.execPath}" keep
${settings}Restart=always
RestartSec=10

[Install]
WantedBy=default.target
`);
  systemctl("daemon-reload");
  systemctl("enable", UNIT);
  systemctl("restart", UNIT);
  const lingers = Bun.spawnSync(["loginctl", "enable-linger", userInfo().username]).exitCode === 0;
  return lingers
    ? "Installed. It runs now and from every boot on."
    : `Installed. It runs while you are signed in. To have it run from boot on: sudo loginctl enable-linger ${userInfo().username}`;
}

/** After an update, so that the service does not go on with the old version. */
export function restartKeeper(): boolean {
  if (process.platform !== "linux" || !existsSync(unitFile())) return false;
  systemctl("restart", UNIT);
  return true;
}
