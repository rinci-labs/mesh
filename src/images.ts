/**
 * Images in messages from a panel. The text of the message names each one, as in
 * [image:HASH.webp], and the file goes ahead of it in parts, encrypted like any
 * message. The name is the hash of the file, so a damaged one does not get in.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Peer } from "./client";
import { LIMITS } from "./protocol";

const NAME = /^[a-f0-9]{32}\.webp$/;
const MARK = /\[image:([a-f0-9]{32}\.webp)\]/g;
/** What models read at full detail. More pixels only cost more. */
const SIDE_MAX = 1568;
const BYTES_MAX = 600 * 1024;
/** Of a file before it is made smaller. */
const SOURCE_MAX = 60 * 1024 * 1024;
export const IMAGES_MAX = 4;
/** Base64, so that a sealed part fits a frame of the relay. */
const PART = 42_000;
const PARTS_MAX = Math.ceil((BYTES_MAX * 4) / 3 / PART) + 1;
const ANSWER_MS = 12_000;
const KEEP_MS = 30 * 24 * 3600_000;
/** Images on their way in at once, from all devices. */
const INCOMING_MAX = 16;
/** Parts sent without a pause. The rest of the relay's allowance is for messages. */
const BURST = LIMITS.sendBurst - 12;

/** The images a message names, each once. */
export const imagesIn = (text: string): string[] => [...new Set(Array.from(text.matchAll(MARK), ([, name]) => name!))].slice(0, IMAGES_MAX);
/** The text for a person: "#1" in place of the name of a file. */
export function withoutNames(text: string): string {
  const names = imagesIn(text);
  return text.replace(MARK, (_, name: string) => `[Image #${names.indexOf(name) + 1}]`);
}

const nameOf = (bytes: Uint8Array) => `${new Bun.CryptoHasher("sha256").update(bytes).digest("hex").slice(0, 32)}.webp`;
const isWebp = (bytes: Buffer) => bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP";

/** Small enough to send, with text in it still readable. */
export async function shrink(source: () => Bun.Image): Promise<Uint8Array> {
  for (const [side, quality] of [[SIDE_MAX, 88], [SIDE_MAX, 70], [1024, 60]] as const) {
    const bytes = await source().resize(side, side, { fit: "inside", withoutEnlargement: true }).webp({ quality }).bytes();
    if (bytes.length <= BYTES_MAX) return bytes;
  }
  throw new Error("That image is too large to send");
}

/** The image on the clipboard, or null. */
export async function clipboardImage(): Promise<Uint8Array | null> {
  if (process.platform !== "linux") return Bun.Image.hasClipboardImage() ? shrink(() => Bun.Image.fromClipboard()!) : null;
  const command = process.env.WAYLAND_DISPLAY ? ["wl-paste", "--type", "image/png"] : ["xclip", "-selection", "clipboard", "-t", "image/png", "-o"];
  if (!Bun.which(command[0]!)) return null;
  const { exitCode, stdout } = Bun.spawnSync(command, { stdout: "pipe", stderr: "ignore", timeout: 5_000 });
  return exitCode === 0 && stdout.length > 0 ? shrink(() => new Bun.Image(stdout)) : null;
}

/** Images in files the user picked, dropped or pasted the path of. */
export async function fileImage(file: string): Promise<Uint8Array> {
  const stat = statSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile()) throw new Error(`There is no such file on the device this panel runs on: ${file}`);
  if (stat.size > SOURCE_MAX) throw new Error("That file is too large");
  const bytes = readFileSync(file);
  return shrink(() => new Bun.Image(bytes)).catch(() => {
    throw new Error(`Not an image that can be sent: ${basename(file)}`);
  });
}

const WINDOWS_PICKER = `
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$pick = New-Object System.Windows.Forms.OpenFileDialog
$pick.Title = 'Images for the agent'
$pick.Filter = 'Images|*.png;*.jpg;*.jpeg;*.webp;*.gif;*.bmp|All files|*.*'
$pick.Multiselect = $true
$top = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false }
if ($pick.ShowDialog($top) -eq 'OK') { $pick.FileNames }`;

