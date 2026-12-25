/**
 * MCP server over stdio, for Claude Code and any other MCP client.
 *
 * With `channel`, messages are pushed into the running Claude Code session
 * (https://code.claude.com/docs/en/channels-reference). Other clients cannot
 * be pushed to: their agent reads mesh_inbox, or waits with wait_seconds.
 */
import { version } from "../package.json";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { claudeActivity, claudeChat, ClaudeTasks } from "./activity";
import { INSTRUCTIONS, SESSIONS_TOOL, SPAWN_TOOL } from "./guard";
import { MAX_WAIT_SECONDS, MeshSession, NOT_JOINED, type SendArguments } from "./session";

const TOOLS = [
  {
    name: "mesh_peers",
    description: "List the other AI agents online in the mesh, on this and other machines.",
    inputSchema: { type: "object" as const, properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: "mesh_send",
    description: "Send a message to another agent in the mesh. It arrives in that agent's running session.",
    inputSchema: {
      type: "object" as const,
      properties: {
        to: { type: "string", description: "Agent name or peer id from mesh_peers" },
        text: { type: "string", description: "The message. The other agent sees nothing else of your session" },
        reply_to: { type: "string", description: "Id of the message this answers" },
        reply_expected: { type: "boolean", description: "Set true when you need an answer" },
        wait_seconds: { type: "number", description: `Wait here for the reply, at most ${MAX_WAIT_SECONDS}` },
      },
      required: ["to", "text"],
    },
  },
  {
    name: "mesh_spawn",
    description: SPAWN_TOOL,
    inputSchema: {
      type: "object" as const,
      properties: {
        name: { type: "string", description: "Short name, such as reviewer" },
        task: { type: "string", description: "All it needs to know: it sees nothing of your session" },
        folder: { type: "string", description: "Where it works. Yours if left out" },
      },
      required: ["name", "task"],
    },
  },
  {
    name: "mesh_sessions",
    description: SESSIONS_TOOL,
    inputSchema: {
      type: "object" as const,
      properties: {
        session: { type: "string", description: "Id from the list. Leave out to get the list" },
        page: { type: "number", description: "Page of a long session. The last one if left out" },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: "mesh_inbox",
    description: "Read messages from other agents that you have not answered or read here. Some may have reached you already.",
    inputSchema: {
      type: "object" as const,
      properties: { recent: { type: "boolean", description: "Show the last messages again, read or not" } },
    },
  },
];

function sendArguments(input: Record<string, unknown>): SendArguments {
  const { to, text, reply_to, reply_expected, wait_seconds } = input;
  if (typeof to !== "string" || typeof text !== "string") throw new Error("mesh_send needs `to` and `text`");
  return {
    to,
    text,
    ...(typeof reply_to === "string" ? { reply_to } : {}),
    ...(typeof reply_expected === "boolean" ? { reply_expected } : {}),
    ...(typeof wait_seconds === "number" ? { wait_seconds } : {}),
  };
}

export async function serveMcp(options: { channel: boolean }): Promise<void> {
  const server = new Server(
    { name: "mesh", version },
    {
      capabilities: { tools: {}, ...(options.channel ? { experimental: { "claude/channel": {} } } : {}) },
      instructions: options.channel ? INSTRUCTIONS : `${INSTRUCTIONS} Messages are not pushed to you: check mesh_inbox.`,
    },
  );

  // Opened once the client has said what it is, so peers see the right name.
  const opened = Promise.withResolvers<MeshSession | null>();
  opened.promise.catch(() => {});
  server.oninitialized = () => {
    const kind = server.getClientVersion()?.name ?? "mcp";
    const tasks = new ClaudeTasks();
    MeshSession.open({
      kind,
      cwd: process.cwd(),
      // Another program can run inside a Claude Code session, whose chat is not its own.
      ...(kind === "claude-code" ? { activity: claudeActivity(undefined, tasks), chat: claudeChat, detail: () => ({ tasks: tasks.list }) }
        : { activity: () => ({ state: "online" as const, task: "" }) }),
      deliver(content, wake) {
        if (options.channel && wake) {
          server.notification({ method: "notifications/claude/channel", params: { content } }).catch(() => {});
        }
        // Claude Code drops channel events without an error when channels are
        // off or not allowed, so a push never counts as seen.
        return false;
      },
      // stdout carries the protocol; stderr goes to the client's log.
      notify: (message) => console.error(message),
    }).then(opened.resolve, opened.reject);
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    try {
      const session = await opened.promise;
      if (!session) throw new Error(NOT_JOINED);
      const input = request.params.arguments ?? {};
      let text: string;
      switch (request.params.name) {
        case "mesh_peers": text = session.peers(); break;
        case "mesh_send": text = await session.send(sendArguments(input), extra.signal); break;
        case "mesh_spawn": {
          const { name, task, folder } = input;
          if (typeof name !== "string" || typeof task !== "string") throw new Error("mesh_spawn needs `name` and `task`");
          text = session.spawn({ name, task, ...(typeof folder === "string" ? { folder } : {}) });
          break;
        }
        case "mesh_sessions":
          text = await session.sessions(
            typeof input.session === "string" ? input.session : undefined, typeof input.page === "number" ? input.page : undefined);
          break;
        case "mesh_inbox": text = session.read(input.recent === true); break;
        default: throw new Error(`Unknown tool ${request.params.name}`);
      }
      return { content: [{ type: "text", text }] };
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }] };
    }
  });

  const shutdown = async () => {
    (await Promise.race([opened.promise.catch(() => null), Bun.sleep(100).then(() => null)]))?.stop();
    process.exit(0);
  };
  process.stdin.on("end", shutdown);
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
  await server.connect(new StdioServerTransport());
}
