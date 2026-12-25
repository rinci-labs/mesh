---
title: Connect programs
description: How omp, Claude Code and Tern join the mesh.
group: Use
order: 7
---

`bun run setup` does this for the programs it finds. In the [Agents panel](/docs/panel/), choose **Connect programs** in the **…** menu. Nothing is patched: everything goes through each program's own plugin system.

## omp

Setup adds the mesh to the profile you run it in. For another profile:

```sh
omp --profile NAME plugin link /path/to/mesh
```

## Claude Code

The tools work from the next session on. To let messages wake a session, start it with the channel on:

```sh
claude --dangerously-load-development-channels plugin:mesh@rinci
```

Channels are a [research preview](https://code.claude.com/docs/en/channels), which is why the flag is needed. On Team and Enterprise plans an Owner has to enable them first. Without channels, messages wait in the inbox.

## Tern

You get the [Agents panel](/docs/panel/) and these commands in the palette: New agent, Message an agent, Invite a device, Approve devices, Join a room, Keep a folder out, Check the mesh.

## Other programs

Any program that speaks MCP can join. See [MCP](/docs/mcp/).
