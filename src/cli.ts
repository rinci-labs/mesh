#!/usr/bin/env bun
import { hostname } from "node:os";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { hasAgent, MeshClient, type Peer } from "./client";
import { cleanName, cleanText } from "./guard";
import { GUIDE, guideText } from "./guide";
import { attach } from "./attach";
import { PEER_PATTERN } from "./protocol";
import { installKeeper, keep } from "./keeper";
import { signedIn } from "./places";
import { setUpServer } from "./server";
import { serveMcp } from "./mcp";
import { checkPrograms, connectPrograms, startable, startScript } from "./setup";
import { claudeSessionFile, sharedText, Shelf, shortId } from "./share";
import { findNetwork, openTunnel, reachable, serveRoom, type Tunnel } from "./serve";
import { fingerprint, folderKey, newInvite, normalizeRelay, openInvite, readInvite, refuseProjectSettings, Store } from "./store";
import { update } from "./update";
import { watch } from "./watch";

const HELP = `mesh: live messages between AI agents on any machine

  mesh guide                      how to use it, step by step
  mesh doctor                     check the setup and say what is missing
  mesh update                     install the newest mesh from npm and connect the programs to it

Rooms
  mesh relay LABEL --tunnel       run a room's relay on this machine, through a Cloudflare
                                  quick tunnel
             --on NETWORK         instead of a tunnel: on a VPN or local network, by name
                                  or address, such as --on tailscale
             --url URL            instead: behind a tunnel of your own
             --port N             the port to listen on (7480)
  mesh create LABEL --relay URL   make a room on a relay (create key: MESH_CREATE_KEY, or asked)
  mesh join LABEL                 join with an invite (asked, or on stdin); again if it moved
  mesh use LABEL                  the room new agents join
  mesh invite [LABEL]             show the invite, to join from another machine
  mesh leave LABEL                forget a room on this machine
  mesh delete LABEL               delete a room for everyone (needs the create key)
  mesh rooms                      rooms this machine joined

Agents
  mesh exclude [FOLDER]           keep agents in a folder out; without FOLDER, list them
  mesh include FOLDER             undo that
  mesh peers [--json]             agents online now
  mesh starts on|off              whether your approved devices may start agents here
  mesh chats on|off               whether panels on your approved devices may show the chats and
                                  tasks of agents on this machine, and switch their model;
                                  panels here always may
  mesh watch                      the mesh as JSON lines, for a panel such as the one in Tern
  mesh agents                     what can start an agent in the mesh here, as JSON, for a panel
  mesh trust                      review and approve devices
  mesh untrust FINGERPRINT        withdraw an approval
  mesh send NAME [TEXT] [--wait S]  message an agent yourself; text may come on stdin
  mesh mcp [--channel]            MCP server on stdio, for any other program;
                                  --channel pushes into Claude Code

Shared sessions (in an agent: /mesh share in omp, /mesh:share in Claude Code)
  mesh share SESSION              share a session: a Claude Code session id, or a session file
  mesh unshare SESSION            stop; also takes the id from the list
  mesh sessions [ID] [--page N]   list them, or read one
  mesh server                     set up this Linux machine for agents from your other devices
  mesh keep [--install]           keep copies on this machine, also with no agent open;
                                  --install makes it a service (Linux)

MESH_ROOM picks a room by label, MESH_NAME names this agent, MESH_HOME moves the config folder.`;

const store = new Store();

function need(value: string | undefined, what: string): string {
  if (!value) throw new Error(`Missing ${what}. See: mesh help`);
  return value;
}

/** For what does not belong in arguments, which land in shell history and process lists. */
async function ask(question: string): Promise<string> {
  if (!process.stdin.isTTY) return (await Bun.stdin.text()).trim();
  return (prompt(question) ?? "").trim();
}

function requirePerson(what: string): void {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error(`${what} needs a person at a terminal`);
}

function savedInvite(label?: string): string {
  const invite = store.invite(label);
  if (!invite) throw new Error(label ? `No room called "${label}" here` : "No room joined yet. Run: mesh join LABEL");
  return invite;
}

