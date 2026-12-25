/**
 * Images and files in messages from a panel. The text of the message names each one,
 * as in [image:HASH.webp] or [file:HASH/report.pdf], and the file goes ahead of it in
 * parts, encrypted like any message. The hash is that of the file, so a damaged one
 * does not get in. An agent sees an image, but of a file only where it is: it reads
 * what it needs.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Peer } from "./client";
import { LIMITS } from "./protocol";

const IMAGE = /^[a-f0-9]{32}\.webp$/;
/** One name of a plain file, that no system reads as anything else. */
const FILE = /^[a-f0-9]{16}\/(?!(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$))[\p{L}\p{N}_][\p{L}\p{N} ._()+-]{0,79}(?<![ .])$/iu;
const isName = (name: string) => IMAGE.test(name) || FILE.test(name);
const MARK = /\[(?:image|file):([^[\]\n]{1,120})\]/g;
/** What models read at full detail. More pixels only cost more. */
const SIDE_MAX = 1568;
const BYTES_MAX = 600 * 1024;
/** Of a file before it is made smaller. */
const SOURCE_MAX = 60 * 1024 * 1024;
export const IMAGES_MAX = 4;
const PICTURE = /\.(?:png|jpe?g|webp|gif|bmp)$/i;
/** To another device, where the relay takes two parts a second after the first. */
const FILE_MAX = 5 * 1024 * 1024;
/** On this device it is only copied. */
const COPY_MAX = 50 * 1024 * 1024;
/** Base64, so that a sealed part fits a frame of the relay. */
const PART = 42_000;
const PARTS_MAX = Math.ceil((FILE_MAX * 4) / 3 / PART) + 1;
const ANSWER_MS = 12_000;
const KEEP_MS = 30 * 24 * 3600_000;
/** Images on their way in at once, from all devices. */
const INCOMING_MAX = 16;
/** Parts sent without a pause. The rest of the relay's allowance is for messages. */
const BURST = LIMITS.sendBurst - 12;

/** The images and files a message names, each once. */
export const imagesIn = (text: string): string[] => [...new Set(Array.from(text.matchAll(MARK), ([, name]) => name!).filter(isName))].slice(0, IMAGES_MAX);
const labelOf = (name: string, names: string[]) => `${IMAGE.test(name) ? "Image" : "File"} #${names.indexOf(name) + 1}`;

/** The text for a person or a model: "#1" in place of a long name. */
export function withoutNames(text: string): string {
  const names = imagesIn(text);
  return text.replace(MARK, (mark, name: string) => (names.includes(name) ? `[${labelOf(name, names)}]` : mark));
}

/** What withoutNames took out, one line for each, to go after the message. */
export function whereabouts(text: string, path: (name: string) => string | null): string[] {
  const names = imagesIn(text);
  return names.map((name) => `(${labelOf(name, names)}: ${path(name) ?? "did not arrive"})`);
}

