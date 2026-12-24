/** Invites, room keys, this device's key and the local config files. */
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import type { webcrypto } from "node:crypto";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fromBase64Url, KEY_PATTERN, sha256, toBase64Url, utf8, type Bytes } from "./protocol";

export interface RoomKeys {
  relay: string;
  /** Public name of the room at the relay. */
  id: string;
  /** Proves membership to the relay. */
  access: string;
  /** Encrypts content. Never sent anywhere. */
  box: CryptoKey;
}

export interface Device {
  pub: string;
  key: CryptoKey;
}

export interface Config {
  /** Label to invite. The first one is the default. */
  rooms: Record<string, string>;
  /** Device public keys whose messages may reach agents here, with a note. */
  trusted: Record<string, string>;
  /** Folders whose agents never join, with everything below them. */
  excluded: string[];
}

/** One spelling per folder: absolute, links resolved, case folded on Windows. */
export function folderKey(path: string): string {
  const absolute = resolve(path);
  const real = existsSync(absolute) ? realpathSync.native(absolute) : absolute;
  return process.platform === "win32" ? real.toLowerCase() : real;
}

/** The relay must use TLS; plain HTTP only on this machine, for development. */
export function normalizeRelay(input: string): string {
  const url = new URL(input.includes("://") ? input : `https://${input}`);
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new Error("The relay address must start with https://");
  }
  return url.origin;
}

export function newInvite(relay: string): string {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  return `mesh1.${toBase64Url(utf8(normalizeRelay(relay)))}.${toBase64Url(secret)}`;
}

/** Everything a member needs comes from the invite's 256-bit secret. */
export async function openInvite(invite: string): Promise<RoomKeys> {
  const [version, relay, secret, extra] = invite.trim().split(".");
  if (version !== "mesh1" || !relay || !secret || extra !== undefined || !KEY_PATTERN.test(secret)) {
    throw new Error("That is not a mesh invite");
  }
  const root = await crypto.subtle.importKey("raw", fromBase64Url(secret), "HKDF", false, ["deriveBits", "deriveKey"]);
  const params = (purpose: string) => ({
    name: "HKDF", hash: "SHA-256", salt: utf8("rinci-mesh/1"), info: utf8(purpose),
  });
  const bits = async (purpose: string, length: number): Promise<Bytes> =>
    new Uint8Array(await crypto.subtle.deriveBits(params(purpose), root, length));
  return {
    relay: normalizeRelay(new TextDecoder().decode(fromBase64Url(relay))),
    id: toBase64Url(await bits("room", 128)),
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

export class Store {
  constructor(readonly dir = process.env.MESH_HOME || join(homedir(), ".rinci-mesh")) {}

  /** This device's key, created on first use. */
  async device(): Promise<Device> {
    const file = join(this.dir, "device.json");
    if (existsSync(file)) return openDevice(JSON.parse(readFileSync(file, "utf8")) as webcrypto.JsonWebKey);
    const { device, jwk } = await newDevice();
    this.write("device.json", jwk);
    return device;
  }

  config(): Config {
    const file = join(this.dir, "config.json");
    if (!existsSync(file)) return { rooms: {}, trusted: {}, excluded: [] };
    const stored = JSON.parse(readFileSync(file, "utf8")) as Partial<Config>;
    return { rooms: stored.rooms ?? {}, trusted: stored.trusted ?? {}, excluded: stored.excluded ?? [] };
  }

  isExcluded(folder: string): boolean {
    const key = folderKey(folder);
    return this.config().excluded.some((entry) => key === entry || key.startsWith(entry.endsWith(sep) ? entry : entry + sep));
  }

  update(change: (config: Config) => void): void {
    const config = this.config();
    change(config);
    this.write("config.json", config);
  }

  /** The invite of the room named by MESH_ROOM or `label`, else the first room. */
  invite(label = process.env.MESH_ROOM): string | null {
    const { rooms } = this.config();
    if (label) return rooms[label] ?? null;
    return Object.values(rooms)[0] ?? null;
  }

  /** Owner-only on POSIX. On Windows the user profile's ACL applies. */
  private write(name: string, value: unknown): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const file = join(this.dir, name);
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
    renameSync(temporary, file);
    chmodSync(file, 0o600);
  }
}
