/**
 * `mesh watch`: the state of the mesh as JSON lines, for a panel. Commands come
 * as JSON lines on stdin, so that a panel needs one process and one connection:
 *   {"send": {"to": ID, "text": TEXT}}   to an agent; the answer repeats an "n" given with it
 *   {"chat": ID}                          follow an agent's chat; null to stop
 *   {"read": ID}                          a shared session
 *   {"paste": ID}                          keeps the image on the clipboard, for a message to that agent that
 *                                          names it, as in [image:NAME], or [file:NAME] for a name with a "/";
 *   {"attach": {"to": ID, "files": [PATH]}}  the same for files; without "files" the user picks them,
 *                                          with "page" in a tab that runs `mesh attach ID`;
 *   {"places": DEVICE}                     where agents can start on another device;
 *   {"browse": {"device": DEVICE, "path": PATH}}  the folders in that one there; "" for the home folder;
 *   {"begin": {"device": DEVICE, "program": ID, "repos": [{"folder": FOLDER}, {"clone": REPOSITORY}]}};
 *   {"reopen": {"device": DEVICE, "session": SESSION}}  closes an agent and opens its session again;
 *   {"rename": {"from": NAME, "to": NAME}} what this device calls another one;
 *   {"answer": {"id": ID, "allow": true}} may that agent on another device read that session;
 *   {"user": NAME}                        what agents call the user;
 *   {"set": {"to": ID, "model": MODEL}}   or "effort", or "share": true or false;
 *                                         with the "session" that the detail named
 */
import { readFileSync, statSync } from "node:fs";
import { WATCH_MS, type SpawnRequest, type Wait, type WaitAnswer } from "./activity";
import { hasAgent, KEEPER, MeshClient, MONITOR, type Peer } from "./client";
import { cleanDetail, isOutdated, type Change } from "./detail";
import { cleanName, cleanText, cleanUser } from "./guard";
import { fingerprint, openInvite, type Store } from "./store";
import { type Attached, clipboardImage, Images, imagesIn, IMAGES_MAX, openFile, pickFiles } from "./images";
import { ATTACH_MS, takeAttached } from "./attach";
import { Answering } from "./local";
import { browse as browseHere, cleanBrowsed, cleanPlaces, StartHost, type Wish } from "./places";
import { reopen as openAgain } from "./reopen";
import { cleanLook, lookOf, type Look } from "./look";
import { cleanTurns, Shelf, type Turn } from "./share";
import type { Subagent, SubagentStatus } from "./subagents";
import { isClone, newerVersion } from "./update";
import { cleanUsage, type Usage } from "./usage";

const EVERY_MS = 1_000;

function cleanProgress(value: unknown): { done: number; total: number } | null {
  const { done, total } = (value ?? {}) as { done?: unknown; total?: unknown };
  return Number.isInteger(done) && Number.isInteger(total) && (total as number) > 0 ? { done: done as number, total: total as number } : null;
}

const line = (value: unknown, max: number) => cleanText(String(value ?? "")).replace(/\s+/g, " ").trim().slice(0, max);

const SUBAGENTS_MAX = 16;
const STATUSES: SubagentStatus[] = ["running", "done", "failed", "aborted"];

/** Exactly what the panel draws of each, and no more of them than it shows. */
function cleanSubagents(value: unknown): Subagent[] {
  if (!Array.isArray(value)) return [];
  const number = (given: unknown, max: number) => (typeof given === "number" && Number.isFinite(given) && given >= 0 ? Math.min(given, max) : undefined);
  return value.slice(0, SUBAGENTS_MAX).flatMap((item: unknown) => {
    const { id, key, agent, task, status, depth, tool, model, tools, context, cost, started, ended } = (item ?? {}) as Record<string, unknown>;
    const name = line(id, 48);
    if (!name || !STATUSES.includes(status as SubagentStatus)) return [];
    const { name: toolName, intent } = (tool ?? {}) as { name?: unknown; intent?: unknown };
    return [{
      // One of an older mesh has no key: its name is one within its parent.
      id: name, key: typeof key === "string" && /^[\w.-]{1,64}$/.test(key) ? key : name, agent: line(agent, 32), task: line(task, 160), status: status as SubagentStatus,
      depth: Math.floor(number(depth, 6) ?? 0), tools: Math.floor(number(tools, 1e6) ?? 0),
      ...(toolName ? { tool: { name: line(toolName, 32), intent: line(intent, 120) } } : {}),
      ...(model ? { model: line(model, 60) } : {}),
      context: number(context, 1), cost: number(cost, 1e6), started: number(started, 1e15) ?? 0, ended: number(ended, 1e15),
    }];
  });
}