/** The text with its names again, for a panel, from the lines that follow it. */
export function withNames(text: string, after: string): string {
  for (const [, label, path = ""] of after.matchAll(/^\(((?:Image|File) #\d+): (.+)\)$/gm)) {
    const parts = path.replaceAll("\\", "/").split("/");
    const name = label!.startsWith("Image") ? parts.at(-1)! : parts.slice(-2).join("/");
    if (isName(name)) text = text.replaceAll(`[${label}]`, `[${label!.startsWith("Image") ? "image" : "file"}:${name}]`);
  }
  return text;
}

const hash = (bytes: Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
/** The name it has here and in messages. `called` is that of a file. */
function nameOf(bytes: Uint8Array, called?: string): string {
  if (called === undefined) return `${hash(bytes).slice(0, 32)}.webp`;
  const plain = called.normalize("NFC").replace(/[^\p{L}\p{N} ._()+-]/gu, "_").replace(/^[ .]+/, "");
  const ending = /\.[\p{L}\p{N}]{1,12}$/u.exec(plain)?.[0] ?? "";
  const name = `${hash(bytes).slice(0, 16)}/${plain.slice(0, plain.length - ending.length).slice(0, 60).trimEnd()}${ending}`;
  return FILE.test(name) ? name : `${hash(bytes).slice(0, 16)}/file${ending}`;
}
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

export interface Attached {
  bytes: Uint8Array;
  /** The name of a file. An image has none. */
  called?: string;
}

/** A file the user picked, dropped or pasted the path of. An image is made smaller. */
export async function openFile(file: string): Promise<Attached> {
  const stat = statSync(file, { throwIfNoEntry: false });
  if (stat?.isDirectory()) throw new Error("A folder cannot be sent. Name it in the message instead.");
  if (!stat?.isFile()) throw new Error(`There is no such file on the device this panel runs on: ${file}`);
  if (stat.size > (PICTURE.test(file) ? SOURCE_MAX : COPY_MAX)) throw new Error("That file is too large");
  if (stat.size === 0) throw new Error("That file is empty");
  const bytes = readFileSync(file);
  const image = PICTURE.test(file) ? await shrink(() => new Bun.Image(bytes)).catch(() => null) : null;
  return image ? { bytes: image } : { bytes, called: basename(file) };
}

const WINDOWS_PICKER = `
Add-Type -AssemblyName System.Windows.Forms
[Console]::OutputEncoding = [Text.UTF8Encoding]::new()
$pick = New-Object System.Windows.Forms.OpenFileDialog
$pick.Title = 'Images and files for the agent'
$pick.Filter = 'All files|*.*|Images|*.png;*.jpg;*.jpeg;*.webp;*.gif;*.bmp'
$pick.Multiselect = $true
$top = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false }
if ($pick.ShowDialog($top) -eq 'OK') { $pick.FileNames }`;

/** Opens the system's window for files. Empty when the user closed it, null when there is none here. */
export async function pickFiles(): Promise<string[] | null> {
  const command = process.platform === "win32" ? ["powershell.exe", "-NoProfile", "-STA", "-Command", WINDOWS_PICKER]
    : process.platform === "darwin" ? ["osascript", "-e", 'set picked to choose file with multiple selections allowed',
      "-e", 'set out to ""', "-e", "repeat with one in picked", "-e", "set out to out & POSIX path of one & linefeed", "-e", "end repeat", "-e", "return out"]
      : (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) && Bun.which("zenity") ? ["zenity", "--file-selection", "--multiple", "--separator=\n"]
        : null;
  if (!command) return null;
  const child = Bun.spawn(command, { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  return (await child.stdout.text()).split(/\r?\n/).filter((line) => line.trim());
}

export class Images {
  private readonly folder: string;
  private readonly files: string;
  private readonly incoming = new Map<string, { since: number; parts: (string | undefined)[] }>();
  private readonly answers = new Map<string, (ok: boolean) => void>();
  private allowance = { left: BURST, at: Date.now() };

  constructor(dir: string, private readonly own: string, private readonly say: (to: string, data: object) => Promise<void>) {
    this.folder = join(dir, "images");
    this.files = join(dir, "files");
  }

  /** Where it is on this machine, or null when it is not. */
  path(name: string): string | null {
    if (!isName(name)) return null;
    const file = join(IMAGE.test(name) ? this.folder : this.files, name);
    return existsSync(file) ? file : null;
  }

  save({ bytes, called }: Attached): string {
    const name = nameOf(bytes, called);
    if (this.path(name)) return name;
    const root = called === undefined ? this.folder : this.files;
    mkdirSync(root, { recursive: true, mode: 0o700 });
    for (const old of readdirSync(root)) {
      const file = join(root, old);
      if (Date.now() - (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()) > KEEP_MS) rmSync(file, { recursive: true, force: true });
    }
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const temporary = join(root, `${hash(bytes).slice(0, 32)}.${process.pid}.tmp`);
    writeFileSync(temporary, bytes, { mode: 0o600 });
    renameSync(temporary, file);
    return name;
  }

  /** Resolves once the agent has it. */
  async send(to: Peer, name: string): Promise<void> {
    const file = this.path(name);
    if (!file) throw new Error("That is not on this device any more. Add it again.");
    const key = `${to.id} ${name}`;
    const { promise, resolve } = Promise.withResolvers<boolean>();
    this.answers.set(key, resolve);
    let timer: Timer | undefined;
    try {
      // Agents on this device read the same folder.
      if (to.device === this.own) await this.say(to.id, { t: "image", name });
      else {
        if (statSync(file).size > FILE_MAX) throw new Error("A file for an agent on another device can have 5 MB at most");
        const data = readFileSync(file).toString("base64");
        const of = Math.ceil(data.length / PART);
        for (let n = 0; n < of; n++) {
          await this.pause();
          await this.say(to.id, { t: "image", name, n, of, data: data.slice(n * PART, (n + 1) * PART) });
        }
      }
      timer = setTimeout(resolve, ANSWER_MS, false);
      if (!(await promise)) throw new Error(IMAGE.test(name) ? "The image did not arrive. An agent opened before mesh 0.12 cannot take images: reopen it."
        : "The file did not arrive. An agent opened before mesh 0.16 cannot take files: reopen it.");
    } finally {
      clearTimeout(timer);
      this.answers.delete(key);
    }
  }

  /** True when it was about one of these. Only approved devices get here. */
  receive(from: Peer, data: unknown): boolean {
    const { t, name, n, of, data: part, ok } = (data ?? {}) as Record<string, unknown>;
    if (t !== "image" && t !== "imaged") return false;
    if (typeof name !== "string" || !isName(name)) return true;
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
    for (const [other, { since }] of this.incoming) if (Date.now() - since > 5 * 60_000) this.incoming.delete(other);
    let job = this.incoming.get(key);
    if (!job || job.parts.length !== of) {
      if (this.incoming.size >= INCOMING_MAX) return false;
      this.incoming.set(key, job = { since: Date.now(), parts: new Array<string | undefined>(of as number).fill(undefined) });
    }
    job.parts[n as number] = part;
    if (job.parts.includes(undefined)) return null;
    this.incoming.delete(key);
    const bytes = Buffer.from(job.parts.join(""), "base64");
    const called = IMAGE.test(name) ? undefined : name.slice(name.indexOf("/") + 1);
    if (called === undefined ? bytes.length > BYTES_MAX || !isWebp(bytes) : bytes.length > FILE_MAX) return false;
    // Also when its name is one that this device would not give.
    if (nameOf(bytes, called) !== name) return false;
    try {
      this.save({ bytes, called });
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
