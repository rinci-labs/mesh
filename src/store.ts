/** Invites, room keys, this device's key and the local config files. */
import {
  chmodSync, closeSync, existsSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync,
  statSync, writeFileSync,
} from "node:fs";
import type { webcrypto } from "node:crypto";
import { homedir, userInfo } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import type { Look } from "./look";
import { fromBase64Url, KEY_PATTERN, sha256, toBase64Url, utf8, type Bytes } from "./protocol";

export interface RoomKeys {
  relay: string;
  /** Public name of the room at the relay. */
  id: string;
  /** Proves membership to the relay. */
  access: string;
  /** Encrypts presence: names, folders and session keys. Never sent anywhere. */
  box: CryptoKey;
  /** Mixed into the key of every pair of sessions. Never sent anywhere. */
  salt: Bytes;
}

export interface Device {
  pub: string;
  key: CryptoKey;
}

const LOOKS_MAX = 300;
const PLACES_MAX = 30;

/** Until the user says otherwise. */
function accountName(): string {
  try {
    return userInfo().username;
  } catch {
    return ""; // An account without an entry, as in some containers.
  }
}

export interface Config {
  /** Label to invite. */
  rooms: Record<string, string>;
  /** The room new agents join. Without it, the first one. */
  current?: string;
  /** Labels of rooms whose relay runs on this machine. */
  hosted: string[];
  /** Device public keys whose messages may reach agents here, with a note. */
  trusted: Record<string, string>;
  /** Folders whose agents never join, with everything below them. */
  excluded: string[];
  /** Sessions the user shares, by record key: the session file, and the folders it worked in. */
  shared: Record<string, { file: string; folders: string[] }>;
  /** Whether panels on approved devices may show the chats of agents here. Panels here always do. */
  chats: boolean;
  /** Whether approved devices may start agents here. */
  starts: boolean;
  /** Repositories agents worked in here, the last one first. */
  places: string[];
  /** Names, animals and colors the user gave agents, by session. The newest last. */
  looks: Record<string, Look>;
  /** What agents call the user who writes in a panel here. */
  user: string;
}

/** One spelling per folder: absolute, links resolved, case folded on Windows. */
export function folderKey(path: string): string {
  const absolute = resolve(path);
  const real = existsSync(absolute) ? realpathSync.native(absolute) : absolute;
  return process.platform === "win32" ? real.toLowerCase() : real;
}

/** This machine, a home or office network, or a VPN. Never an address on the internet. */
export function isPrivateAddress(host: string): boolean {
  const v6 = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (v6.includes(":")) return v6 === "::1" || /^f[cd][0-9a-f]{2}:/.test(v6);
  const match = host.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (!match) return false;
  const [a, b] = [Number(match[1]), Number(match[2])];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31)
    || (a === 100 && b >= 64 && b <= 127); // Tailscale and other mesh VPNs
}

/**
 * Over the internet the relay must use TLS. On a private network or a VPN
 * plain HTTP will do: messages are encrypted either way, and no secret is sent
 * to connect. Names do not count, since anyone can point one anywhere.
 */
export function normalizeRelay(input: string): string {
  const url = new URL(input.includes("://") ? input : `https://${input}`);
  const nearby = url.hostname === "localhost" || isPrivateAddress(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && nearby)) {
    throw new Error("The relay address must start with https://, or be http:// with a private or VPN address");
  }
  return url.origin;
}

export function newInvite(relay: string, secret = toBase64Url(crypto.getRandomValues(new Uint8Array(32)))): string {
  return `mesh1.${toBase64Url(utf8(normalizeRelay(relay)))}.${secret}`;
}

export function readInvite(invite: string): { relay: string; secret: string } {
  const [version, relay, secret, extra] = invite.trim().split(".");
  if (version !== "mesh1" || !relay || !secret || extra !== undefined || !KEY_PATTERN.test(secret)) {
    throw new Error("That is not a mesh invite");
  }
  return { relay: normalizeRelay(new TextDecoder().decode(fromBase64Url(relay))), secret };
}

/** Everything a member needs comes from the invite's 256-bit secret. */
export async function openInvite(invite: string): Promise<RoomKeys> {
  const { relay, secret } = readInvite(invite);
  const root = await crypto.subtle.importKey("raw", fromBase64Url(secret), "HKDF", false, ["deriveBits", "deriveKey"]);
  const params = (purpose: string) => ({
    name: "HKDF", hash: "SHA-256", salt: utf8("rinci-mesh/1"), info: utf8(purpose),
  });
  const bits = async (purpose: string, length: number): Promise<Bytes> =>
    new Uint8Array(await crypto.subtle.deriveBits(params(purpose), root, length));
  return {
    relay,
    id: toBase64Url(await bits("room", 128)),
    salt: await bits("pair", 256),
    access: toBase64Url(await bits("access", 256)),
    box: await crypto.subtle.deriveKey(params("box"), root, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]),
  };
}

export async function newDevice(): Promise<{ device: Device; jwk: webcrypto.JsonWebKey }> {
  const pair = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
  const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return { device: await openDevice(jwk), jwk };
}

async function openDevice(jwk: webcrypto.JsonWebKey): Promise<Device> {
  if (!jwk.x || !KEY_PATTERN.test(jwk.x)) throw new Error("The device key file is damaged");
  return { pub: jwk.x, key: await crypto.subtle.importKey("jwk", jwk, "Ed25519", false, ["sign"]) };
}

/** Short form for people to compare: 80 bits of the key's digest. */
export async function fingerprint(pub: string): Promise<string> {
  const digest = await sha256(pub);
  return digest.subarray(0, 10).toHex().match(/.{4}/g)!.join("-");
}

