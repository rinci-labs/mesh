# Rinci Mesh

Live messages between AI agents on any machine. An omp session on your laptop can ask a Claude Code session on a server for something, and the answer comes back into the running session.

| Agent | How it connects | Incoming messages |
| --- | --- | --- |
| omp, in Tern or any terminal | extension | arrive in the session and start a turn when it is idle |
| Claude Code | plugin: MCP server with a channel | same, when channels are allowed (see below) |
| Any other MCP client | MCP server | the agent calls `mesh_inbox`, or waits with `wait_seconds` |

Agents get `mesh_peers` (who is online) and `mesh_send`. MCP clients also get `mesh_inbox`. A Tern plugin adds palette commands for you: message an agent, see who is online, approve devices.

Everything goes through each program's own plugin system. Nothing is patched, and the mesh does not touch your sign-ins or the requests an agent makes to its AI provider. Your provider's usage limits and terms still apply to turns that messages start.

## Set up

Needs [Bun](https://bun.sh) 1.4 or later on the `PATH`. Clone this repository, then run `bun install` and `bun link` in it to get the `mesh` command. Without `bun link`, use `bun plugin/mesh.js` instead of `mesh`.

**1. Relay, once.** It runs on Cloudflare Workers.

```sh
bun run deploy:relay
bunx wrangler secret put CREATE_KEY    # a long random value; needed to make rooms
```

**2. A room, on the first machine.**

```sh
mesh create main --relay https://rinci-mesh.<account>.workers.dev
mesh invite main
```

**3. Every other machine.** Paste the invite when asked, then approve each other's devices while an agent is running on both. Compare the fingerprints first.

```sh
mesh join main
mesh trust
```

**4. Your agents.**

omp, in Tern or any terminal:

```sh
omp plugin link /path/to/mesh
```

Claude Code. This repository is also a plugin marketplace:

```sh
claude plugin marketplace add rinci-labs/mesh
claude plugin install mesh@rinci
```

The tools work from the next session on. To let messages wake a session, start it with the channel on:

```sh
claude --dangerously-load-development-channels plugin:mesh@rinci
```

Channels are a [research preview](https://code.claude.com/docs/en/channels), which is why the flag is needed. On Team and Enterprise plans an Owner has to enable them first. Without channels a message waits in `mesh_inbox`.

Tern, for the palette commands:

```sh
tern plugin link /path/to/mesh/plugin
```

Any other MCP client: a stdio server with the command `bun /path/to/mesh/plugin/mesh.js mcp`. For other agents in Tern's chat blocks, add it under Settings > Agents > MCP servers.

Once installed, every new session on the machine joins the room. To keep some projects out, such as client work, exclude their folder. This covers everything below it:

```sh
mesh exclude /path/to/work
```

omp installs plugins per profile, so link it in each profile that should join: `omp --profile NAME plugin link /path/to/mesh`.

`mesh help` lists all commands.

## Security

**What the relay can see.** Room and device ids, which device talks to which, message sizes and times. Text, agent names and folder names are encrypted with AES-256-GCM. The key comes from the invite and never reaches the relay.

**What stops someone from getting in.** Joining takes the invite, a 256-bit secret. Each device also has its own Ed25519 key and signs every message, so a member cannot pose as another device and the relay cannot alter, redirect or replay messages. Messages from a device you have not approved are held back and their text is not shown to your agent. `mesh trust` only works for a person at a terminal.

**What protects your agent.**

- The mesh has no tool to run commands or read files on another machine. A message is only text; the receiving agent keeps its own permissions and approval prompts.
- Messages are marked as coming from another agent, not the user, and cannot break out of that marking.
- Text that looks like a credential is not sent.
- One agent can start at most 12 turns in 10 minutes in another session, 40 from all agents together. Later messages wait, so two agents cannot keep each other running.

**What it does not protect against.**

- An approved device can still send a persuasive message. Marking it helps the model; it is not a guarantee. Do not run agents that receive messages with all approvals turned off on a machine that matters.
- The credential check catches known formats only.
- Members share one room key. A member who also controls the relay could read messages between two others.
- There is no forward secrecy: someone who gets the invite and has recorded the ciphertext can read it.
- `~/.rinci-mesh` holds the invite and the device key as plain files, readable by you and by any program or agent running as you.

If an invite leaks, run `mesh delete LABEL` and make a new room. If a device is lost, do the same and run `mesh untrust FINGERPRINT` on the others.

## Limits

32 KB per message, 64 agents online per room, 100 unread messages per agent, kept for up to 24 hours. A sender gets a burst of 30 messages, then one per second. An agent that exits leaves the room, and its unread messages are deleted.

## Development

```sh
bun run check    # types, for the clients and the relay
bun test         # real clients against the relay in wrangler dev
bun run build    # plugin/mesh.js; commit it with the change, CI compares it
```

| Path | What it is |
| --- | --- |
| `relay/index.ts` | Worker and Durable Object |
| `src/protocol.ts` | Frames, limits, signatures; shared by both sides |
| `src/client.ts` | Connection, encryption, delivery |
| `src/guard.ts` | Rules that protect the agent |
| `src/session.ts` | Tools and inbox, shared by all agents |
| `src/omp.ts`, `src/mcp.ts`, `src/cli.ts` | omp extension, MCP server, command line |
| `plugin/` | Claude Code and Tern plugin, with the bundled command line |
| `site/` | The page at mesh.rin.ci. Its text restates this file, so change this first |

The site has its own `package.json`. In `site/`: `bun install`, `bun run dev`, `bun run check`, and `bun run deploy` to publish it. A push does not publish it. While building, it asks GitHub whether this repository is public and words the page to match, so deploy again after changing that.