function forget(label: string): void {
  store.update((config) => {
    delete config.rooms[label];
    config.hosted = config.hosted.filter((entry) => entry !== label);
    if (config.current === label) delete config.current;
  });
}

/** The relay's own words are not shown: an agent may be reading. */
const RELAY_REFUSALS: Record<number, string> = {
  401: "wrong create key",
  404: "no relay for this version of the mesh there",
  409: "the room exists already",
  410: "this mesh is out of date: update it",
  429: "too many requests; wait a minute",
};

async function relayRequest(method: "POST" | "DELETE", invite: string): Promise<void> {
  const room = await openInvite(invite);
  const { protocol, hostname: host } = new URL(room.relay);
  if (protocol !== "https:" && host !== "localhost" && host !== "127.0.0.1") {
    throw new Error("A create key is only sent over https://. A relay started with `mesh relay` needs none.");
  }
  // The key goes to the relay the invite names, so say which. Only "create",
  // where you typed the address yourself, takes it without asking.
  const key = (method === "POST" && process.env.MESH_CREATE_KEY) || (await ask(`Create key of ${room.relay}:`));
  const response = await fetch(`${room.relay}/v2/rooms/${room.id}`, {
    method,
    headers: { authorization: `Bearer ${key}` },
    redirect: "error",
    ...(method === "POST" ? { body: room.access } : {}),
  });
  if (response.ok) return;
  throw new Error(`The relay refused: ${RELAY_REFUSALS[response.status] ?? `HTTP ${response.status}`}`);
}

async function withClient<T>(use: (client: MeshClient) => Promise<T>): Promise<T> {
  const [room, device] = await Promise.all([openInvite(savedInvite()), store.device()]);
  const ready = Promise.withResolvers<void>();
  const client = new MeshClient({
    room,
    device,
    name: process.env.MESH_NAME || `cli-${hostname()}`,
    kind: "cli",
    folder: "terminal",
    isTrusted: (pub) => pub in store.config().trusted,
    onMessage: () => {},
    onStatus(status, reason) {
      if (status === "online") ready.resolve();
      if (status === "offline") ready.reject(new Error(`Could not connect: ${reason ?? "unknown reason"}`));
    },
  });
  client.start();
  try {
    await ready.promise;
    return await use(client);
  } finally {
    ready.promise.catch(() => {});
    client.stop();
  }
}

/** Runs this machine's relay for a room until it is stopped. */
async function relay(label: string, options: { tunnel: boolean; url?: string; on?: string; port: number }): Promise<void> {
  if ([options.tunnel, options.url, options.on].filter(Boolean).length > 1) throw new Error("Use one of --tunnel, --on and --url");
  const { rooms, hosted } = store.config();
  const existing = rooms[label];
  if (existing && !hosted.includes(label)) throw new Error(`"${label}" is a room on another relay. Pick a new label.`);

  const own = options.url && normalizeRelay(options.url);
  const network = options.on ? findNetwork(options.on) : undefined;
  const { secret } = readInvite(existing ?? newInvite("http://127.0.0.1"));
  const stopped = Promise.withResolvers<string>();
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => stopped.resolve("Stopped."));

  const server = await serveRoom(await openInvite(newInvite("http://127.0.0.1", secret)), options.port, network?.address).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "EADDRINUSE") {
      throw new Error(`Port ${options.port} is in use. Is this relay already running? If not, pick another with --port.`);
    }
    throw error;
  });
  let tunnel: Tunnel | undefined;
  let watch: NodeJS.Timeout | undefined;
  try {
    if (options.tunnel) {
      console.log("Opening a tunnel. This can take up to a minute.");
      tunnel = await openTunnel(server.address, store.dir);
      void tunnel.ended.then(() => stopped.resolve("The tunnel closed. Start this again for a new address."));
    } else if (own) {
      await reachable(own);
    }
    const address = tunnel?.address ?? own ?? server.address;
    const moved = existing !== undefined && readInvite(existing).relay !== address;
    store.update((config) => {
      config.rooms[label] = newInvite(address, secret);
      if (!config.hosted.includes(label)) config.hosted.push(label);
    });
    console.log(`The relay for "${label}" runs at ${address}. Keep this open; Ctrl+C stops it.`);
    if (store.currentLabel() !== label) console.log(`New agents here still join "${store.currentLabel()}". To change that: mesh use ${label}`);
    if (!network && address === server.address) {
      console.log("Only this machine can reach it. For other machines, add --tunnel, --on or --url.");
    } else {
      if (network) console.log(`Machines on "${network.name}" can reach it. If one cannot, allow port ${options.port} in this machine's firewall.`);
      console.log(moved
        ? `The address changed. On your other machines run "mesh join ${label}" again, with the invite from "mesh invite ${label}".`
        : `To add another machine: "mesh invite ${label}" here, "mesh join ${label}" there.`);
    }
    // `mesh delete` runs in another process, and the invite must stop working then.
    watch = setInterval(() => {
      const invite = store.invite(label);
      if (invite && readInvite(invite).secret === secret) return;
      clearInterval(watch);
      server.end();
      setTimeout(() => stopped.resolve(`The room "${label}" was deleted, so its relay stopped.`), 500);
    }, 1_000);
    console.log(await stopped.promise);
  } finally {
    clearInterval(watch);
    tunnel?.stop();
    await server.stop();
  }
}

