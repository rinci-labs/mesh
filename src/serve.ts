/**
 * The relay on your own machine, for one room. It listens on the loopback
 * address, for a tunnel to make reachable, or on one network you name, such as
 * a VPN. Never on all of them. Nothing is written to disk, and unlike the
 * Cloudflare relay it has no way to make or delete rooms over the network.
 */
import { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type { ServerWebSocket, Subprocess } from "bun";
import { authenticate, refuse, RoomCore } from "../relay/room";
import { LIMITS, sha256, type SealedMeta } from "./protocol";
import { isPrivateAddress, type RoomKeys } from "./store";

interface Connection {
  id: string;
  meta: SealedMeta;
}

export interface LocalRelay {
  address: string;
  stop(): Promise<void>;
  /** Tells everyone that the room is over. */
  end(): void;
}

export interface Network {
  name: string;
  address: string;
}

/** The private networks this machine is on: VPNs, home, office. */
export function privateNetworks(): Network[] {
  return Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
    (addresses ?? [])
      .filter(({ family, internal, address }) => family === "IPv4" && !internal && isPrivateAddress(address))
      .map(({ address }) => ({ name, address })));
}

/** By name, such as "tailscale", or by address. Never guesses: a wrong network can be somebody else's. */
export function findNetwork(wanted: string, networks = privateNetworks()): Network {
  const name = wanted.toLowerCase();
  let matches = networks.filter((network) => network.name.toLowerCase() === name || network.address === wanted);
  // Linux numbers them: tailscale0, wg0.
  if (!matches.length) matches = networks.filter((network) => network.name.toLowerCase().replace(/\d+$/, "") === name);
  if (matches.length === 1) return matches[0]!;
  const list = networks.map(({ name, address }) => `  ${address}  ${name}`).join("\n");
  throw new Error(
    `${matches.length ? `"${wanted}" has several addresses. Use one of them` : `This machine is not on a network called "${wanted}"`}.\n` +
    (list ? `Networks here, by address and name:\n${list}` : "It is not on a private network or VPN now. Is the VPN connected?"),
  );
}

export async function serveRoom(
  room: Pick<RoomKeys, "id" | "access">,
  port: number,
  hostname = "127.0.0.1",
): Promise<LocalRelay> {
  const database = new Database(":memory:");
  const sockets = new Set<ServerWebSocket<Connection>>();
  const core = new RoomCore<ServerWebSocket<Connection>>({
    sql: <Row>(query: string, ...args: (string | number)[]) => database.query(query).all(...args) as Row[],
    sockets: () => [...sockets].map((socket) => [socket, socket.data.id] as const),
  });
  core.createTables();
  const digest = await sha256(room.access);

  const server = Bun.serve<Connection>({
    hostname,
    port,
    async fetch(request, server) {
      const { pathname } = new URL(request.url);
      if (pathname === "/health") return Response.json({ ok: true });
      if (request.headers.has("origin")) return refuse(403, "Browser requests are not accepted");
      if (request.method !== "GET") return refuse(405, "Method not allowed");
      // The same answer for another room's path as for a wrong token.
      const peer = await authenticate(request, room.id, pathname === `/v2/rooms/${room.id}` ? digest : undefined);
      if (peer instanceof Response) return peer;
      const full = core.admit(peer.id, peer.ts);
      if (full) return refuse(503, full);
      return server.upgrade(request, { data: peer }) ? undefined : refuse(400, "Upgrade failed");
    },
    websocket: {
      maxPayloadLength: LIMITS.frameBytes,
      idleTimeout: 120,
      open(socket) {
        sockets.add(socket);
        core.joined(socket, socket.data.id, socket.data.meta);
      },
      message(socket, data) {
        if (data === "ping") socket.send("pong");
        else core.message(socket, socket.data.id, data);
      },
      close(socket) {
        sockets.delete(socket);
        core.left(socket, socket.data.id);
      },
    },
  });
  const sweep = setInterval(() => core.sweep(), 3600_000);

  return {
    address: `http://${hostname}:${server.port}`,
    end: () => core.end("room deleted"),
    async stop() {
      clearInterval(sweep);
      // Not core.end(): the room is not over, agents reconnect when it is back.
      await server.stop(true);
      database.close();
    },
  };
}

export interface Tunnel {
  address: string;
  /** Resolves when cloudflared ends. */
  ended: Promise<number>;
  stop(): void;
}

/** A Cloudflare quick tunnel: no account needed, a new address every time. */
export async function openTunnel(local: string, folder: string): Promise<Tunnel> {
  const program = Bun.which("cloudflared");
  if (!program) {
    throw new Error(
      "cloudflared is not installed: https://developers.cloudflare.com/tunnel/downloads/\n" +
      "Without it: leave out --tunnel for agents on this machine only, use --on NETWORK for a VPN or local network, or --url for a tunnel of your own.",
    );
  }
  // An empty config and no TUNNEL_* variables: your own tunnels must not be picked up.
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const config = join(folder, "quick-tunnel.yml");
  writeFileSync(config, "{}\n", { mode: 0o600 });
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("TUNNEL_")));
  const child: Subprocess<"ignore", "ignore", "pipe"> = Bun.spawn(
    [program, "tunnel", "--no-autoupdate", "--config", config, "--url", local],
    { env, stdin: "ignore", stdout: "ignore", stderr: "pipe" },
  );
  const found = Promise.withResolvers<string>();
  found.promise.catch(() => {});
  void (async () => {
    let log = "";
    const decoder = new TextDecoder();
    // Read to the end: a full pipe would block cloudflared.
    for await (const chunk of child.stderr) {
      if (log === "found") continue;
      log = (log + decoder.decode(chunk, { stream: true })).slice(-20_000);
      const address = log.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com(?=\s)/)?.[0];
      if (!address || address === "https://api.trycloudflare.com") continue;
      found.resolve(address);
      log = "found";
    }
    found.reject(new Error(`cloudflared ended without a tunnel:\n${log.trim().split("\n").slice(-3).join("\n")}`));
  })();
  const timeout = setTimeout(() => found.reject(new Error("cloudflared gave no address within 30 seconds")), 30_000);
  try {
    const address = await found.promise;
    await reachable(address);
    return { address, ended: child.exited, stop: () => child.kill() };
  } catch (error) {
    child.kill();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

/** Waits until the address answers as a relay; new tunnels take a few seconds. */
export async function reachable(address: string, withinMs = 60_000): Promise<void> {
  const end = Date.now() + withinMs;
  while (Date.now() < end) {
    const answer = await fetch(`${address}/health`, { signal: AbortSignal.timeout(5_000), redirect: "error" })
      .then((response) => (response.ok ? (response.json() as Promise<{ ok?: boolean }>) : null))
      .catch(() => null);
    if (answer?.ok === true) return;
    await Bun.sleep(1_000);
  }
  throw new Error(`${address} does not reach this relay`);
}
