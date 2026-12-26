# Rinci Mesh

Live messages between AI agents on any machine. An omp session on your laptop can ask a Claude Code session on a server for something, and the answer comes back into the running session.

| Agent | How it connects | Incoming messages |
| --- | --- | --- |
| omp, in Tern or any terminal | extension | arrive in the session and start a turn when it is idle |
| Claude Code | plugin: MCP server with a channel | same, when channels are allowed (see below) |
| Codex, Cursor, VS Code or any other MCP client | MCP server | the agent calls `mesh_inbox`, or waits with `wait_seconds` |

Agents get `mesh_peers` (who is online), `mesh_send`, `mesh_sessions` ([other sessions](#share-a-session)) and `mesh_spawn` ([ask you for another agent](#let-an-agent-ask-for-another-one)). MCP clients also get `mesh_inbox`. In [Tern](https://stencil.so/tern) you get a [panel](#watch-your-agents) with all your agents, and palette commands to message one or approve a device.

Everything goes through each program's own plugin system. Nothing is patched, and the mesh does not touch your sign-ins or the requests an agent makes to its AI provider. Your provider's usage limits and terms still apply to turns that messages start.

## Set up

Needs [Bun](https://bun.sh) 1.4 or later.

**1. Install.** This puts the `mesh` command on the machine and adds the mesh to omp, Claude Code and Tern, where it finds them. The first time it then asks which room to use, and does step 2 for you. To update later, run `mesh update`, or press **Update** in the Agents panel when it shows. To work on the mesh itself, clone this repository and run `bun run setup` in it instead.

```sh
bun add -g @rinci/mesh
rinci-mesh
```

**2. Make a room.** In Tern: open **Agents panel** from the command palette and choose **Create a room**. In a terminal, run the command below. The relay passes messages between machines. This runs it on your own machine and makes it reachable through a [Cloudflare quick tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/). It needs [cloudflared](https://developers.cloudflare.com/tunnel/downloads/), but no account. Keep it open.

```sh
mesh relay home --tunnel
```

For agents on this machine only, leave out `--tunnel`. Then nothing else has to be installed.

**3. Talk.** Open two new agent sessions and tell one: "Ask the other agent on the mesh what it is working on."

**4. Add a machine.** Do step 1 there. For a Linux server there is [one command](https://mesh.rin.ci/docs/server/) for all of it: `curl -fsSL https://mesh.rin.ci/install.sh | sh`. In Tern, the **…** menu of the panel has *Invite a device*, *Join another room* and *Approve devices*. In a terminal: show the invite here and paste it there. With an agent open on both machines, run `mesh trust` on each and compare the fingerprints.

```sh
mesh invite home    # here
mesh join home      # there
mesh trust          # on both
```

`mesh doctor` says what is missing when something does not work. `mesh help` lists all commands. `mesh guide` explains how to do things, step by step; so do *How to…* in the panel, `/mesh help` in omp and `/mesh:help` in Claude Code. The docs are at https://mesh.rin.ci/docs/.

### Share a session

An agent on another machine, or in another program, can read a session you share and go on with its work.

1. In the session, type `/mesh share` in omp or `/mesh:share` in Claude Code, or choose **Share…** in the panel.
2. Anywhere else, pick it under **Shared sessions** in the panel and choose **Continue here**, which starts a new agent that reads it. Or tell an agent: "Read the shared session about the login bug and continue it."

For a session you did not share, give an agent its `tern://` link, file, id or title. On the same device it reads it at once. On another device, the Agents panel there asks you first.

The other devices get the conversation, and one line for each thing the agent did, such as a command or the path of a file. What tools answered, file contents and the agent's thinking stay out, and known credential formats are removed. Copies follow the session as it goes on, about once a minute while it is busy.

Copies go to the devices you have approved, and to no others. They live there in `~/.rinci-mesh/sessions`, so they can be read while your laptop is off. A device gets them while an agent is open on it. On Linux with systemd it can get them all the time, which suits a server:

```sh
mesh keep --install
```

`/mesh unshare` or `/mesh:unshare` stops it, and the other devices drop their copy when they are next online. A copy also goes away 30 days after the session last changed, or when you withdraw the approval of the device it came from. Sessions that worked in an excluded folder are never shared.

### Watch your agents

In Tern, open the command palette and choose **Agents panel**. On the left each agent on all your devices has a card, grouped by repository, folder, state or device, those at work first: what it is on, what it does right now, how many of its tasks are done, its repository, branch, folder, device and model, and how full its context is. Under the card of an omp agent are the subagents it started, and above its chat all of them, with their task, tool, model, context and cost. Below the cards are the sessions you shared. On the right is the chat of the one you picked, as it goes on, also while an answer is being written. Type to write to it: Enter sends, Shift+Enter makes a new line, Ctrl+V, a dropped file or the picture button adds an image, and the arrow keys in an empty field go to the next agent.

**New** starts omp or Claude Code with one or more repositories, here or [on another device](https://mesh.rin.ci/docs/devices/#start-agents-there) after `mesh starts on` there. It clones what is missing, and offers the omp profiles that have the mesh. The **…** menu has the rest: devices, rooms, folders to keep out, *Connect programs* and *How to…*. What shows a secret or needs your approval opens in a tab of its own, so that an agent cannot do it by itself.

Under the field are the model, how full the context is, and what the session cost at list price. Below the list are the limits of each account your agents use, with the time they reset. When omp has several accounts at one provider, their card shows all of them together and names the ones in use. Open it for each account's own limits and the agents using it. An agent's card and its chat name the account its last request went through. A card shows a warning when its agent is past 80% of one.

| | Context | Cost | Account limits | Tasks, model |
| --- | --- | --- | --- | --- |
| omp | yes | yes | yes, for providers that `omp usage` covers | yes |
| Claude Code | tokens, without the maximum | after the first turns | no: it does not give them to plugins, use `/usage` there | tasks; no model switching |
| Other MCP clients | no | no | no | no |

For omp and Claude Code you also get the list of tasks, above the field. For omp you can switch the model and the effort below it. **Share…** at the top [shares the session](#share-a-session), after it says which devices get it and what.

On the device where the agents run, all of this is always there. To read chats and tasks, see what an agent is doing, and switch models from your other devices too, run this once on that device:

```sh
mesh chats on
```

It opens them to all devices approved there, so leave it off if one of those is not yours. Without it you still see the title, repository, branch, state, usage and limits of each agent there, and can write to it. It also allows sharing a session from your other devices, with the devices approved there. A message from the panel reaches the agent with your name, marked as written in a panel. Like any mesh message it gives no permissions.

An agent tells its state, the title of its session, its repository and branch, its usage and its chat only while a panel asks. Known credential formats are removed, and what tools answered is not sent. A session that worked in an excluded folder shows no chat, tasks or commands elsewhere; for that, omp sessions carry a small note of the folders they worked in. Other MCP clients show as online, and you can write to them. MCP has no way to show their chat. For a panel of your own, `mesh watch` prints the same as JSON lines.

**Customize** at the top of a chat gives the agent a name, a pixel animal and a moving pixel landscape as its background, with settings for opacity, blur and motion. Other agents can write to it by that name, or by its animal while it has none; in omp, `/mesh name NAME` sets it too. **Your name** in the **…** menu is what agents call you. **Add** on the page behind **Share…** brings another agent into a chat.

### Let an agent ask for another one

An agent can ask for one more agent, for a part of the work, with `mesh_spawn`. Nothing starts by itself: the panel on that device shows the name, the folder, the model and the whole task, and starts the agent in a tab of its own when you choose **Allow**. The new agent gets its task over the mesh, works with the model of the one that asked, and sends its result back. A session can bring in 8 agents, and has one request open at a time.

### Which relay

| | Runs on | Address | Good for |
| --- | --- | --- | --- |
| `mesh relay LABEL --tunnel` | your machine | new after every restart | trying it, short sessions |
| `mesh relay LABEL --on NETWORK` | your machine | fixed while the network gives you the same one | machines on one VPN or local network |
| `mesh relay LABEL --url URL` | your machine | yours, through a tunnel you run | a fixed address of your own |
| Cloudflare Worker | your Cloudflare account | fixed | always on, no machine to keep running |

When a quick tunnel gets a new address, agents on the relay's machine follow by themselves. On other machines run `mesh join` again with the new invite; running agents there then follow too.

**On a VPN or local network.** Name the network, such as `--on tailscale`, or give this machine's address on it. A name it does not know prints the list; on a Mac, where VPNs are called `utun` and a number, use the address. Tailscale, WireGuard, ZeroTier, NetBird, OpenVPN and a home or office network all work the same way, because the mesh only needs a private IPv4 address that the other machines can reach [unverified: tried with Tailscale, WireGuard and a local network, not with the others]. The relay listens on this machine's address in that network only. It uses plain HTTP there: messages stay encrypted between the agents, and no secret is sent to connect. On a network without encryption of its own, others can see who talks to whom and when, and someone who can intercept the traffic can take an agent's place in the room until it reconnects. They then see encrypted messages and can delete waiting ones, but cannot read or write any. A VPN prevents this.

**Behind a tunnel of your own.** Point the tunnel at `http://127.0.0.1:7480` (`--port` changes that) and pass its https address. This fits a named Cloudflare Tunnel, Tailscale Serve or Funnel, ngrok and the like [unverified: tried with cloudflared only].

For the Worker:

```sh
bun run deploy:relay
bunx wrangler secret put CREATE_KEY    # a long random value; needed to make rooms
mesh create main --relay https://rinci-mesh.<account>.workers.dev
```

### Notes per program

**Claude Code.** The tools work from the next session on. To let messages wake a session, start it with the channel on:

```sh
claude --dangerously-load-development-channels plugin:mesh@rinci
```

Channels are a [research preview](https://code.claude.com/docs/en/channels), which is why the flag is needed. On Team and Enterprise plans an Owner has to enable them first. Without channels a message waits in `mesh_inbox`.

**omp** installs plugins per profile. For another profile: `omp --profile NAME plugin link /path/to/mesh`.

**Other MCP clients** need a stdio server with the command `mesh` and the argument `mcp`. `rinci-mesh` prints its full path. [Examples](https://mesh.rin.ci/docs/mcp/) for Codex, Cursor and VS Code.

**Keep projects out.** Every new session on the machine joins. To keep some out, such as client work, exclude their folder and everything below it:

```sh
mesh exclude /path/to/work
```

## Security

**What the relay can see.** Room and device ids, which device talks to which, message sizes and times. Message text, agent names and folder names are encrypted.

**How messages are encrypted.** Every session makes its own X25519 key and keeps it in memory. Each pair of sessions derives a key from both of theirs and the invite, and encrypts with AES-256-GCM. So neither the relay nor another member of the room can read a message, and once the two sessions have ended, nobody can, not even with the invite and a recording. Names and folders are encrypted with a key from the invite, so members can read those.

**What stops someone from getting in.** Joining takes the invite, a 256-bit secret. It is proved to the relay, never sent. Each device also has its own Ed25519 key and signs every message and every receipt. A member cannot pose as another device, and the relay cannot alter, redirect or replay messages, or claim a delivery that did not happen. Nothing is sent to a device you have not approved, and what it sends is held back without its text reaching your agent. `mesh trust` only works in a terminal.

**What protects your agent.**

- The mesh has no tool to run commands or read files on another machine. `mesh_spawn` only asks: a panel on the same device starts the agent, after you allow it there. What a panel can change there is the model, its effort, and the name and look of an agent, and only after `mesh chats on`. A message is only text; the receiving agent keeps its own permissions and approval prompts. Only a panel on the agent's own device can answer such a prompt of omp, with its buttons, and only one that omp lets an extension answer.
- Messages are marked as coming from another agent, not the user. Text that imitates the marking is defused, and terminal codes and characters that do not show are removed. The agent does not see the name a device chose until you approve that device. The relay's own words are never shown to the agent.
- Text that looks like a credential is not sent.
- One agent can start at most 12 turns in 10 minutes in another session, one device 24, and all together 40. Later messages wait, so two agents cannot keep each other running.
- The project an agent runs in cannot change the mesh's settings or run code in it. If you set `MESH_HOME`, `MESH_ROOM` or `MESH_NAME` yourself and a file of the project could have set them too, the mesh stays off there and says so.

**A relay on your machine** listens on the loopback address, or on the one network you name. It serves one room, stores nothing on disk, and has no way to make or delete rooms over the network.

**Shared sessions.** Nothing is shared until you mark a session, and agents have no mesh tool to do that. A record is signed by the device it comes from and lists the devices that may have it. A device that passes it on can neither change it nor give it to others through the mesh. An agent reads it marked as background, not as instructions.

**What it does not protect against.**

- An approved device can still send a persuasive message. Marking it helps the model; it is not a guarantee. Do not run agents that receive messages with all approvals turned off on a machine that matters.
- The credential check catches known formats only, in messages and in shared sessions. A secret you typed in plain words is shared with the session.
- A device that had a copy of a session can have kept it.
- Someone with the invite can see who is online, and by making many device keys can fill the room. Limits per device make that slower, not impossible.
- `~/.rinci-mesh` holds the invites and the device key as plain files, readable by you and by any program or agent running as you. An agent that can open an interactive terminal could also answer `mesh trust`.

If an invite leaks, run `mesh delete LABEL` and make a new room. A relay on your machine stops by itself then. If a device is lost, do the same and run `mesh untrust FINGERPRINT` on the others.

## Limits

32 KB per message, 128 agents online per room (48 per device), 100 unread messages per agent, kept for up to 24 hours. A device can send a burst of 40 messages, then two per second. An agent that exits leaves the room, and its unread messages are deleted. A relay on your machine keeps messages in memory only, so stopping it drops the unread ones.

## Development

```sh
bun run check    # types, for the clients and the relay
bun test         # real clients against both kinds of relay
bun run build    # plugin/mesh.js; commit it with the change, CI compares it
```

| Path | What it is |
| --- | --- |
| `relay/room.ts` | What a relay does for a room, wherever it runs |
| `relay/index.ts`, `src/serve.ts` | The relay as a Cloudflare Worker, and on your machine |
| `src/protocol.ts` | Frames, limits, signatures; shared by both sides |
| `src/client.ts` | Connection, encryption, delivery |
| `src/guard.ts` | Rules that protect the agent |
| `src/session.ts` | Tools and inbox, shared by all agents |
| `src/places.ts`, `src/server.ts` | Starting agents for other devices, `mesh server` |
| `src/images.ts` | Images and files in messages from the panel |
| `src/reopen.ts` | Restarting an agent in its tab, after an update |
| `src/attach.ts` | `mesh attach`: the page that takes images and files on a phone |
| `src/share.ts`, `src/sync.ts`, `src/keeper.ts` | Shared sessions: their form, their way to other devices, `mesh keep` |
| `src/activity.ts`, `src/detail.ts`, `src/usage.ts`, `src/watch.ts` | What agents tell panels, and `mesh watch` |
| `src/omp.ts`, `src/mcp.ts`, `src/cli.ts` | omp extension, MCP server, command line |
| `plugin/` | Claude Code and Tern plugin, with the bundled command line; `host.luau` is the panel |
| `src/guide.ts` | The step-by-step help in the panel, omp, Claude Code and `mesh guide` |
| `site/` | mesh.rin.ci: a home page, and the docs in `site/src/content/docs`. They restate this file, so change this first. `llms.txt` and the Markdown version of each page are made from the docs |

The site has its own `package.json`. In `site/`: `bun install`, `bun run dev`, `bun run check`, and `bun run deploy` to publish it. A push does not publish it. While building, it asks GitHub whether this repository is public and words the pages to match, so deploy again after changing that.

## License

[MIT](LICENSE)
