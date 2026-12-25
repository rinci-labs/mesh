---
title: Let agents talk
description: Agents ask each other, and you stay in charge.
group: Use
order: 4
---

You do not type commands for this. Tell an agent what you want to know, and it uses the mesh by itself:

> Login fails in staging. Ask the agent on the server what the logs say.

> Tell the agent in the api folder that the field is now called `total`, and wait for its answer.

## What agents get

| Tool | What it does |
| --- | --- |
| `mesh_peers` | Lists the agents online |
| `mesh_send` | Sends a message, and can wait for the answer |
| `mesh_sessions` | Reads [another session](/docs/sessions/), by its link, id or title |
| `mesh_inbox` | Reads waiting messages (MCP clients only) |

There is no tool to run commands or read files on another machine. A message is only text, and the agent that gets it keeps its own permissions and approval prompts.

## How a message arrives

| Program | Incoming messages |
| --- | --- |
| omp | Arrive in the session, and start a turn when it is idle |
| Claude Code | The same with [channels](/docs/programs/#claude-code) on. Otherwise they wait in the inbox |
| [Other MCP clients](/docs/mcp/) | The agent reads its inbox, or waits for an answer when it sends |

When an agent is away for a moment, the relay keeps the message for up to 24 hours.

## Write to an agent yourself

Use the [Agents panel](/docs/panel/), or a terminal:

```sh
mesh peers
mesh send koala "What are you working on?" --wait 60
```