const WAITS_MAX = 8;
const ANSWERS: WaitAnswer[] = ["once", "session", "deny"];

/** What it waits for the user to answer. Answers only from an agent of this device, which alone takes them. */
function cleanWaits(value: unknown, own: boolean): Wait[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, WAITS_MAX).flatMap((item: unknown) => {
    const { id, kind, text, answers, options } = (item ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || !/^[\w.:-]{1,100}$/.test(id) || (kind !== "approval" && kind !== "ask")) return [];
    const given = own && kind === "approval" && Array.isArray(answers) ? ANSWERS.filter((answer) => answers.includes(answer)) : [];
    const offered = kind === "ask" && Array.isArray(options) ? options.slice(0, 8).map((option) => line(option, 80)).filter(Boolean) : [];
    return [{ id, kind, text: line(text, 400), ...(given.length ? { answers: given } : {}), ...(offered.length ? { options: offered } : {}) }];
  });
}

function cleanRepo(value: unknown): { repo: string; branch: string } {
  const { name, branch } = (value ?? {}) as { name?: unknown; branch?: unknown };
  return { repo: line(name, 80), branch: line(branch, 80) };
}

/** How often the panel looks for a newer mesh. */
const UPDATE_MS = 6 * 60 * 60_000;

export async function watch(store: Store, invite: string): Promise<never> {
  const [room, device] = await Promise.all([openInvite(invite), store.device()]);
  const label = store.currentLabel() ?? "";
  const shelf = new Shelf(store, device);
  const doing = new Map<string, {
    state: string; task: string; since: number; usage: Usage | null; doing: string; progress: { done: number; total: number } | null; subagents: Subagent[];
    repo: string; branch: string; look: Look; spawn: SpawnRequest | null; waits: Wait[]; pane: string;
  }>();
  /** When an agent left. One that is soon back, as after a new name, tells only what changed since. */
  const gone = new Map<string, number>();
  /** Those that sent a look. Others run a version that cannot change it. */
  const dressable = new Set<string>();
  const asked = new Map<string, number>();
  // Text cut in the middle of an emoji is no valid text, and the panel would drop the whole line.
  const print = (value: object) =>
    console.log(JSON.stringify(value, (_, part: unknown) => (typeof part === "string" ? part.toWellFormed() : part)));
  // Whether a newer mesh is out, for the panel to offer. A clone is its owner's to update.
  if (!isClone()) {
    const check = () => void newerVersion().then((newer) => newer && print({ update: newer }), () => {});
    check();
    setInterval(check, UPDATE_MS).unref();
  }
  const noteOf = async (pub: string) =>
    pub === device.pub ? "this device" : store.config().trusted[pub] || (await fingerprint(pub));
  /** Says from which device each message came: a name alone could be anybody's. */
  const placed = (turns: Turn[], here: boolean) =>
    Promise.all(turns.map(async (turn) => {
      if (turn.peer) return { ...turn, device: await noteOf(turn.peer.split(".")[0]!) };
      // An agent here from before 0.7.1 does not say. It is most likely the user's own.
      return here && turn.from?.startsWith("panel-") ? { ...turn, device: "this device" } : turn;
    }));
  /** What the open chat has in its file. */
  let said: { of: string; private: boolean; turns: Turn[] } | null = null;
  // One after the other, or an older state of a chat could be printed last.
  let chats = Promise.resolve();
  const printChat = <T extends { turns: Turn[] }>(kind: "chat" | "read", chat: T, here: boolean) =>
    void (chats = chats.then(async () => print({ [kind]: { ...chat, turns: await placed(chat.turns, here) } })).catch(() => {}));

  const host = new StartHost(store, async (to, data) => client.share(to.id, data));
  const answering = new Answering(store, (to, data) => client.share(to, data), noteOf, () => void show());
  const images = new Images(store.dir, device.pub, (to, data) => client.share(to, data));
  const client = new MeshClient({
    room, device, name: "panel", kind: MONITOR, folder: "panel", user: cleanUser(store.config().user),
    isTrusted: (pub) => pub in store.config().trusted,
    onMessage: () => {},
    onShare(from, data, sentAt) {
      if (host.receive(from, data, sentAt) || answering.receive(from, data, sentAt) || images.receive(from, data)) return;
      const { t, state, task, usage, doing: now, progress, subagents, repo, look, spawn, waits, pane, ok, text, turns, writing, private: hidden } = (data ?? {}) as Record<string, unknown>;
      if ((t === "chat" || t === "writing") && from.id === open) {
        if (t === "chat") said = { of: from.id, private: hidden === true, turns: cleanTurns(turns) };
        // The turns come first, but another chat can have been open in between.
        if (said?.of !== from.id) return;
        // Done, but not in its file yet: that comes next. Until then it stays as it is.
        if (t === "writing" && !text) return;
        const written = cleanTurns([{ role: "agent", text: t === "chat" ? writing : text, live: true }]);
        return printChat("chat", { id: from.id, private: said.private, turns: withAnswer(said.turns, written[0]) }, from.device === device.pub);
      }
      if (t === "detail" && from.id === open) return print({ detail: { id: from.id, outdated: isOutdated(data), ...cleanDetail(data) } });
      if (t === "here") return void noteOf(from.device).then((name) => print({ places: { device: name, there: true, ...cleanPlaces(data) } }));
      if (t === "folders") return void noteOf(from.device).then((name) => print({ browsed: { device: name, ...cleanBrowsed(data) } }));
      if (t === "begun") return print({ begun: { ok: ok === true, text: line(text, 300) } });
      if (t === "reopened") return print({ reopened: { ok: ok === true, text: line(text, 300) } });
      if (t === "changed") return print({ changed: { id: from.id, ok: ok === true, text: line(text, 200), ...(typeof spawn === "string" ? { spawn } : {}) } });
      if (t !== "activity" || (state !== "working" && state !== "idle" && state !== "online")) return;
      const known = doing.get(from.id);
      // How long it was so before this panel asked, nobody said.
      const since = !known ? 0 : known.state === state ? known.since : Date.now();
      const shown = cleanLook(look ?? {}, lookOf(from.id))!;
      if (look) dressable.add(from.id);
      const own = from.device === device.pub;
      doing.set(from.id, {
        state, task: line(task, 120), since, usage: cleanUsage(usage), doing: line(now, 200), progress: cleanProgress(progress), subagents: cleanSubagents(subagents), ...cleanRepo(repo), look: shown,
        spawn: own ? cleanSpawn(spawn) : null, waits: cleanWaits(waits, own), pane: own && typeof pane === "string" && /^\d{1,20}$/.test(pane) ? pane : "",
      });
      void show();
    },
  });
  client.start();

  const describe = (peer: Peer, given: Record<string, Look>) => {
    const approved = client.isTrusted(peer);
    const note = peer.device === device.pub ? "this device" : store.config().trusted[peer.device] || peer.fingerprint;
    // A stranger chose its own name, so it is not shown.
    if (!approved) return { id: peer.id, approved, device: peer.fingerprint, fingerprint: peer.fingerprint };
    const now = doing.get(peer.id) ?? { state: "unknown", task: "", since: 0, usage: null, doing: "", progress: null, subagents: [], repo: "", branch: "", look: lookOf(peer.id), spawn: null, waits: [], pane: "" };
    return { id: peer.id, approved, name: peer.name, kind: peer.kind, folder: peer.folder, device: note, fingerprint: peer.fingerprint, dressable: dressable.has(peer.id), ...now, ...(dressable.has(peer.id) ? {} : { look: cleanLook(given[peer.id] ?? {}, now.look)! }) };
  };

  let open: string | null = null;
  const ask = (id: string) => {
    asked.set(id, Date.now());
    client.share(id, { t: "watch", chat: id === open }).catch(() => void asked.delete(id));
  };

  let last = "";
  let showing = false;
  let again = false;
  const show = async () => {
    if (showing) return void (again = true);
    showing = true;
    try {
      await look();
    } catch {
      // A file being replaced. The next look tries again.
    } finally {
      showing = false;
    }
    if (again) {
      again = false;
      void show();
    }
  };
  const look = async () => {
    const peers = client.peers();
    const online = new Set(peers.map(({ id }) => id));
    for (const id of asked.keys()) if (!online.has(id)) asked.delete(id);
    for (const id of doing.keys()) {
      if (online.has(id)) gone.delete(id);
      else if (!gone.has(id)) gone.set(id, Date.now());
      else if (Date.now() - gone.get(id)! > WATCH_MS) {
        doing.delete(id);
        gone.delete(id);
      }
    }
    for (const peer of peers) {
      if (!hasAgent(peer) || !client.isTrusted(peer) || Date.now() - (asked.get(peer.id) ?? 0) < WATCH_MS / 2) continue;
      ask(peer.id);
    }
    const devices = await Promise.all(Object.keys(store.config().trusted).map(noteOf));
    const { looks: given } = store.config();
    const state = {
      devices, user: cleanUser(store.config().user),
      chats: store.config().chats === true, room: label, status: client.status, reason: client.reason ?? "", fingerprint: await fingerprint(device.pub),
      agents: peers.filter(hasAgent).map((peer) => describe(peer, given)),
      keepers: peers.filter((peer) => peer.kind === KEEPER && client.isTrusted(peer)).map((peer) => describe(peer, given)),
      sessions: await shelf.summaries(),
      asks: answering.list(),
    };
    const text = JSON.stringify(state);
    if (text !== last) print(state);
    last = text;
  };

  /** The agent whose message gets what `mesh attach` takes in. */
  const awaited = { to: "", until: 0 };
  /** Tells the panel the name of what goes with a message to that agent. */
  const tell = async (to: string, name: string) => {
    const file = images.path(name);
    if (!file) return print({ pasted: { to, name: "" } });
    // Only an image has sides.
    const sides = await new Bun.Image(readFileSync(file)).metadata().catch(() => null);
    print({ pasted: { to, name, size: statSync(file).size, ...(name.includes("/") ? {} : { width: sides?.width, height: sides?.height }) } });
  };
  const take = async (to: string, from: () => Promise<Attached | null>) => {
    try {
      const found = await from();
      await tell(to, found ? images.save(found) : "");
    } catch (error) {
      print({ pasted: { to, error: error instanceof Error ? error.message : String(error) } });
    }
  };

  const run = async (input: string) => {
    const { send, answer, chat, read, set, user, rename, places, begin, reopen, browse, paste, attach } = JSON.parse(input) as {
      send?: { to: string; text: string; n?: number }; answer?: { id: string; allow: boolean }; chat?: string | null; read?: string; set?: Change & { to: string }; user?: string; rename?: { from: string; to: string };
      places?: string; begin?: Wish & { device: string }; reopen?: { device: string; session: string }; browse?: { device: string; path: string };
      paste?: string; attach?: { to: string; files?: string[]; page?: boolean };
    };
    if (answer) await answering.decide(answer.id, answer.allow === true);
    if (chat !== undefined && chat !== open) {
      const before = open;
      open = chat;
      for (const id of [before, open]) if (id) ask(id);
    }
    const other = places ?? begin?.device ?? reopen?.device ?? browse?.device;
    const path = typeof browse?.path === "string" ? browse.path : "";
    if (browse && other === "this device") {
      print({ browsed: { device: other, ...(await browseHere(store, path)) } });
    } else if (reopen && other === "this device") {
      await openAgain(store.dir, reopen.session).then((text) => print({ reopened: { ok: true, text } }),
        (error: unknown) => print({ reopened: { ok: false, text: error instanceof Error ? error.message : String(error) } }));
    } else if (other === "this device") {
      // The panel opens the tab itself: it knows in which window.
      if (!begin) print({ places: { device: other, there: true, ...(await host.places()) } });
      else await host.prepare({ ...begin }).then((launch) => print({ begun: { ok: true, text: "", ...launch } }),
        (error: unknown) => print({ begun: { ok: false, text: error instanceof Error ? error.message : String(error) } }));
    } else if (other !== undefined) {
      // What is always on answers first, else an open panel there.
      const found: Peer[] = [];
      for (const peer of client.peers()) {
        if (!hasAgent(peer) && client.isTrusted(peer) && (await noteOf(peer.device)) === other) found.push(peer);
      }
      const runner = found.find(({ kind }) => kind === KEEPER) ?? found[0];
      const { device: _, ...what } = begin ?? { device: "" };
      if (!runner) {
        print(reopen ? { reopened: { ok: false, text: `Nothing of the mesh runs on ${other} that could do this. Type /restart in the agent there.` } }
          : begin ? { begun: { ok: false, text: `${other} is not online` } }
          : browse ? { browsed: { device: other, ...cleanBrowsed({ path, error: `${other} is not online` }) } }
          : { places: { device: other, there: false, ...cleanPlaces(null) } });
      } else {
        await client.share(runner.id, reopen ? { t: "reopen", session: reopen.session } : begin ? { t: "begin", ...what } : browse ? { t: "browse", path } : { t: "places" });
      }
    }
    if (rename) {
      const names = new Map<string, string>();
      for (const pub of Object.keys(store.config().trusted)) names.set(await noteOf(pub), pub);
      const pub = names.get(rename.from);
      const name = cleanName(rename.to, 24);
      // Two devices with one name could not be told apart.
      if (pub && !names.has(name)) store.update((config) => void (config.trusted[pub] = name));
      await show();
    }
    if (user !== undefined) {
      store.update((config) => void (config.user = cleanUser(user)));
      client.setUser(cleanUser(user));
    }
    if (paste !== undefined) {
      await take(paste, async () => {
        const bytes = await clipboardImage();
        return bytes && { bytes };
      });
    }
    if (attach) {
      // Without files, the user picks them.
      const files = attach.files ?? (attach.page ? null : await pickFiles());
      if (!files) {
        // No window for files here, or the user is at a phone: a page in a tab takes them.
        takeAttached(store.dir, attach.to); // Left from one that nobody waited for.
        Object.assign(awaited, { to: attach.to, until: Date.now() + ATTACH_MS });
        return print({ pasted: { to: attach.to, page: true } });
      }
      for (const file of files.slice(0, IMAGES_MAX)) await take(attach.to, () => openFile(file));
    }
    if (send) {
      try {
        const names = imagesIn(send.text);
        const to = names.length > 0 ? client.peers().find(({ id }) => id === send.to) : undefined;
        if (names.length > 0 && !to) throw new Error("That agent is offline, so it cannot take images or files now");
        for (const name of names) await images.send(to!, name);
        const { state } = await client.send(send.to, send.text);
        print({ sent: { to: send.to, n: send.n, ok: true, text: state === "delivered" ? "Delivered" : "Waiting until the agent is back" } });
      } catch (error) {
        print({ sent: { to: send.to, n: send.n, ok: false, text: error instanceof Error ? error.message : String(error) } });
      }
    }
    if (set) {
      const { to, ...change } = set;
      // It cannot keep a look itself, so this device does, for as long as the agent runs.
      if (change.look && !dressable.has(to)) {
        store.keepLook(to, cleanLook(change.look, lookOf(to))!);
        await show();
        return;
      }
      await client.share(to, { t: "set", ...change }).catch((error: unknown) =>
        print({ changed: { id: to, ok: false, text: error instanceof Error ? error.message : String(error) } }));
    }
    if (read) {
      try {
        printChat("read", shelf.recent(read), false);
      } catch {
        // It is gone, which the list shows too.
      }
    }
  };

  void (async () => {
    let rest = "";
    const decoder = new TextDecoder();
    for await (const chunk of Bun.stdin.stream()) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop()!;
      for (const input of lines) if (input.trim()) void run(input).catch(() => {});
    }
    // The panel closed.
    client.stop();
    process.exit(0);
  })();
  for (;; await Bun.sleep(EVERY_MS)) {
    if (Date.now() < awaited.until) {
      const { to } = awaited;
      for (const name of takeAttached(store.dir, to)) await tell(to, name);
    }
    await show();
  }
}

/** The answer being written goes on in the turn it will be part of, so nothing moves when it is done. */
function withAnswer(turns: Turn[], answer: Turn | undefined): Turn[] {
  if (!answer?.text) return turns;
  const last = turns.at(-1);
  if (last?.role !== "agent" || last.to) return [...turns, answer];
  return [...turns.slice(0, -1), { ...last, text: [last.text, answer.text].filter(Boolean).join("\n\n"), live: true }];
}

/** Shown to the user, and started if they allow it: exactly this. */
function cleanSpawn(value: unknown): SpawnRequest | null {
  if (typeof value !== "object" || value === null) return null;
  const { id, name, task, folder, program, profile, model } = value as Record<string, unknown>;
  if (![id, name, task, folder, program, profile, model].every((part) => typeof part === "string")) return null;
  return {
    id: id as string, name: cleanName(name as string, 24), task: cleanText(task as string).slice(0, 4_000), folder: cleanText(folder as string),
    program: program as string, profile: profile as string,
    // It goes on a command line.
    model: /^\w[\w.:/@-]*$/.test(model as string) ? (model as string) : "",
  };
}