/** Says what works and what to do about the rest. */
async function doctor(): Promise<boolean> {
  let healthy = true;
  const report = (ok: boolean, text: string) => {
    healthy &&= ok;
    console.log(`${ok ? "ok  " : "FIX "} ${text}`);
  };
  const label = store.currentLabel();
  if (!label || !store.invite(label)) {
    report(false, label ? `No room called "${label}" here. See: mesh rooms` : "No room yet. Make one: mesh relay home --tunnel. Or join one: mesh join LABEL");
  } else {
    const started = performance.now();
    await withClient(async (client) => {
      report(true, `Room "${label}": connected in ${Math.round(performance.now() - started)} ms`);
      const waiting = new Set(client.peers().filter((peer) => !client.isTrusted(peer)).map((peer) => peer.device)).size;
      report(true, `Agents online: ${client.peers().length}`);
      if (waiting > 0) report(false, `${waiting} device(s) wait for approval: mesh trust`);
    }).catch((error: unknown) => {
      const hint = store.config().hosted.includes(label) ? ` Is it running? Start it with the option you used before: mesh relay ${label} --tunnel, --on or --url` : "";
      report(false, `Room "${label}": ${error instanceof Error ? error.message : error}.${hint}`);
    });
  }
  if (store.isExcluded(process.cwd())) report(true, "This folder is excluded: agents started here do not join");
  for (const { name, state } of await checkPrograms()) {
    if (state === "missing") console.log(`-    ${name}: not on this machine`);
    else report(state === "ready", state === "ready" ? `${name}: plugin installed` : `${name}: plugin missing. Run "rinci-mesh", or "bun run setup" in a clone of the mesh`);
  }
  if (store.config().starts) {
    const { how } = await signedIn();
    report(true, "Approved devices can start agents here");
    report(how !== "", how ? `git: signed in with ${how}` : "git: not signed in, so agents started from other devices get public repositories only. Run: gh auth login");
  }
  return healthy;
}

const describe = (peer: Peer) => `${peer.name}  ${peer.kind}  ${peer.folder}  ${peer.fingerprint}`;

/** A Claude Code session id, or the path of a session file. */
const sessionFile = (session: string) => (/\.jsonl$/.test(session) ? resolve(session) : claudeSessionFile(session));