/** Opens the system's window for files. Empty when the user closed it. */
export async function pickFiles(): Promise<string[]> {
  const command = process.platform === "win32" ? ["powershell.exe", "-NoProfile", "-STA", "-Command", WINDOWS_PICKER]
    : process.platform === "darwin" ? ["osascript", "-e", 'set picked to choose file of type {"public.image"} with multiple selections allowed',
      "-e", 'set out to ""', "-e", "repeat with one in picked", "-e", "set out to out & POSIX path of one & linefeed", "-e", "end repeat", "-e", "return out"]
      : (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) && Bun.which("zenity") ? ["zenity", "--file-selection", "--multiple", "--separator=\n"]
        : null;
  if (!command) throw new Error("This panel runs on a device without a window to pick files in. Paste the path of an image there, or send it from a panel on your computer.");
  const child = Bun.spawn(command, { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  return (await child.stdout.text()).split(/\r?\n/).filter((line) => line.trim());
}

export class Images {
  private readonly folder: string;
  private readonly incoming = new Map<string, { since: number; parts: (string | undefined)[] }>();
  private readonly answers = new Map<string, (ok: boolean) => void>();
  private allowance = { left: BURST, at: Date.now() };

  constructor(dir: string, private readonly own: string, private readonly say: (to: string, data: object) => Promise<void>) {
    this.folder = join(dir, "images");
  }

  /** Where it is on this machine, or null when it is not. */
  path(name: string): string | null {
    const file = join(this.folder, name);
    return NAME.test(name) && existsSync(file) ? file : null;
  }

  save(bytes: Uint8Array): string {
    const name = nameOf(bytes);
    if (this.path(name)) return name;
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    for (const old of readdirSync(this.folder)) {
      const file = join(this.folder, old);
      if (Date.now() - (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > KEEP_MS) rmSync(file, { force: true });
    }
    const temporary = join(this.folder, `${name}.${process.pid}.tmp`);
    writeFileSync(temporary, bytes, { mode: 0o600 });
    renameSync(temporary, join(this.folder, name));
    return name;
  }

  /** Resolves once the agent has it. */
  async send(to: Peer, name: string): Promise<void> {
    const file = this.path(name);
    if (!file) throw new Error("The image is not on this device any more. Paste it again.");
    const key = `${to.id} ${name}`;
    const { promise, resolve } = Promise.withResolvers<boolean>();
    this.answers.set(key, resolve);
    let timer: Timer | undefined;
    try {
      // Agents on this device read the same folder.
      if (to.device === this.own) await this.say(to.id, { t: "image", name });
      else {
        const data = readFileSync(file).toString("base64");
        const of = Math.ceil(data.length / PART);
        for (let n = 0; n < of; n++) {
          await this.pause();
          await this.say(to.id, { t: "image", name, n, of, data: data.slice(n * PART, (n + 1) * PART) });
        }
      }
      timer = setTimeout(resolve, ANSWER_MS, false);
      if (!(await promise)) throw new Error("The image did not arrive. An agent opened before mesh 0.12 cannot take images: restart it.");
    } finally {
      clearTimeout(timer);
      this.answers.delete(key);
    }
  }

  /** True when it was about an image. Only approved devices get here. */
  receive(from: Peer, data: unknown): boolean {
    const { t, name, n, of, data: part, ok } = (data ?? {}) as Record<string, unknown>;
    if (t !== "image" && t !== "imaged") return false;
    if (typeof name !== "string" || !NAME.test(name)) return true;
    if (t === "imaged") this.answers.get(`${from.id} ${name}`)?.(ok === true);
    else {
      const done = part === undefined ? this.path(name) !== null : this.piece(from, name, n, of, part);
      if (done !== null) void this.say(from.id, { t: "imaged", name, ok: done }).catch(() => {});
    }
    return true;
  }

  /** Null while parts are missing, then whether the image is whole. */
  private piece(from: Peer, name: string, n: unknown, of: unknown, part: unknown): boolean | null {
    if (typeof part !== "string" || part.length > PART) return null;
    if (!Number.isInteger(of) || (of as number) < 1 || (of as number) > PARTS_MAX || !Number.isInteger(n) || (n as number) < 0 || (n as number) >= (of as number)) return null;
    const key = `${from.id} ${name}`;
    for (const [other, { since }] of this.incoming) if (Date.now() - since > 2 * 60_000) this.incoming.delete(other);
    let job = this.incoming.get(key);
    if (!job || job.parts.length !== of) {
      if (this.incoming.size >= INCOMING_MAX) return false;
      this.incoming.set(key, job = { since: Date.now(), parts: new Array<string | undefined>(of as number).fill(undefined) });
    }
    job.parts[n as number] = part;
    if (job.parts.includes(undefined)) return null;
    this.incoming.delete(key);
    const bytes = Buffer.from(job.parts.join(""), "base64");
    if (bytes.length > BYTES_MAX || !isWebp(bytes) || nameOf(bytes) !== name) return false;
    try {
      this.save(bytes);
      return true;
    } catch {
      return false; // The disk is full, or not writable.
    }
  }

  /** The relay takes a burst, then so many a second. */
  private async pause(): Promise<void> {
    const now = Date.now();
    this.allowance = { left: Math.min(BURST, this.allowance.left + ((now - this.allowance.at) / 1000) * LIMITS.sendPerSecond), at: now };
    if (this.allowance.left < 1) await Bun.sleep(1000 / LIMITS.sendPerSecond);
    this.allowance.left -= 1;
  }
}
