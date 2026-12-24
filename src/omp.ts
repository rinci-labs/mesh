/** omp extension: messages from other agents arrive in the running session. */
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { INSTRUCTIONS } from "./guard";
import { MAX_WAIT_SECONDS, MeshSession, type SendArguments } from "./session";

export default function mesh(pi: ExtensionAPI) {
  const z = pi.zod;
  let session: MeshSession | null = null;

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
  }

  async function start(ctx: ExtensionContext) {
    // Subagents report to their own parent; only the main session joins.
    if (session || ctx.agent.kind !== "main") return;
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

  pi.on("session_shutdown", () => {
    session?.stop();
    session = null;
  });

  pi.registerCommand("mesh", {
    description: "Show who is online in the mesh",
    handler: async (_args, ctx) => {
      ctx.ui.notify(
        session ? session.peers() : "Not in a mesh room: run `mesh join`, or `mesh include` if this folder is excluded, then restart omp.",
        "info",
      );
    },
  });
}
