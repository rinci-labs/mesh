/**
 * `mesh attach`: a small page of its own that takes images and files for the panel.
 *
 * Tern hands no pasted image to a plugin's pane, but does to a program that reads
 * pastes itself (OSC 5522). On a phone it then also shows its + button, with the
 * photo library, the camera and files. What comes in goes to the panel through a
 * file, which `mesh watch` looks for while it waits.
 * https://docs.stencil.so/tern/protocol/input.html
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { IMAGES_MAX, Images, openFile, shrink } from "./images";
import type { Store } from "./store";

const ESC = "\x1b";
const PICTURES = ["image/png", "image/jpeg", "image/webp", "image/gif"];
/** Several photos arrive as one paste after the other. */
const MORE_MS = 1_500;
/** So long the panel waits for what comes in. */
export const ATTACH_MS = 15 * 60_000;
const SURFACE = "mesh-attach";

export type Heard =
  | { t: "types"; pw: string; types: string[] }
  | { t: "data"; mime: string; bytes: Buffer }
  | { t: "end"; ok: boolean }
  | { t: "event"; event: Record<string, unknown> }
  | { t: "key"; key: string };

/** Takes apart what the terminal writes: answers to pastes, events of the page, and keys. */
export class Ear {
  private rest = "";

  hear(chunk: string): Heard[] {
    this.rest += chunk;
    const heard: Heard[] = [];
    while (this.rest) {
      const kind = this.rest.slice(0, 2);
      if (kind === `${ESC}]` || kind === `${ESC}_`) {
        const end = /\x1b\\|\x07/.exec(this.rest.slice(2));
        if (!end) return heard; // The rest is on its way.
        const body = this.rest.slice(2, 2 + end.index);
        this.rest = this.rest.slice(2 + end.index + end[0].length);
        const found = this.event(body) ?? this.packet(body);
        if (found) heard.push(found);
        continue;
      }
      if (this.rest.startsWith(`${ESC}[`)) {
        const sequence = /^\x1b\[[0-?]*[ -/]*[@-~]/.exec(this.rest);
        if (!sequence) return heard;
        this.rest = this.rest.slice(sequence[0].length);
        // Escape, where the terminal reports keys as numbers.
        if (/^\x1b\[27(?:;[\d:]*)*u$/.test(sequence[0])) heard.push({ t: "key", key: "escape" });
        continue;
      }
      // The start of something longer, or the key: that shows in a moment.
      if (this.rest === ESC) return heard;
      heard.push({ t: "key", key: this.rest[0] === ESC ? "escape" : this.rest[0]! });
      this.rest = this.rest.slice(1);
    }
    return heard;
  }

  /** Nothing more came: then it was the key. */
  settle(): Heard[] {
    if (this.rest !== ESC) return [];
    this.rest = "";
    return [{ t: "key", key: "escape" }];
  }

  private event(body: string): Heard | null {
    // On Windows an event comes as OSC 877, elsewhere as APC.
    const event = /^(?:877;)?tsp;e;/.exec(body);
    if (!event) return null;
    try {
      return { t: "event", event: JSON.parse(body.slice(event[0].length)) as Record<string, unknown> };
    } catch {
      return null;
    }
  }

  private packet(body: string): Heard | null {
    const [code, meta = "", data = ""] = body.split(";");
    if (code !== "5522") return null;
    const fields = new Map(meta.split(":").map((field) => [field.slice(0, field.indexOf("=")), field.slice(field.indexOf("=") + 1)] as const));
    const status = fields.get("status");
    const mime = Buffer.from(fields.get("mime") ?? "", "base64").toString();
    if (status === "DATA" && mime === ".") return { t: "types", pw: fields.get("pw") ?? "", types: Buffer.from(data, "base64").toString().split(/\s+/).filter(Boolean) };
    if (status === "DATA") return { t: "data", mime, bytes: Buffer.from(data, "base64") };
    // The end of the list of types is not the end of a read, which has the id given with it.
    return fields.has("id") && status !== "OK" ? { t: "end", ok: status === "DONE" } : null;
  }
}

/** The files a paste names: one a line, or as Tern writes them, with a space between and `\` before what a shell would read. */
export function pastedPaths(text: string, exists: (path: string) => boolean = existsSync): string[] {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).flatMap((line) => {
    if (line.startsWith("file://")) return [Bun.fileURLToPath(line)];
    const whole = line.replace(/^(["'])(.*)\1$/, "$2");
    return whole !== line || exists(whole) ? [whole] : (line.match(/(?:\\.|[^\s\\])+/g) ?? []).map((path) => path.replace(/\\(.)/g, "$1"));
  });
}

const tsp = (verb: string, body: object) => `${ESC}_tsp;${verb};${JSON.stringify(body)}${ESC}\\`;

const page = (said: string, under: number) => [
  tsp("q", { q: "hello", v: [1], app: "mesh", features: [] }),
  tsp("o", { id: SURFACE, mode: "inline", title: "Add files", closable: true, font: "sans" }),
  tsp("f", { sf: SURFACE, s: 1, ops: [
    // Tern shows its + only in the bar of the area at the bottom. So all is in that area, with room under it.
    ["add", "dock", SURFACE, null, { id: "dock", k: "col", c: [
      { id: "about", k: "empty", p: { icon: "image", title: "Add to your message", text: said } },
      // The area has no padding of its own.
      { id: "middle", k: "row", p: { gap: "md" }, c: [
        { id: "left", k: "text", p: { text: "\u00a0" } },
        { id: "composer", k: "card", p: { composerPart: "composer", foldUnfocused: false, grow: 1 }, c: [
          { id: "bar", k: "row", p: { composerPart: "bar", responsive: false, hostChips: [], gap: "md", align: "center" }, c: [
            { id: "what", k: "text", p: { text: "Photos, camera or files", tone: "muted", grow: 1 } },
            { id: "cancel", k: "button", p: { text: "Cancel", variant: "quiet", actions: { click: "cancel" } } },
          ] },
        ] },
        { id: "right", k: "text", p: { text: "\u00a0" } },
      ] },
      { id: "under", k: "text", p: { text: "\n".repeat(under) } },
    ] }],
  ] }),
].join("");

/** Where images for the panel wait, one file for each. */
const inbox = (dir: string) => join(dir, "images", "for-panel");

/** The names of images that came in for a message to that agent, the first one first. */
export function takeAttached(dir: string, to: string): string[] {
  const names: string[] = [];
  let files: string[];
  try {
    files = readdirSync(inbox(dir)).filter((file) => file.endsWith(".json")).sort();
  } catch {
    return names; // None ever came.
  }
  for (const file of files) {
    const path = join(inbox(dir), file);
    const given = JSON.parse(readFileSync(path, "utf8")) as { to: string; name: string };
    if (given.to !== to) continue;
    rmSync(path, { force: true });
    names.push(given.name);
  }
  return names;
}

function give(dir: string, to: string, name: string, n: number): void {
  mkdirSync(inbox(dir), { recursive: true, mode: 0o700 });
  const path = join(inbox(dir), `${Date.now()}-${n}.json`);
  writeFileSync(`${path}.tmp`, JSON.stringify({ to, name }), { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

export async function attach(store: Store, to: string): Promise<void> {
  const images = new Images(store.dir, "", async () => {});
  const ear = new Ear();
  const say = (text: string) => process.stdout.write(text);
  const tell = (text: string) => say(tsp("f", { sf: SURFACE, s: ++frames, ops: [["set", "about", { text }]] }));
  let frames = 1;
  let taken = 0;
  let mime = "";
  let parts: Buffer[] = [];
  let work = Promise.resolve();
  let leaving: Timer | undefined;
  const { promise: done, resolve: finish } = Promise.withResolvers<void>();

  const take = (bytes: Buffer, kind: string) => {
    clearTimeout(leaving);
    work = work.then(async () => {
      // A file from elsewhere is copied here first, and pasted as its path.
      const files = kind.startsWith("image/") ? [null] : pastedPaths(bytes.toString());
      for (const file of files.slice(0, IMAGES_MAX - taken)) {
        const found = file === null ? { bytes: await shrink(() => new Bun.Image(bytes)) } : await openFile(file);
        give(store.dir, to, images.save(found), taken++);
      }
      tell(taken === 1 ? "Added. Back to your message…" : `${taken} added. Back to your message…`);
      clearTimeout(leaving);
      leaving = setTimeout(finish, taken >= IMAGES_MAX ? 0 : MORE_MS);
    }).catch((error: unknown) => {
      tell(error instanceof Error ? error.message : String(error));
      if (taken > 0) leaving = setTimeout(finish, 2 * MORE_MS);
    });
  };

  const on = (heard: Heard) => {
    if (heard.t === "types") {
      clearTimeout(leaving);
      const wanted = [...PICTURES, "text/uri-list", "text/plain"].find((type) => heard.types.includes(type));
      if (!wanted) return tell("That is not an image or a file");
      const encode = (text: string) => Buffer.from(text).toString("base64");
      say(`${ESC}]5522;type=read:id=mesh:pw=${heard.pw}:name=${encode("Rinci Mesh")};${encode(wanted)}${ESC}\\`);
    } else if (heard.t === "data") {
      mime = heard.mime;
      parts.push(heard.bytes);
    } else if (heard.t === "end") {
      const bytes = Buffer.concat(parts);
      parts = [];
      if (heard.ok && bytes.length > 0) take(bytes, mime);
      else tell("That did not arrive. Try again.");
    } else if (heard.t === "event" ? heard.event.act === "cancel" : heard.key === "escape" || heard.key === "\x03" || heard.key === "\x04") finish();
  };

  process.stdin.setRawMode(true);
  try {
    say(`${ESC}[?5522h${page("Tap + to choose, or paste. Nothing is sent yet.", Math.floor(process.stdout.rows * 0.45))}`);
    const decoder = new TextDecoder();
    let quiet: Timer | undefined;
    process.stdin.on("data", (chunk: Buffer) => {
      clearTimeout(quiet);
      ear.hear(decoder.decode(chunk, { stream: true })).forEach(on);
      quiet = setTimeout(() => ear.settle().forEach(on), 60);
    });
    process.stdin.once("end", finish);
    const over = setTimeout(finish, ATTACH_MS);
    await done;
    clearTimeout(over);
    await work;
  } finally {
    say(`${tsp("x", { id: SURFACE })}${ESC}[?5522l`);
    process.stdin.setRawMode(false);
    process.stdin.pause();
  }
}
