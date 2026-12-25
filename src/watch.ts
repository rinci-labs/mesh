/**
 * `mesh watch`: the state of the mesh as JSON lines, for a panel. Commands come
 * as JSON lines on stdin, so that a panel needs one process and one connection:
 *   {"send": {"to": ID, "text": TEXT}}   to an agent
 *   {"chat": ID}                          follow an agent's chat; null to stop
 *   {"read": ID}                          a shared session
 */
import { WATCH_MS } from "./activity";
import { hasAgent, KEEPER, MeshClient, MONITOR, type Peer } from "./client";
import { cleanText } from "./guard";
import { fingerprint, openInvite, type Store } from "./store";
import { cleanTurns, Shelf } from "./share";
import { cleanUsage, type Usage } from "./usage";

const EVERY_MS = 1_000;

export async function watch(store: Store, invite: string): Promise<never> {
  const [room, device] = await Promise.all([openInvite(invite), store.device()]);
  const label = store.currentLabel() ?? "";
  const shelf = new Shelf(store, device);
  const doing = new Map<string, { state: string; task: string; since: number; usage: Usage | null }>();
  const asked = new Map<string, number>();
  const print = (value: object) => console.log(JSON.stringify(value));

  const client = new MeshClient({
    room, device, name: "panel", kind: MONITOR, folder: "panel",
    isTrusted: (pub) => pub in store.config().trusted,
    onMessage: () => {},
    onShare(from, data) {
      const { t, state, task, usage, turns, private: hidden } = (data ?? {}) as Record<string, unknown>;
      if (t === "chat" && from.id === open) return print({ chat: { id: from.id, private: hidden === true, turns: cleanTurns(turns) } });
      if (t !== "activity" || (state !== "working" && state !== "idle")) return;
      const known = doing.get(from.id);
      // How long it was so before this panel asked, nobody said.
      const since = !known ? 0 : known.state === state ? known.since : Date.now();
      doing.set(from.id, { state, task: cleanText(String(task ?? "")).replace(/\s+/g, " ").slice(0, 120), since, usage: cleanUsage(usage) });
    },
  });
  client.start();

  const describe = (peer: Peer) => {
    const approved = client.isTrusted(peer);
    const note = peer.device === device.pub ? "this device" : store.config().trusted[peer.device] || peer.fingerprint;
    // A stranger chose its own name, so it is not shown.
    if (!approved) return { id: peer.id, approved, device: peer.fingerprint, fingerprint: peer.fingerprint };
    const now = doing.get(peer.id) ?? { state: "unknown", task: "", since: 0, usage: null };
    return { id: peer.id, approved, name: peer.name, kind: peer.kind, folder: peer.folder, device: note, fingerprint: peer.fingerprint, ...now };
  };

  let open: string | null = null;
  const ask = (id: string) => {
    asked.set(id, Date.now());
    client.share(id, { t: "watch", chat: id === open }).catch(() => void asked.delete(id));
  };

  let last = "";
  const show = async () => {
    const peers = client.peers();
    const online = new Set(peers.map(({ id }) => id));
    for (const id of [...doing.keys(), ...asked.keys()]) {
      if (online.has(id)) continue;
      doing.delete(id);
      asked.delete(id);
    }
    for (const peer of peers) {
      if (!hasAgent(peer) || !client.isTrusted(peer) || Date.now() - (asked.get(peer.id) ?? 0) < WATCH_MS / 2) continue;
      ask(peer.id);
    }
    const state = {
      room: label, status: client.status, reason: client.reason ?? "", fingerprint: await fingerprint(device.pub),
      agents: peers.filter(hasAgent).map(describe),
      keepers: peers.filter((peer) => peer.kind === KEEPER && client.isTrusted(peer)).map(describe),
      sessions: await shelf.summaries(),
    };
    const text = JSON.stringify(state);
    if (text !== last) print(state);
    last = text;
  };

  const run = async (line: string) => {
    const { send, chat, read } = JSON.parse(line) as { send?: { to: string; text: string }; chat?: string | null; read?: string };
    if (chat !== undefined && chat !== open) {
      const before = open;
      open = chat;
      for (const id of [before, open]) if (id) ask(id);
    }
    if (send) {
      try {
        const { state } = await client.send(send.to, send.text);
        print({ sent: { to: send.to, ok: true, text: state === "delivered" ? "Delivered" : "Queued until the agent is back" } });
      } catch (error) {
        print({ sent: { to: send.to, ok: false, text: error instanceof Error ? error.message : String(error) } });
      }
    }
    if (read) {
      try {
        print({ read: shelf.recent(read) });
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
      for (const line of lines) if (line.trim()) void run(line).catch(() => {});
    }
    // The panel closed.
    client.stop();
    process.exit(0);
  })();
  for (;; await Bun.sleep(EVERY_MS)) await show().catch(() => {});
}