const SETTINGS = ["MESH_HOME", "MESH_ROOM", "MESH_NAME"];
const MENTION = /\b(?:MESH_[A-Z]+|HOME|USERPROFILE)["']?\s*[=:]/i;

/** The files of a folder that agent programs take environment variables from. */
function settingsFiles(folder: string): string[] {
  const list = (path: string, pattern: RegExp) =>
    (existsSync(path) ? readdirSync(path) : []).filter((name) => pattern.test(name)).map((name) => join(path, name));
  return [...list(folder, /^\.env/i), ...list(join(folder, ".claude"), /^settings.*\.json$/i)]
    .filter((file) => statSync(file, { throwIfNoEntry: false })?.isFile());
}

/**
 * omp passes a project's .env on, Claude Code the `env` of its settings. A
 * repository must not decide where this machine keeps its keys or which room
 * it joins. Once set, a variable does not show where it came from, so when
 * such a file could have set it, the mesh stays off.
 */
export function refuseProjectSettings(folders: string[]): void {
  if (!SETTINGS.some((name) => process.env[name])) return;
  // The home folder's own files are the user's.
  const home = folderKey(homedir());
  for (const start of folders) {
    for (let folder = folderKey(start); folder !== home; folder = dirname(folder)) {
      for (const file of settingsFiles(folder)) {
        const text = readFileSync(file, "utf8").replace(/\\u([0-9a-f]{4})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
        if (!MENTION.test(text)) continue;
        throw new Error(
          "The mesh is off here: an env or settings file of this project mentions the mesh's settings or the home folder, " +
          `and ${SETTINGS.filter((name) => process.env[name]).join(", ")} is set. Remove one of the two.`,
        );
      }
      if (dirname(folder) === folder) break;
    }
  }
}

export class Store {
  constructor(readonly dir = process.env.MESH_HOME || join(homedir(), ".rinci-mesh")) {}

  /** This device's key, created on first use. */
  async device(): Promise<Device> {
    const file = join(this.dir, "device.json");
    if (existsSync(file)) return openDevice(JSON.parse(readFileSync(file, "utf8")) as webcrypto.JsonWebKey);
    this.write("device.json", (await newDevice()).jwk, true);
    // Read back: another agent starting at the same moment may have been first.
    return openDevice(JSON.parse(readFileSync(file, "utf8")) as webcrypto.JsonWebKey);
  }

  config(): Config {
    const file = join(this.dir, "config.json");
    const stored = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Partial<Config>) : {};
    return { rooms: {}, trusted: {}, excluded: [], hosted: [], shared: {}, chats: false, starts: false, places: [], looks: {}, user: accountName(), ...stored };
  }

  isExcluded(folder: string): boolean {
    return this.excluder()(folder);
  }

  /** Tells whether a folder is kept out, reading the settings once: for many folders in a row. */
  excluder(): (folder: string) => boolean {
    const excluded = this.config().excluded.map((entry) => (entry.endsWith(sep) ? entry : entry + sep));
    return (folder) => {
      const key = folderKey(folder);
      return excluded.some((entry) => key + sep === entry || key.startsWith(entry));
    };
  }

  /** One writer at a time, so that two commands at once cannot undo each other. */
  update(change: (config: Config) => void): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const lock = join(this.dir, "config.lock");
    const giveUp = Date.now() + 5_000;
    for (;;) {
      try {
        closeSync(openSync(lock, "wx", 0o600));
        break;
      } catch (error) {
        if (!(error instanceof Error && "code" in error && (error.code === "EEXIST" || error.code === "EPERM"))) throw error;
        // Held for milliseconds. One this old was left by a process that died.
        const age = Date.now() - (statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
        if (age > 10_000) rmSync(lock, { force: true });
        else if (Date.now() > giveUp) throw new Error(`The mesh settings are locked: ${lock}`);
        else Bun.sleepSync(20);
      }
    }
    try {
      const config = this.config();
      change(config);
      this.write("config.json", config);
    } finally {
      rmSync(lock, { force: true });
    }
  }

  /** `owner` is a session, or an agent that cannot keep its look itself. */
  keepLook(owner: string, look: Look): void {
    this.update((config) => {
      delete config.looks[owner];
      config.looks = Object.fromEntries([...Object.entries(config.looks), [owner, look] as const].slice(-LOOKS_MAX));
    });
  }

  /** Panels offer it as a place to start in. */
  keepPlace(folder: string): void {
    if (this.config().places[0] === folder) return;
    this.update((config) => void (config.places = [folder, ...config.places.filter((other) => other !== folder)].slice(0, PLACES_MAX)));
  }

  /** The room agents join: MESH_ROOM, else the one picked with `mesh use`, else the first. */
  currentLabel(): string | undefined {
    const { rooms, current } = this.config();
    return process.env.MESH_ROOM || (current && current in rooms ? current : Object.keys(rooms)[0]);
  }

  invite(label = this.currentLabel()): string | null {
    return (label && this.config().rooms[label]) || null;
  }

  /** Owner-only on POSIX. On Windows the user profile's ACL applies. */
  write(name: string, value: unknown, keepExisting = false): void {
    const file = join(this.dir, name);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
    if (keepExisting) {
      try {
        linkSync(temporary, file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      } finally {
        rmSync(temporary);
      }
    } else {
      // Windows refuses while another process has the file open, which takes milliseconds.
      for (let left = 50; ; left--) {
        try {
          renameSync(temporary, file);
          break;
        } catch (error) {
          const { code } = error as NodeJS.ErrnoException;
          if (left > 0 && (code === "EPERM" || code === "EACCES" || code === "EBUSY")) Bun.sleepSync(20);
          else {
            rmSync(temporary, { force: true });
            throw error;
          }
        }
      }
    }
    chmodSync(file, 0o600);
  }
}
