/**
 * What the relay and the clients agree on. Uses WebCrypto only, so the same
 * file runs in Workers and in Bun.
 */

export const LIMITS = {
  /** Message text, UTF-8. */
  textBytes: 32 * 1024,
  /** One WebSocket frame or auth header. */
  frameBytes: 64 * 1024,
  peersOnline: 128,
  peersKnown: 512,
  queuedPerPeer: 100,
  queuedPerRoom: 2_000,
  /** What one device may take of the above, over all its sessions. */
  onlinePerDevice: 48,
  knownPerDevice: 128,
  queuedPerDevice: 500,
  /** Messages set aside for a recipient that has not approved the sender. The oldest make way. */
  heldPerPeer: 50,
  /** How long the relay keeps an unacknowledged message or a disconnected peer. */
  retainMs: 24 * 3600_000,
  /** Accepted difference between a connecting client's clock and the relay's. */
  authSkewMs: 2 * 60_000,
  /** How old a message may be on arrival: what the relay keeps, and some slack. */
  acceptMs: 25 * 3600_000,
  /** Messages one device may send: a burst, refilled per second. */
  sendBurst: 40,
  sendPerSecond: 2,
} as const;

export type Bytes = Uint8Array<ArrayBuffer>;

/** Encrypted presence, signed by the device it describes. */
export interface SealedMeta {
  n: string;
  c: string;
  s: string;
}

export interface WirePeer {
  /** `<device public key>.<session>` */
  id: string;
  meta: SealedMeta;
}

/** A message as the relay sees it: routing fields and ciphertext. */
export interface Envelope {
  id: string;
  from: string;
  to: string;
  ts: number;
  /** The sender's session key, public part (X25519). */
  k: string;
  n: string;
  c: string;
  s: string;
}

export interface AuthHeader {
  pub: string;
  session: string;
  ts: number;
  meta: SealedMeta;
  sig: string;
}

export type ClientFrame =
  | { t: "send"; env: Envelope }
  /** Takes a message off the queue. `s` proves to the sender that the recipient has it. */
  | { t: "ack"; id: string; s?: string }
  /** Sets a message from an unapproved device aside, so it does not take up the queue. */
  | { t: "hold"; id: string }
  | { t: "bye" };

export type RelayFrame =
  | { t: "ready"; peers: WirePeer[] }
  | { t: "join"; peer: WirePeer }
  | { t: "leave"; id: string }
  | { t: "msg"; env: Envelope }
  | { t: "sent"; id: string }
  | { t: "acked"; id: string; s?: string }
  /** The room was deleted. Sent ahead of the close, whose event may never come. */
  | { t: "end"; reason: string }
  | { t: "error"; id?: string; code: string; message: string };

export const AUTH_HEADER = "x-mesh-auth";
export const ROOM_PATTERN = /^[A-Za-z0-9_-]{22}$/;
export const KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;
export const SESSION_PATTERN = /^[a-f0-9]{16}$/;
export const PEER_PATTERN = /^[A-Za-z0-9_-]{43}\.[a-f0-9]{16}$/;
export const MESSAGE_ID_PATTERN = /^[a-f0-9]{32}$/;

const encoder = new TextEncoder();

export function utf8(text: string): Bytes {
  return encoder.encode(text) as Bytes;
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

/** Throws on anything that is not base64url. */
export function fromBase64Url(text: string): Bytes {
  const binary = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function sha256(text: string): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", utf8(text)));
}

/**
 * Shows the relay that this client knows the room's access token, without
 * sending it: on a network without TLS, whoever listens learns nothing they
 * can use later. The proof covers the auth header, which carries the time.
 */
export async function accessProof(accessDigest: Bytes, authHeader: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", accessDigest, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return `Mesh ${toBase64Url(new Uint8Array(await crypto.subtle.sign("HMAC", key, utf8(authHeader))))}`;
}

/**
 * The exact bytes a signature covers. The first field names the purpose, so a
 * signature made for one kind of statement never passes as another; JSON
 * keeps field boundaries unambiguous.
 */
export type Statement = readonly ["auth" | "meta" | "msg" | "ack" | "share", ...(string | number)[]];

function statementBytes(statement: Statement): Bytes {
  return utf8(JSON.stringify(["rinci-mesh/2", ...statement]));
}

export async function sign(key: CryptoKey, statement: Statement): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.sign("Ed25519", key, statementBytes(statement))));
}

const verifiers = new Map<string, CryptoKey>();

/** False for a bad signature and for malformed input alike. */
export async function verify(pub: string, statement: Statement, signature: string): Promise<boolean> {
  try {
    let key = verifiers.get(pub);
    if (!key) {
      key = await crypto.subtle.importKey("raw", fromBase64Url(pub), "Ed25519", false, ["verify"]);
      if (verifiers.size >= 256) verifiers.clear();
      verifiers.set(pub, key);
    }
    return await crypto.subtle.verify("Ed25519", key, fromBase64Url(signature), statementBytes(statement));
  } catch {
    return false;
  }
}

export const authStatement = (room: string, auth: Omit<AuthHeader, "sig">): Statement => [
  "auth", room, auth.pub, auth.session, auth.ts, auth.meta.n, auth.meta.c, auth.meta.s,
];

export const metaStatement = (room: string, peerId: string, meta: { n: string; c: string }): Statement => [
  "meta", room, peerId, meta.n, meta.c,
];

export const messageStatement = (room: string, env: Omit<Envelope, "s">): Statement => [
  "msg", room, env.id, env.from, env.to, env.ts, env.k, env.n, env.c,
];

/** Signed by the recipient. */
export const ackStatement = (room: string, id: string, from: string, to: string): Statement => ["ack", room, id, from, to];

const isString = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;

export function isSealedMeta(value: unknown): value is SealedMeta {
  const meta = value as SealedMeta | null;
  return typeof meta === "object" && meta !== null
    && isString(meta.n, 16) && isString(meta.c, 1024) && isString(meta.s, 86);
}

export function isEnvelope(value: unknown): value is Envelope {
  const env = value as Envelope | null;
  return typeof env === "object" && env !== null
    && isString(env.id, 32) && MESSAGE_ID_PATTERN.test(env.id)
    && isString(env.from, 60) && PEER_PATTERN.test(env.from)
    && isString(env.to, 60) && PEER_PATTERN.test(env.to)
    && Number.isSafeInteger(env.ts)
    && isString(env.k, 43) && KEY_PATTERN.test(env.k)
    && isString(env.n, 16) && isString(env.c, LIMITS.frameBytes) && isString(env.s, 86);
}

export function parseAuth(header: string | null): AuthHeader | null {
  if (!header || header.length > 4096) return null;
  try {
    const auth = JSON.parse(new TextDecoder().decode(fromBase64Url(header))) as AuthHeader;
    const valid = KEY_PATTERN.test(auth.pub) && SESSION_PATTERN.test(auth.session)
      && Number.isSafeInteger(auth.ts) && isSealedMeta(auth.meta) && isString(auth.sig, 86);
    return valid ? auth : null;
  } catch {
    return null;
  }
}
