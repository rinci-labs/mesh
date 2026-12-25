/** omp extension: messages from other agents arrive in the running session. */
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { INSTRUCTIONS, SESSIONS_TOOL } from "./guard";
import { sharedText, shortId } from "./share";
import { OmpLimits, type Usage } from "./usage";
import { MAX_WAIT_SECONDS, MeshSession, type SendArguments } from "./session";

export default function mesh(pi: ExtensionAPI) {
  const z = pi.zod;
  let session: MeshSession | null = null;
  let working = false;
  const limits = new OmpLimits();
  let current: ExtensionContext | null = null;
  /** Folders this session worked in: it can move, and its file only says where it is now. */
  const folders = new Set<string>();

  pi.setLabel("Rinci Mesh");

  const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });

  function registerTools(active: MeshSession) {
    pi.registerTool({
      name: "mesh_peers",
      label: "Mesh peers",
      description: "List the other AI agents online in the mesh, on this and other machines.",
      parameters: z.object({}),
      approval: "read",
      loadMode: "essential",
      execute: async () => text(active.peers()),
    });
    pi.registerTool({
      name: "mesh_send",
      label: "Mesh send",
      description:
        "Send a message to another agent in the mesh. It arrives in that agent's running session. " +
        "Its reply arrives here as a <mesh_message> on its own; end your turn instead of polling.",
      parameters: z.object({
        to: z.string().describe("Agent name or peer id from mesh_peers"),
        text: z.string().describe("The message. The other agent sees nothing else of your session"),
        reply_to: z.string().optional().describe("Id of the message this answers"),
        reply_expected: z.boolean().optional().describe("Set true when you need an answer"),
        wait_seconds: z.number().optional().describe(`Wait here for the reply, at most ${MAX_WAIT_SECONDS}. Usually leave out`),
      }),
      approval: "write",
      loadMode: "essential",
      execute: async (_id, params, signal) => text(await active.send(params as SendArguments, signal)),
    });
    pi.registerTool({
      name: "mesh_sessions",
      label: "Mesh sessions",
      description: SESSIONS_TOOL,
      parameters: z.object({
        session: z.string().optional().describe("Id from the list. Leave out to get the list"),
        page: z.number().optional().describe("Page of a long session. The last one if left out"),
      }),
      approval: "read",
      loadMode: "essential",
      execute: async (_id, params) => {
        const { session: id, page } = params as { session?: string; page?: number };
        return text(await active.sessions(id, page));
      },
    });
  }

  async function run(active: MeshSession, command: string, ctx: ExtensionContext): Promise<string> {
    if (command === "sessions") return active.sessions();
    if (command !== "share" && command !== "unshare") return "Use /mesh, /mesh share, /mesh unshare or /mesh sessions.";
    const file = ctx.sessionManager.getSessionFile();
    if (!file) return "This session is not saved, so it cannot be shared.";
    try {
      if (command === "share") return sharedText(await active.shelf.share(file, [...folders]));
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
    return {
      model: model.name || model.id,
      // Rounded: a panel is told only when something it shows changes.
      tokens: context && Math.round(context.tokens / 1000) * 1000,
      window: context?.contextWindow,
      cost: Math.round(current.sessionManager.getUsageStatistics().cost * 100) / 100,
      account: model.provider,
      limits: limits.get(model.provider, model.id),
    };
  }

  async function start(ctx: ExtensionContext) {
    // Subagents report to their own parent; only the main session joins.
    if (session || ctx.agent.kind !== "main") return;
    current = ctx;
    folders.add(ctx.cwd);
    session = await MeshSession.open({
      kind: "omp",
      cwd: ctx.cwd,
      deliver(content, wake) {
        pi.sendMessage(
          { customType: "mesh", content, display: true, attribution: "agent" },
          wake ? { deliverAs: "aside", triggerTurn: true } : { deliverAs: "nextTurn" },
        );
        return true;
      },
      notify: (message) => ctx.ui.notify(message, "warning"),
      activity: () => ({ state: working ? "working" : "idle", task: pi.getSessionName() ?? "", usage: usage() }),
      chat() {
        const file = current?.sessionManager.getSessionFile();
        return file ? { file, program: "omp", folders: [...folders] } : null;
      },
    });
    if (session) registerTools(session);
  }

  pi.on("session_start", async (_event, ctx) => {
    try {
      await start(ctx);
    } catch (error) {
      ctx.ui.notify(`Mesh: ${error instanceof Error ? error.message : error}`, "error");
    }
  });

  pi.on("before_agent_start", (event) => {
    if (session) return { systemPrompt: [...event.systemPrompt, INSTRUCTIONS] };
  });

  // Subagents have their own turns; the panel shows the main session.
  pi.on("agent_start", (_event, ctx) => {
    if (ctx.agent.kind !== "main") return;
    working = true;
    current = ctx;
    folders.add(ctx.cwd);
    const file = ctx.sessionManager.getSessionFile();
    if (session && file) {
      const { shelf } = session;
      void shelf.keyOf(file).then((key) => shelf.follow(key, file, ctx.cwd)).catch(() => {});
    }
  });
  pi.on("agent_end", (_event, ctx) => void (ctx.agent.kind === "main" && (working = false)));

  pi.on("session_shutdown", () => {
    session?.stop();
    session = null;
  });

  pi.registerCommand("mesh", {
    description: "Who is online in the mesh; `share` or `unshare` this session, `sessions` lists the shared ones",
    handler: async (args, ctx) => {
      const command = args.trim();
      if (session && command) return ctx.ui.notify(await run(session, command, ctx), "info");
      ctx.ui.notify(
        session ? session.peers() : "Not in a mesh room: run `mesh join`, or `mesh include` if this folder is excluded, then restart omp.",
        "info",
      );
    },
  });
}