async function trust(): Promise<void> {
  // Approving a device lets its agents talk to yours. An agent must not be
  // able to do that by itself from its shell tool.
  requirePerson("Approving a device");
  console.log(`This device: ${await fingerprint((await store.device()).pub)}`);
  const devices = await withClient(async (client) =>
    Map.groupBy(client.peers().filter((peer) => !client.isTrusted(peer)), (peer) => peer.device));
  if (devices.size === 0) return console.log("No unapproved device is online.");
  for (const [device, peers] of devices) {
    console.log(`\nUnapproved device ${peers[0]!.fingerprint}\n${peers.map((peer) => `  ${describe(peer)}`).join("\n")}`);
    console.log("Compare the fingerprint with `mesh trust` or `mesh rooms` on that machine.");
    if (!confirm("Let its agents message agents on this machine?")) continue;
    // No default: whatever the other device calls itself is its own choice.
    const note = prompt("Your name for this device, such as laptop:")?.trim();
    store.update((config) => void (config.trusted[device] = note ? cleanName(note) : ""));
    console.log("Approved.");
  }
}

const options = {
  relay: { type: "string" },
  tunnel: { type: "boolean", default: false },
  url: { type: "string" },
  on: { type: "string" },
  port: { type: "string", default: "7480" },
  wait: { type: "string" },
  channel: { type: "boolean", default: false },
  json: { type: "boolean", default: false },
  as: { type: "string" },
  install: { type: "boolean", default: false },
  page: { type: "string" },
  /** Keeps a tab opened just for this command readable. */
  pause: { type: "boolean", default: false },
  help: { type: "boolean", short: "h", default: false },
} as const;

/** An option it does not know is a mistake to point out, not to crash on. */
function readOptions() {
  try {
    return parseArgs({ allowPositionals: true, options });
  } catch (error) {
    console.error(`${error instanceof Error ? error.message.split(". ")[0] : error}. See: mesh help`);
    process.exit(1);
  }
}

const { positionals, values } = readOptions();
const [command, ...args] = values.help ? ["help"] : positionals;

