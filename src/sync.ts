/**
 * Keeps shared sessions the same on all approved devices. One session per
 * device does this for all of them: they share the folder it works on.
 */
import { statSync } from "node:fs";
import type { MeshClient, Peer } from "./client";
import { PEER_PATTERN } from "./protocol";
import { BODY_MAX, ExcludedError, type Shelf } from "./share";
import type { Store } from "./store";

type Frame =
  /** What the sender has for the receiver. */
  | { t: "have"; items: [key: string, at: number][] }
  | { t: "want"; keys: string[] }
  /** A record as JSON, cut into pieces that fit a message. */
  | { t: "part"; key: string; at: number; n: number; of: number; data: string };

const PART = 30_000;
const PARTS_MAX = Math.ceil((BODY_MAX + 20_000) / PART);
const ITEMS_MAX = 300;
/** Slow enough to leave most of the device's send budget to its agents. */
const PART_EVERY_MS = 700;
const TICK_MS = 5_000;
/** A session at work is shared again this often, and soon after it goes quiet. */
const BUSY_MS = 60_000;
const QUIET_MS = 8_000;
const ANSWER_MS = 60_000;

export class ShareSync {
  private readonly timer: NodeJS.Timeout;
  private busy = false;
  private stopped = false;
  private readonly told = new Map<string, string>();
  private readonly offers = new Map<string, Map<string, number>>();
  /** Records asked for: from whom, when, and the pieces so far. */
  private readonly incoming = new Map<string, { from: string; since: number; at: number; parts: string[] }>();
  private readonly outgoing = new Set<string>();
  private sending: Promise<void> = Promise.resolve();
  /** When each session file was last looked at and what it was then. */
  private readonly published = new Map<string, { stamp: string; at: number }>();

  constructor(private readonly client: MeshClient, private readonly store: Store, private readonly shelf: Shelf) {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
  }

  async tick(): Promise<void> {
    if (this.busy || this.stopped || this.client.status !== "online") return;
    this.busy = true;
    try {
      const leads = this.leads();
      if (leads.get(this.shelf.device.pub) !== this.client.id) return;
      leads.delete(this.shelf.device.pub);
      await this.publish();
      const entries = this.shelf.entries();
      const have = new Map(entries.map(({ key, at }) => [key, at]));
      for (const id of [...this.told.keys(), ...this.offers.keys()]) {
        if ([...leads.values()].includes(id)) continue;
        this.told.delete(id);
        this.offers.delete(id);
      }
      for (const [device, id] of leads) {
        const items = entries.filter(({ key, audience }) => audience.includes(device) && !key.startsWith(device))
          .slice(0, ITEMS_MAX).map(({ key, at }): [string, number] => [key, at]);
        const text = JSON.stringify(items);
        if (text !== (this.told.get(id) ?? "[]")) {
          await this.say(id, { t: "have", items });
          this.told.set(id, text);
        }
        await this.ask(id, have);
      }
    } catch {
      // The connection went away in between, or a file was being replaced. The next tick tries again.
    } finally {
      this.busy = false;
    }
  }

  /** Called with what an approved device sent. */
  receive(from: Peer, value: unknown): void {
    const frame = value as Partial<Frame> | null;
    switch (frame?.t) {
      case "have":
        if (Array.isArray(frame.items)) {
          this.offers.set(from.id, new Map(frame.items.slice(0, ITEMS_MAX)
            .filter((item) => Array.isArray(item) && PEER_PATTERN.test(String(item[0])) && Number.isSafeInteger(item[1]))));
          void this.tick();
        }
        return;
      case "want":
        for (const key of Array.isArray(frame.keys) ? frame.keys.slice(0, ITEMS_MAX) : []) {
          if (typeof key === "string" && PEER_PATTERN.test(key)) this.queue(from, key);
        }
        return;
      case "part":
        return this.piece(from, frame as Extract<Frame, { t: "part" }>);
    }
  }

