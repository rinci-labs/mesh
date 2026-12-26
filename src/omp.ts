/** omp extension: messages from other agents arrive in the running session. */
import { readFileSync } from "node:fs";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { MONITOR } from "./client";
import type { Wait, WaitAnswer } from "./activity";
import { cleanText, INSTRUCTIONS, redact, SESSIONS_TOOL, SPAWN_TOOL } from "./guard";
import { guideText } from "./guide";
import { withoutNames } from "./images";
import type { Change, Detail, Task } from "./detail";
import { notePane } from "./reopen";
import { Store } from "./store";
import { action, FOLDER_ENTRY, sharedText, shortId } from "./share";
import { subagents } from "./subagents";
import { OmpLimits, type Usage } from "./usage";
import { MAX_WAIT_SECONDS, MeshSession, type SendArguments, type SpawnArguments } from "./session";

const WAIT_TEXT_MAX = 400;
const shown = (text: string) => redact(cleanText(text)).replace(/\s+/g, " ").trim().slice(0, WAIT_TEXT_MAX);

const OPTIONS_MAX = 8;
const plain = (html: string) => html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, "\n").replace(/<[^>]*>/g, "\n")
  .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&");

/** The question of an `ask` form, without the markup, and the choices it offers: a panel shows them to pick from. */
function question(args: unknown, intent: string | undefined): Pick<Wait, "text" | "options"> {
  const { html } = (typeof args === "object" && args !== null ? args : {}) as { html?: unknown };
  const form = typeof html === "string" ? html : "";
  const first = plain(form).split("\n").map((line) => line.trim()).find(Boolean) ?? "";
  // A choice is the label around a radio button or a box to tick, or an option of a list.
  const choices = [
    ...[...form.matchAll(/<label\b[^>]*>([\s\S]*?)<\/label>/gi)].filter(([, inner]) => /<input\b[^>]*type\s*=\s*["']?(?:radio|checkbox)/i.test(inner!)).map(([, inner]) => inner!),
    ...[...form.matchAll(/<option\b[^>]*>([\s\S]*?)<\/option>/gi)].map(([, inner]) => inner!),
  ].map((inner) => shown(plain(inner)).slice(0, 80)).filter(Boolean);
  const options = [...new Set(choices)].slice(0, OPTIONS_MAX);
  return { text: shown(first || intent || "It asks you something"), ...(options.length ? { options } : {}) };
}

export default function mesh(pi: ExtensionAPI) {
  const z = pi.zod;
  let session: MeshSession | null = null;
  let working = false;
  const limits = new OmpLimits();
  /** The stored login that the last request went through. */
  let credential: number | undefined;
  /** What the user is to answer: tool calls to allow, and questions in this tab. An approval is answered through its own agent. */
  const waits = new Map<string, { wait: Wait; ctx?: ExtensionContext }>();
  const waited = (id: string) => waits.delete(id) && void session?.changed();
  let doing = "";
  let current: ExtensionContext | null = null;
  /** The last one, also when it is done: until the file has it, only this does. */
  let answer: { content: unknown } | null = null;
  /** Folders this session worked in: it can move, and its file only says where it is now. */
  const folders = new Set<string>();

  const worked = () => [...folders, ...(current?.sessionManager.getHeader()?.additionalDirectories ?? [])];

  /** Folders written into the session, whose own record only says where it is now. */
  const noted = new Set<string>();
  /** Those of an earlier run, in any branch of the session. */
  function recallFolders(ctx: ExtensionContext) {
    for (const entry of ctx.sessionManager.getEntries()) {
      if (entry.type !== "custom" || entry.customType !== FOLDER_ENTRY) continue;
      const cwd = (entry.data as { cwd?: unknown } | undefined)?.cwd;
      if (typeof cwd === "string") folders.add(cwd);
    }
  }
  function noteFolders() {
    for (const cwd of worked()) {
      if (noted.has(cwd)) continue;
      pi.appendEntry(FOLDER_ENTRY, { cwd });
      noted.add(cwd);
    }
  }

  const { dir } = new Store();
  /** So that a panel can open it again after an update. */
  const noteTab = (ctx: ExtensionContext) => notePane(dir, ctx.sessionManager.getSessionFile());

  pi.setLabel("Rinci Mesh");

  // The person sees who wrote and what. The tag around it is for the model.
  let node: typeof import("@oh-my-pi/pi-tui/jsx-runtime").jsx | undefined;
  import("@oh-my-pi/pi-tui/jsx-runtime").then(({ jsx }) => void (node = jsx), () => {}); // omp then shows its own card.
  pi.registerMessageRenderer<{ from: string; panel: boolean; text: string }>("mesh", ({ details, content }) => {
    if (!node) return undefined;
    if (!details) return typeof content === "string" ? node("md", { text: `*${content.replace(/^\(|\)$/g, "")}*` }) : undefined;
    return node("md", { text: `**${details.from}** *${details.panel ? "in the Agents panel" : "on the mesh"}*\n\n${details.text}` });
  });

  const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });

  function registerTools(active: MeshSession) {
    pi.registerTool({
      name: "mesh_peers",
      label: "Mesh peers",
      description: "List the other AI agents online.",
      parameters: z.object({}),
      approval: "read",
      loadMode: "essential",
      execute: async () => text(active.peers()),
    });
    pi.registerTool({
      name: "mesh_send",
      label: "Mesh send",
      description:
        "Write to another agent. Its answer arrives here as a <mesh_message> on its own: end your turn, do not poll.",
      parameters: z.object({
        to: z.string().describe("Name from mesh_peers"),
        text: z.string().describe("All it needs: it sees nothing of your session"),
        reply_to: z.string().optional().describe("Id of the message you answer"),
        reply_expected: z.boolean().optional().describe("You need an answer"),
        wait_seconds: z.number().optional().describe(`Wait here for it, at most ${MAX_WAIT_SECONDS}. Usually leave out`),
      }),
      approval: "write",
      loadMode: "essential",
      execute: async (_id, params, signal) => text(await active.send(params as SendArguments, signal)),
    });
    pi.registerTool({
      name: "mesh_spawn",
      label: "Mesh spawn",
      description: SPAWN_TOOL,
      parameters: z.object({
        name: z.string().describe("Short name, such as reviewer"),
        task: z.string().describe("All it needs: it sees nothing of your session"),
        folder: z.string().optional().describe("Where it works. Yours if left out"),
      }),
      // The user approves it in the panel.
      approval: "read",
      loadMode: "discoverable",
      execute: async (_id, params) => text(active.spawn(params as SpawnArguments)),
    });
    pi.registerTool({
      name: "mesh_sessions",
      label: "Mesh sessions",
      description: SESSIONS_TOOL,
      parameters: z.object({
        session: z.string().optional().describe("Link, path, id or words of its title. Leave out for the list"),
        page: z.number().optional().describe("Page of a long session. The last one if left out"),
      }),
      approval: "read",
      loadMode: "discoverable",
      execute: async (_id, params) => {
        const { session: id, page } = params as { session?: string; page?: number };
        return text(await active.sessions(id, page));
      },
    });
  }

  async function run(active: MeshSession, command: string, ctx: ExtensionContext): Promise<string> {
    if (command === "sessions") return active.sessions();
    if (/^name(\s|$)/.test(command)) return active.rename(command.slice(4));
    if (command !== "share" && command !== "unshare") return "Use /mesh, /mesh help, /mesh name NAME, /mesh share, /mesh unshare or /mesh sessions.";
    const file = ctx.sessionManager.getSessionFile();
    if (!file) return "This session is not saved, so it cannot be shared.";
    try {
      if (command === "share") return sharedText(await active.shelf.share(file, worked()));
      const key = await active.shelf.keyOf(file);
      await active.shelf.unshare(key);
      return `No longer shared: ${shortId(key)}. Your other devices drop it when they are online.`;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }

  function usage(): Usage | undefined {
    const model = current?.model;
    if (!current || !model) return undefined;
    const context = current.getContextUsage();
    const { limits: least, accounts } = limits.get(model.provider, model.id, credential);
    return {
      model: model.name || model.id,
      // Rounded: a panel is told only when something it shows changes.
      tokens: context && Math.round(context.tokens / 1000) * 1000,
      window: context?.contextWindow,
      cost: Math.round(current.sessionManager.getUsageStatistics().cost * 100) / 100,
      account: model.provider,
      limits: least,
      ...(accounts.length ? { accounts } : {}),
    };
  }

  /** Read again only when the session went on: a long one takes a while to walk. */
  let known: { leaf: string | null; tasks: Detail["tasks"] } | null = null;
  function tasks(ctx: ExtensionContext): Detail["tasks"] {
    const leaf = ctx.sessionManager.getLeafId();
    if (known?.leaf !== leaf) known = { leaf, tasks: readTasks(ctx) };
    return known.tasks;
  }

  function progress(): { done: number; total: number } | undefined {
    const items = current ? tasks(current).flatMap((phase) => phase.items).filter(({ status }) => status !== "dropped") : [];
    return items.length ? { done: items.filter(({ status }) => status === "done").length, total: items.length } : undefined;
  }

  /** Its own todo list, as the last change to it left it. */
  function readTasks(ctx: ExtensionContext): Detail["tasks"] {
    const STATUS: Record<string, Task["status"]> = { in_progress: "active", completed: "done", abandoned: "dropped" };
    for (const entry of ctx.sessionManager.getBranch().reverse()) {
      if (entry.type !== "message" || entry.message.role !== "toolResult" || entry.message.toolName !== "todo") continue;
      const phases = (entry.message.details as { phases?: { name: string; tasks: { content: string; status: string }[] }[] } | undefined)?.phases;
      if (!phases) continue;
      return phases.map(({ name, tasks }) => ({
        title: name, items: tasks.map(({ content, status }) => ({ text: content, status: STATUS[status] ?? "pending" })),
      }));
    }
    return [];
  }

  function detail(): Partial<Detail> {
    const model = current?.model;
    if (!current || !model) return {};
    // The ones of the same account first: the list is cut at some length.
    const models = current.models.list().toSorted((a, b) => Number(b.provider === model.provider) - Number(a.provider === model.provider));
    return {
      tasks: tasks(current),
      // One per name: a dated release and its alias read the same.
      models: [...Map.groupBy(models, ({ provider, id, name }) => `${provider} ${name || id}`).values()].map((same) => {
        const { provider, id, name } = same.find(({ id }) => id === model.id) ?? same.reduce((a, b) => (b.id.length < a.id.length ? b : a));
        return { id: `${provider}/${id}`, name: name || id };
      }),
      model: `${model.provider}/${model.id}`,
      efforts: model.thinking ? ["off", ...model.thinking.efforts] : [],
      effort: pi.getThinkingLevel() ?? "off",
      typed: current.hasUI && current.ui.getEditorText().trim() !== "",
    };
  }

  async function change({ model, effort, approval }: Change): Promise<string> {
    if (approval) {
      const held = waits.get(approval.id);
      if (!held?.ctx || !held.ctx.resolveToolApproval(approval.id, approval.answer)) throw new Error("That was answered already");
      return approval.answer === "deny" ? "Denied" : "Allowed";
    }
    if (!current) throw new Error("The session has not started yet");
    if (model !== undefined) {
      const wanted = current.models.list().find(({ provider, id }) => `${provider}/${id}` === model);
      if (!wanted || !(await pi.setModel(wanted))) throw new Error("That model is not available there");
      return `Now on ${wanted.name || wanted.id}`;
    }
    if (!effort || !detail().efforts?.includes(effort)) throw new Error("The model has no such effort");
    pi.setThinkingLevel(effort as Parameters<typeof pi.setThinkingLevel>[0]);
    return `Effort: ${effort}`;
  }

  async function start(ctx: ExtensionContext) {
    // Subagents report to their own parent; only the main session joins.
    if (session || ctx.agent.kind !== "main") return;
    current = ctx;
    folders.add(ctx.cwd);
    recallFolders(ctx);
    session = await MeshSession.open({
      kind: "omp",
      cwd: ctx.cwd,
      keepsPeer: true,
      // Its sessions are in ~/.omp/profiles/NAME/ then.
      profile: () => ({
        model: current?.model ? `${current.model.provider}/${current.model.id}` : "",
        profile: /[\\/]\.omp[\\/]profiles[\\/](\w[\w.-]*)[\\/]/.exec(current?.sessionManager.getSessionDir() ?? "")?.[1] ?? "",
      }),
      deliver(text, wake, message, images = []) {
        const details = message && { peer: message.from.id, from: message.from.user || message.from.name, panel: message.from.kind === MONITOR, text: withoutNames(cleanText(message.text)) };
        const content = images.length === 0 ? text : [
          { type: "text" as const, text },
          ...images.map((file) => ({ type: "image" as const, data: readFileSync(file).toString("base64"), mimeType: "image/webp" })),
        ];
        const aside = () => pi.sendMessage(
          { customType: "mesh", content, display: true, attribution: "agent", details },
          wake ? { deliverAs: "aside", triggerTurn: true } : { deliverAs: "nextTurn" },
        );
        // While its form waits, what the user writes in a panel on this device is their answer, as if typed here:
        // omp closes the form for a message of the user, and not for one of a peer.
        const asking = [...waits.values()].some(({ wait }) => wait.kind === "ask");
        if (asking && message && details?.panel && message.from.device === session?.shelf.device.pub && images.length === 0 && details.text) {
          pi.sendUserMessage(details.text, { deliverAs: "steer" }).catch(aside);
          return true;
        }
        aside();
        return true;
      },
      notify: (message) => ctx.ui.notify(message, "warning"),
      activity: () => {
        const subs = subagents.list();
        return {
          state: working ? "working" : "idle", task: pi.getSessionName() ?? "", usage: usage(), doing, progress: progress(), ...(subs.length ? { subagents: subs } : {}),
          ...(waits.size ? { waits: [...waits.values()].map(({ wait }) => wait) } : {}),
        };
      },
      where: () => current?.cwd ?? ctx.cwd,
      detail,
      change,
      chat() {
        const file = current?.sessionManager.getSessionFile();
        return file ? { file, program: "omp" } : null;
      },
      folders: worked,
      reads(kept) {
        for (const folder of kept) folders.add(folder);
        noteFolders();
      },
      writing() {
        const blocks = Array.isArray(answer?.content) ? (answer.content as { type?: string; text?: string }[]) : [];
        return blocks.map(({ type, text }) => (type === "text" && text ? text : "")).filter(Boolean).join("\n\n");
      },
    });
    if (!session) return;
    const active = session;
    subagents.onChange = () => active.changed();
    registerTools(session);
    noteTab(ctx);
  }

  pi.on("session_start", async (_event, ctx) => {
    try {
      await start(ctx);
    } catch (error) {
      ctx.ui.notify(`Mesh: ${error instanceof Error ? error.message : error}`, "error");
    }
  });

  pi.on("before_agent_start", (event) => {
    if (session) return { systemPrompt: [...event.systemPrompt, `${INSTRUCTIONS} ${session.identity()}`] };
  });

  // Subagents have their own turns; the panel shows them under the main session.
  pi.on("agent_start", (_event, ctx) => {
    if (ctx.agent.kind !== "main") return subagents.turn(ctx);
    working = true;
    current = ctx;
    session?.changed();
    folders.add(ctx.cwd);
    noteFolders();
    const file = ctx.sessionManager.getSessionFile();
    if (session && file) {
      const { shelf } = session;
      void shelf.keyOf(file).then((key) => shelf.follow(key, file, ctx.cwd)).catch(() => {});
    }
  });
  pi.on("session_switch", ({ reason }, ctx) => {
    if (ctx.agent.kind !== "main") return;
    current = ctx;
    doing = "";
    answer = null;
    noted.clear();
    if (session) noteTab(ctx);
    if (reason === "fork") return noteFolders();
    subagents.clear();
    folders.clear();
    folders.add(ctx.cwd);
    recallFolders(ctx);
  });
  // The new branch can start before the folders were noted.
  pi.on("session_branch", (_event, ctx) => {
    if (ctx.agent.kind !== "main") return;
    current = ctx;
    noted.clear();
    if (session) noteTab(ctx);
    noteFolders();
  });

  pi.on("turn_end", (_event, ctx) => {
    if (ctx.agent.kind !== "main") subagents.replied(ctx);
  });
  // With several accounts at a provider, omp moves between them: the panel shows which one is in use.
  pi.on("after_provider_response", (event, ctx) => {
    if (ctx.agent.kind === "main" && typeof event.credentialId === "number") credential = event.credentialId;
  });

  pi.on("agent_end", (event, ctx) => {
    if (ctx.agent.kind !== "main") return subagents.end(ctx, event.messages);
    working = false;
    doing = "";
    session?.changed();
  });
  pi.on("message_update", ({ message }, ctx) => {
    if (ctx.agent.kind === "main" && message.role === "assistant") answer = message;
  });
  // Tool calls of the session and of its subagents that wait for the user. Registering this is what makes omp tell of them.
  pi.on("tool_approval_requested", (event, ctx) => {
    const answers: WaitAnswer[] = event.answerable ? ["once", ...(event.prompt.session ? (["session"] as const) : []), "deny"] : [];
    const call = event.prompt.shellCommand ? `${event.toolName}: ${event.prompt.shellCommand}` : event.prompt.compact;
    const text = shown(ctx.agent.kind === "main" ? call : `${ctx.agent.name}: ${call}`);
    waits.set(event.approvalId, { wait: { id: event.approvalId, kind: "approval", text, ...(answers.length ? { answers } : {}) }, ctx });
    session?.changed();
  });
  pi.on("tool_approval_resolved", (event) => void waited(event.approvalId));
  pi.on("tool_execution_end", (event, ctx) => {
    if (ctx.agent.kind === "main" && event.toolName === "ask") waited(event.toolCallId);
  });

  pi.on("tool_execution_start", (event, ctx) => {
    if (event.toolName === "task") subagents.assign(event.args, ctx.agent.id);
    if (event.toolName === "ask" && ctx.agent.kind === "main") waits.set(event.toolCallId, { wait: { id: event.toolCallId, kind: "ask", ...question(event.args, event.intent) } });
    // omp takes the intent out of the arguments and hands it on by itself.
    const args = event.intent && typeof event.args === "object" && event.args !== null ? { ...event.args, i: event.intent } : event.args;
    const now = action(event.toolName, args);
    if (ctx.agent.kind === "main") {
      doing = now;
      return session?.changed();
    }
    // Without the tool's name: the card of a subagent shows it on its own.
    const prefix = `${event.toolName}: `;
    subagents.tool(ctx, event.toolName, now.startsWith(prefix) ? now.slice(prefix.length) : "");
  });

  pi.on("session_shutdown", (_event, ctx) => {
    if (ctx.agent.kind !== "main") return subagents.close(ctx);
    waits.clear();
    if (session) subagents.onChange = null;
    session?.stop();
    session = null;
  });

  pi.registerCommand("mesh", {
    description: "Who is online in the mesh; `help` shows how to use it, `name NAME` gives this agent a name, `share` or `unshare` this session, `sessions` lists the shared ones",
    handler: async (args, ctx) => {
      const command = args.trim();
      if (command === "help") return ctx.ui.notify(guideText(), "info");
      if (session && command) return ctx.ui.notify(await run(session, command, ctx), "info");
      ctx.ui.notify(
        session ? session.peers() : "Not in a mesh room: run `mesh join`, or `mesh include` if this folder is excluded, then restart omp.",
        "info",
      );
    },
  });
}
