/**
 * Keeps shared sessions the same on all approved devices. One session per
 * device does this for all of them: they share the folder it works on.
 */
import { statSync } from "node:fs";
import type { MeshClient, Peer } from "./client";
import { PEER_PATTERN } from "./protocol";
import { BODY_MAX, ExcludedError, KEEP_MS, type Shelf } from "./share";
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
  /** Records asked for, by sender and key: when, and the pieces so far. */
  private readonly incoming = new Map<string, { from: string; key: string; since: number; at: number; parts: string[] }>();
  private readonly outgoing = new Set<string>();
  /** One lane per device, so that one that asks a lot does not hold up the others. */
  private readonly lanes = new Map<string, Promise<void>>();
  /** When each session file was last looked at and what it was then. */
  private readonly published = new Map<string, { stamp: string; at: number; ok: boolean }>();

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
      for (const [job, { from }] of this.incoming) if (![...leads.values()].includes(from)) this.incoming.delete(job);
      for (const [device, id] of leads) {
        const items = entries.filter(({ key, audience }) => audience.includes(device) && !key.startsWith(device))
          .slice(0, ITEMS_MAX).map(({ key, at }): [string, number] => [key, at]);
        const text = JSON.stringify(items);
        try {
          if (text !== (this.told.get(id) ?? "[]")) {
            await this.say(id, { t: "have", items });
            this.told.set(id, text);
          }
          await this.ask(id, have);
        } catch {
          // This device only: the others still get theirs.
        }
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
    const { shared, trusted, excluded } = this.store.config();
    for (const [key, { file, folders }] of Object.entries(shared)) {
      try {
        const stat = statSync(file, { throwIfNoEntry: false });
        const stamp = JSON.stringify([stat?.mtimeMs, stat?.size, file, folders, Object.keys(trusted), excluded, stat && Date.now() - stat.mtimeMs > KEEP_MS]);
        const last = this.published.get(key);
        const quiet = !stat || Date.now() - stat.mtimeMs > QUIET_MS;
        const wait = last && !(quiet && last.ok) ? BUSY_MS : 0;
        if ((last?.ok && last.stamp === stamp) || (last && Date.now() - last.at < wait)) continue;
        this.published.set(key, { stamp, at: Date.now(), ok: false });
        try {
          await this.shelf.publish(key);
        } catch (error) {
          // It worked in an excluded folder, so it is no longer shared.
          if (!(error instanceof ExcludedError)) throw error;
          await this.shelf.unshare(key);
        }
        this.published.get(key)!.ok = true;
      } catch {
        // Being written, too large, or out of reach. Tried again in a minute.
      }
    }
  }

  private async ask(id: string, have: Map<string, number>): Promise<void> {
    const offers = this.offers.get(id);
    if (!offers) return;
    let open = 0;
    for (const [job, { from, key, since }] of this.incoming) {
      if (from !== id) continue;
      if (Date.now() - since <= ANSWER_MS) open++;
      else {
        // Lost on the way, or the sender is busy: asked again after the others.
        this.incoming.delete(job);
        const at = offers.get(key);
        offers.delete(key);
        if (at !== undefined) offers.set(key, at);
      }
    }
    const keys: string[] = [];
    for (const [key, at] of offers) {
      if (open >= 3) break;
      const job = `${id} ${key}`;
      if (at <= (have.get(key) ?? 0) || this.incoming.has(job) || key.startsWith(this.shelf.device.pub)) continue;
      this.incoming.set(job, { from: id, key, since: Date.now(), at, parts: [] });
      keys.push(key);
      open++;
    }
    if (keys.length) await this.say(id, { t: "want", keys });
  }

  private queue(to: Peer, key: string): void {
    const job = `${to.id} ${key}`;
    if (this.outgoing.has(job)) return;
    this.outgoing.add(job);
    const lane = (this.lanes.get(to.device) ?? Promise.resolve()).then(async () => {
      const record = this.shelf.read(key);
      if (this.stopped || !record?.audience.includes(to.device)) return;
      const text = JSON.stringify(record);
      const of = Math.ceil(text.length / PART);
      for (let n = 0; n < of; n++) {
        await this.say(to.id, { t: "part", key, at: record.at, n, of, data: text.slice(n * PART, (n + 1) * PART) });
        await Bun.sleep(PART_EVERY_MS * this.lanes.size);
      }
    }).catch(() => {}).finally(() => {
      this.outgoing.delete(job);
      if (this.lanes.get(to.device) === lane) this.lanes.delete(to.device);
    });
    this.lanes.set(to.device, lane);
  }

  private piece(from: Peer, { key, at, n, of, data }: Extract<Frame, { t: "part" }>): void {
    const job = this.incoming.get(`${from.id} ${key}`);
    if (!job || typeof data !== "string" || data.length > PART) return;
    if (!Number.isInteger(of) || of < 1 || of > PARTS_MAX || n !== (at === job.at ? job.parts.length : 0)) return;
    if (at !== job.at) Object.assign(job, { at, parts: [] }); // It changed since it was offered.
    job.parts.push(data);
    // It sends one after the other, in the order asked: the ones after this wait
    // for it. The ones before it that are still open got lost, and run out.
    let after = false;
    for (const other of this.incoming.values()) {
      after ||= other === job;
      if (after && other.from === from.id) other.since = Date.now();
    }
    if (job.parts.length < of) return;
    this.incoming.delete(`${from.id} ${key}`);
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
    }).catch(() => {
      // It could not be saved: a while until the next try.
      this.incoming.set(`${from.id} ${key}`, { ...job, since: Date.now(), parts: [] });
    });
  }

  private say(to: string, frame: Frame): Promise<void> {
    return this.client.share(to, frame);
  }
}