  /** Per approved device, the session that speaks for it: the one with the lowest id. */
  private leads(): Map<string, string> {
    const leads = new Map([[this.shelf.device.pub, this.client.id]]);
    for (const peer of this.client.peers()) {
      if (!peer.keeps || !this.client.isTrusted(peer)) continue;
      const lead = leads.get(peer.device);
      if (!lead || peer.id < lead) leads.set(peer.device, peer.id);
    }
    return leads;
  }

  private async publish(): Promise<void> {
    for (const [key, file] of Object.entries(this.store.config().shared)) {
      const stat = statSync(file, { throwIfNoEntry: false });
      if (!stat) continue; // Deleted here. What was shared stays until it expires.
      const audience = Object.keys(this.store.config().trusted).join();
      const stamp = `${stat.mtimeMs} ${stat.size} ${audience}`;
      const last = this.published.get(key);
      const quiet = Date.now() - stat.mtimeMs > QUIET_MS;
      if (last?.stamp === stamp || (last && !quiet && Date.now() - last.at < BUSY_MS)) continue;
      this.published.set(key, { stamp, at: Date.now() });
      // It may have moved into an excluded folder since: then it is no longer shared.
      await this.shelf.publish(key, file).catch((error: unknown) => {
        if (error instanceof ExcludedError) return this.shelf.unshare(key);
        this.published.delete(key); // Being written, perhaps: look again.
      });
    }
  }

  private async ask(id: string, have: Map<string, number>): Promise<void> {
    for (const [key, { since }] of this.incoming) if (Date.now() - since > ANSWER_MS) this.incoming.delete(key);
    const keys: string[] = [];
    for (const [key, at] of this.offers.get(id) ?? []) {
      if (this.incoming.size >= 5) break;
      if (at <= (have.get(key) ?? 0) || this.incoming.has(key) || key.startsWith(this.shelf.device.pub)) continue;
      this.incoming.set(key, { from: id, since: Date.now(), at, parts: [] });
      keys.push(key);
    }
    if (keys.length) await this.say(id, { t: "want", keys });
  }

  private queue(to: Peer, key: string): void {
    const job = `${to.id} ${key}`;
    if (this.outgoing.has(job)) return;
    this.outgoing.add(job);
    this.sending = this.sending.then(async () => {
      const record = this.shelf.read(key);
      if (this.stopped || !record?.audience.includes(to.device)) return;
      const text = JSON.stringify(record);
      const of = Math.ceil(text.length / PART);
      for (let n = 0; n < of; n++) {
        await this.say(to.id, { t: "part", key, at: record.at, n, of, data: text.slice(n * PART, (n + 1) * PART) });
        await Bun.sleep(PART_EVERY_MS);
      }
    }).catch(() => {}).finally(() => void this.outgoing.delete(job));
  }

  private piece(from: Peer, { key, at, n, of, data }: Extract<Frame, { t: "part" }>): void {
    const job = this.incoming.get(key);
    if (job?.from !== from.id || typeof data !== "string" || data.length > PART) return;
    if (!Number.isInteger(of) || of < 1 || of > PARTS_MAX || n !== (at === job.at ? job.parts.length : 0)) return;
    if (at !== job.at) Object.assign(job, { at, parts: [] }); // It changed since it was offered.
    job.parts.push(data);
    job.since = Date.now();
    if (job.parts.length < of) return;
    this.incoming.delete(key);
    let record: unknown;
    try {
      record = JSON.parse(job.parts.join(""));
    } catch {
      return;
    }
    void this.shelf.accept(record).then((taken) => {
      // Refused: do not ask for the same one again and again.
      if (!taken) this.offers.get(from.id)?.delete(key);
      else void this.tick();
    }).catch(() => {});
  }

  private say(to: string, frame: Frame): Promise<void> {
    return this.client.share(to, frame);
  }
}