async function main(): Promise<void> {
  switch (command) {
    case "doctor":
      if (!(await doctor())) process.exitCode = 1;
      return;
    case "relay": {
      const port = Number(values.port);
      if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("--port takes a number from 1 to 65535");
      // Opened by a click: any link can do that, so say first what it does.
      if (values.pause && !confirm(`Run the room "${need(args[0], "a label")}" on this machine${values.tunnel ? ", and make it reachable through a Cloudflare tunnel" : ""}?`)) return;
      return relay(need(args[0], "a label"), { tunnel: values.tunnel, url: values.url, on: values.on, port });
    }
    case "use": {
      const label = need(args[0], "a label");
      savedInvite(label);
      store.update((config) => void (config.current = label));
      return console.log(`New agents join "${label}". Restart the ones already running.`);
    }
    case "create": {
      const label = need(args[0], "a label");
      if (store.config().rooms[label]) throw new Error(`"${label}" already exists here`);
      const invite = newInvite(need(values.relay, "--relay URL"));
      await relayRequest("POST", invite);
      store.update((config) => void (config.rooms[label] = invite));
      return console.log(`Created "${label}". Run "mesh invite ${label}" to add another machine.`);
    }
    case "join": {
      const typed = args[0] ?? (process.stdin.isTTY ? prompt("Name of the room, as on the other device:", "home")?.trim() : undefined);
      const label = need(typed, "a label");
      const { rooms, hosted } = store.config();
      const existing = rooms[label];
      if (hosted.includes(label)) throw new Error(`"${label}" has its relay on this machine. Start it with the option you used before: mesh relay ${label} --tunnel, --on or --url`);
      const invite = await ask("Invite:");
      const { relay: address, secret } = readInvite(invite);
      if (existing && readInvite(existing).secret !== secret) {
        throw new Error(`"${label}" is a different room here. Pick another label, or run: mesh leave ${label}`);
      }
      store.update((config) => void (config.rooms[label] = invite));
      if (existing) return console.log(`"${label}" is now at ${address}. Running agents follow by themselves.`);
      console.log(`Joined "${label}". This device: ${await fingerprint((await store.device()).pub)}`);
      if (store.currentLabel() !== label) console.log(`New agents here still join "${store.currentLabel()}". To change that: mesh use ${label}`);
      return;
    }
    case "invite": {
      requirePerson("Showing an invite");
      const invite = savedInvite(args[0]);
      const label = args[0] ?? store.currentLabel();
      console.error(`Add a device to "${label}"

  1. Install the mesh there: https://mesh.rin.ci
  2. Choose "Join with an invite" in its Agents panel, or run: mesh join ${label}
     Paste this invite when asked. Treat it like a password.
`);
      console.log(invite);
      return console.error(`
  3. Open an agent on both devices. Then approve each other: "Approve devices"
     in the panel, or \`mesh trust\`, here and there.`);
    }
    case "leave": {
      const label = need(args[0], "a label");
      savedInvite(label);
      const hosted = store.config().hosted.includes(label);
      forget(label);
      return console.log(hosted ? "Left. Its relay on this machine stops, if it was running." : "Left.");
    }
    case "delete":
      // A relay on this machine sees that the room is gone, and ends it.
      if (!store.config().hosted.includes(need(args[0], "a label"))) await relayRequest("DELETE", savedInvite(args[0]));
      forget(args[0]!);
      return console.log("Deleted.");
    case "rooms": {
      console.log(`This device: ${await fingerprint((await store.device()).pub)}`);
      for (const [label, invite] of Object.entries(store.config().rooms)) console.log(`${label === store.currentLabel() ? "*" : " "} ${label}  ${readInvite(invite).relay}`);
      return;
    }
    case "peers":
      return withClient(async (client) => {
        const peers = client.peers().filter((peer) => !values.json || hasAgent(peer));
        if (values.json) {
          return console.log(JSON.stringify(peers.map((peer) => (client.isTrusted(peer)
            ? { ...peer, note: store.config().trusted[peer.device] ?? "", approved: true }
            : { id: peer.id, fingerprint: peer.fingerprint, approved: false }))));
        }
        // An agent may read this, and a stranger chose its own name.
        console.log(peers.length === 0 ? "No agent is online." : peers
          .map((peer) => (client.isTrusted(peer) ? describe(peer) : `(unapproved device)  ${peer.fingerprint}`)).join("\n"));
      });
    case "exclude": {
      if (!args[0]) return console.log(store.config().excluded.join("\n") || "No folder is excluded.");
      const key = folderKey(args[0]);
      store.update((config) => void (config.excluded = [...new Set([...config.excluded, key])]));
      return console.log(`Agents started in ${key} no longer join. Sessions already running stay until they restart.`);
    }
    case "include": {
      const key = folderKey(need(args[0], "a folder"));
      if (!store.config().excluded.includes(key)) throw new Error("That folder is not on the list. See: mesh exclude");
      store.update((config) => void (config.excluded = config.excluded.filter((entry) => entry !== key)));
      return console.log("Agents started there join again.");
    }
    case "trust":
      return trust();
    case "untrust": {
      const wanted = need(args[0], "a fingerprint");
      for (const device of Object.keys(store.config().trusted)) {
        if ((await fingerprint(device)) !== wanted) continue;
        store.update((config) => void delete config.trusted[device]);
        return console.log("Removed.");
      }
      throw new Error("That device is not approved here");
    }
    case "send": {
      const waitMs = Number(values.wait ?? 0) * 1000;
      if (!Number.isFinite(waitMs) || waitMs < 0) throw new Error("--wait takes seconds");
      const target = need(args[0], "a name");
      const text = args.length > 1 ? args.slice(1).join(" ") : await ask("Message:");
      return withClient(async (client) => {
        const result = await client.send(target, text, { waitMs });
        console.log(result.state === "delivered" ? "Delivered to the agent's program." : "Queued at the relay.");
        if (result.reply) console.log(`\n${result.reply.from.name}${result.reply.replyTo ? "" : " (does not say what it answers)"}:\n${cleanText(result.reply.text)}`);
        else if (waitMs > 0) console.log("No reply in time.");
      });
    }
    case "share": {
      const shelf = new Shelf(store, await store.device());
      return console.log(sharedText(await shelf.share(sessionFile(need(args[0], "a session")))));
    }
    case "unshare": {
      const shelf = new Shelf(store, await store.device());
      const session = need(args[0], "a session");
      const key = /^(?:[\w-]{43}\.)?[a-f0-9]{4,16}$/.test(session) ? shelf.find(session).key : await shelf.keyOf(sessionFile(session));
      if (!(key in store.config().shared)) throw new Error("This device does not share that session");
      await shelf.unshare(key);
      return console.log(`No longer shared: ${shortId(key)}. Your other devices drop it when they are online.`);
    }
    case "sessions": {
      const shelf = new Shelf(store, await store.device());
      const page = values.page === undefined ? undefined : Number(values.page);
      if (page !== undefined && !Number.isInteger(page)) throw new Error("--page takes a number");
      return console.log(args[0] ? await shelf.show(args[0], page) : await shelf.list());
    }
    case "attach":
      // Opened by the panel, for a message to that agent.
      requirePerson("Adding an image");
      if (!PEER_PATTERN.test(args[0] ?? "")) throw new Error("The panel opens this, for an agent it has open");
      return attach(store, args[0]!);
    case "server":
      requirePerson("Setting up a server");
      if (!store.currentLabel()) throw new Error("Join a room first. On a device that is in one: mesh invite. Then here: mesh join home");
      return setUpServer(store);
    case "keep":
      savedInvite();
      return values.install ? console.log(installKeeper()) : keep();
    case "starts": {
      if (args[0] !== "on" && args[0] !== "off") return console.log(`Approved devices ${store.config().starts ? "can" : "cannot"} start agents here.`);
      // An agent here must not open this machine to others.
      requirePerson("Changing who can start agents here");
      if (values.pause && args[0] === "on" && !confirm("Let all devices you approved start omp and Claude Code here, with your accounts, in any folder here that is not hidden or kept out of the mesh? They can also look through the names of those folders.")) return;
      store.update((config) => void (config.starts = args[0] === "on"));
      return console.log(args[0] === "on"
        ? "Panels on your approved devices can now start agents here, and clone repositories for them. This needs `mesh keep` or an open panel on this machine." : "Only this machine starts agents here.");
    }
    case "chats": {
      if (args[0] !== "on" && args[0] !== "off") return console.log(`Chats of agents here are ${store.config().chats ? "open to approved devices" : "shown on this machine only"}.`);
      // It opens every chat here to other devices, so an agent must not do it.
      requirePerson("Changing who can read chats");
      // Opened by a click, so say first what it does.
      if (values.pause && args[0] === "on" && !confirm("Let all devices you approved read the chats and tasks of agents here, and switch their model?")) return;
      store.update((config) => void (config.chats = args[0] === "on"));
      return console.log(args[0] === "on" ? "Panels on your approved devices can now show the chats and tasks of agents here, and switch their model." : "Only panels on this machine show the chats of agents here, and switch their model.");
    }
    case "watch":
      // A panel offers to make or join a room then.
      if (!store.invite(store.currentLabel())) return console.log(JSON.stringify({ setup: true }));
      return watch(store, savedInvite());
    case "guide":
      return console.log(values.json ? JSON.stringify(GUIDE) : guideText());
    case "update":
      // A link in a terminal can open this tab too.
      if (values.pause && !confirm("Install the newest mesh from npm and connect omp, Claude Code and Tern to it again?")) return;
      if (!(await update(console.log))) process.exitCode = 1;
      return;
    case "setup":
      if (values.pause && !confirm("Add the mesh to omp, Claude Code and Tern on this machine?")) return;
      if (!(await connectPrograms(console.log))) process.exitCode = 1;
      return;
    case "agents":
      return console.log(JSON.stringify(startable()));
    case "start": // Made by "agents".
      process.exitCode = await startScript(need(args[0], "a program"), args.slice(1), values.as);
      return;
    case "mcp":
      return serveMcp({ channel: values.channel });
    case undefined:
    case "help":
      return console.log(HELP);
    default:
      throw new Error(`Unknown command "${command}". See: mesh help`);
  }
}

try {
  refuseProjectSettings([process.cwd()]);
  // Awaited here, or Bun exits with success while stdin is still being read.
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
// A tab opened for this command alone would close before anyone read it.
if (values.pause && process.stdin.isTTY) prompt("\nPress Enter to close.");
// Something still open must not keep a failed command around.
if (process.exitCode) process.exit();
