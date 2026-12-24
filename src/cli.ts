#!/usr/bin/env bun
import { hostname } from "node:os";
import { parseArgs } from "node:util";
import { MeshClient, type Peer } from "./client";
import { cleanName, cleanText } from "./guard";
import { serveMcp } from "./mcp";
import { fingerprint, folderKey, newInvite, openInvite, Store } from "./store";

const HELP = `mesh: live messages between AI agents on any machine

  mesh create LABEL --relay URL   make a room (create key: MESH_CREATE_KEY, or asked)
  mesh join LABEL                 join with an invite (asked, or on stdin)
  mesh invite [LABEL]             show the invite, to join from another machine
  mesh leave LABEL                forget a room on this machine
  mesh delete LABEL               delete a room for everyone (needs the create key)
  mesh rooms                      rooms this machine joined
  mesh exclude [FOLDER]           keep agents in a folder out; without FOLDER, list them
  mesh include FOLDER             undo that
  mesh peers [--json]             agents online now
  mesh trust                      review and approve devices
  mesh untrust FINGERPRINT        withdraw an approval
  mesh send NAME [TEXT] [--wait S]  message an agent yourself; text may come on stdin
  mesh mcp [--channel]            MCP server on stdio; --channel pushes into Claude Code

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

async function relayRequest(method: "POST" | "DELETE", invite: string): Promise<void> {
  const room = await openInvite(invite);
  const key = process.env.MESH_CREATE_KEY || (await ask("Create key of the relay:"));
  const response = await fetch(`${room.relay}/v1/rooms/${room.id}`, {
    method,
    headers: { authorization: `Bearer ${key}` },
    ...(method === "POST" ? { body: room.access } : {}),
  });
  if (response.ok) return;
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  throw new Error(`The relay refused: ${body?.error ?? `HTTP ${response.status}`}`);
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

const describe = (peer: Peer) => `${peer.name}  ${peer.kind}  ${peer.folder}  ${peer.fingerprint}`;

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
    const note = cleanName(prompt("Note for this device:", peers[0]!.kind) ?? "");
    store.update((config) => void (config.trusted[device] = note));
    console.log("Approved.");
  }
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      relay: { type: "string" },
      wait: { type: "string" },
      channel: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
      /** Keeps a tab opened just for this command readable. */
      pause: { type: "boolean", default: false },
    },
  });
  const [command, ...args] = positionals;

  switch (command) {
    case "create": {
      const label = need(args[0], "a label");
      if (store.config().rooms[label]) throw new Error(`"${label}" already exists here`);
      const invite = newInvite(need(values.relay, "--relay URL"));
      await relayRequest("POST", invite);
      store.update((config) => void (config.rooms[label] = invite));
      return console.log(`Created "${label}". Run "mesh invite ${label}" to add another machine.`);
    }
    case "join": {
      const label = need(args[0], "a label");
      if (store.config().rooms[label]) throw new Error(`"${label}" already exists here`);
      const invite = await ask("Invite:");
      await openInvite(invite);
      store.update((config) => void (config.rooms[label] = invite));
      return console.log(`Joined "${label}". This device: ${await fingerprint((await store.device()).pub)}`);
    }
    case "invite": {
      requirePerson("Showing an invite");
      console.error("Anyone with this invite can enter the room. Share it over a private channel.");
      return console.log(savedInvite(args[0]));
    }
    case "leave":
      savedInvite(need(args[0], "a label"));
      store.update((config) => void delete config.rooms[args[0]!]);
      return console.log("Left.");
    case "delete":
      await relayRequest("DELETE", savedInvite(need(args[0], "a label")));
      store.update((config) => void delete config.rooms[args[0]!]);
      return console.log("Deleted.");
    case "rooms": {
      console.log(`This device: ${await fingerprint((await store.device()).pub)}`);
      for (const [label, invite] of Object.entries(store.config().rooms)) console.log(`${label}  ${(await openInvite(invite)).relay}`);
      return;
    }
    case "peers":
      return withClient(async (client) => {
        const peers = client.peers();
        if (values.json) {
          return console.log(JSON.stringify(peers.map((peer) => ({ ...peer, approved: client.isTrusted(peer) }))));
        }
        console.log(peers.length === 0 ? "No agent is online." : peers
          .map((peer) => describe(peer) + (client.isTrusted(peer) ? "" : "  (unapproved)")).join("\n"));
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
      try {
        await trust();
      } catch (error) {
        if (!values.pause) throw error;
        console.error(error instanceof Error ? error.message : error);
      }
      if (values.pause) prompt("\nPress Enter to close.");
      return;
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
        if (result.reply) console.log(`\n${result.reply.from.name}:\n${cleanText(result.reply.text)}`);
        else if (waitMs > 0) console.log("No reply in time.");
      });
    }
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
  // Awaited here, or Bun exits with success while stdin is still being read.
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
