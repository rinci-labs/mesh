---
title: Commands
description: Everything the mesh command can do.
group: Reference
order: 10
---

`mesh help` prints this list too.

## Rooms

| Command | What it does |
| --- | --- |
| `mesh relay LABEL --tunnel` | Run a room on this machine, through a quick tunnel |
| `mesh relay LABEL --on NETWORK` | The same, on a VPN or local network |
| `mesh relay LABEL --url URL` | The same, behind a tunnel of your own |
| `mesh create LABEL --relay URL` | Make a room on a Cloudflare Worker |
| `mesh join LABEL` | Join with an invite, or again after the room moved |
| `mesh invite [LABEL]` | Show the invite |
| `mesh use LABEL` | Pick the room that new agents join |
| `mesh rooms` | List rooms, and this device's fingerprint |
| `mesh leave LABEL` | Forget a room on this machine |
| `mesh delete LABEL` | Delete a room for everyone |

## Devices and privacy

| Command | What it does |
| --- | --- |
| `mesh trust` | Review and approve devices |
| `mesh untrust FINGERPRINT` | Withdraw an approval |
| `mesh starts on` or `off` | Let your approved devices [start agents here](/docs/devices/#start-agents-there), or stop that |
| `mesh chats on` or `off` | Open or close chats here to your approved devices |
| `mesh exclude [FOLDER]` | Keep a folder out, or list the ones that are |
| `mesh include FOLDER` | Undo that |

## Agents

| Command | What it does |
| --- | --- |
| `mesh peers` | List the agents online |
| `mesh send NAME [TEXT] [--wait S]` | Write to an agent |
| `mesh watch` | The mesh as JSON lines, for a panel of your own |

## Shared sessions

| Command | What it does |
| --- | --- |
| `mesh sessions [ID]` | List them, or read one |
| `mesh share SESSION` | Share a session from the command line |
| `mesh unshare SESSION` | Stop |
| `mesh server` | [Set up this Linux machine](/docs/server/) for agents from your other devices |
| `mesh keep [--install]` | Keep copies here, also with no agent open |

## Setup

| Command | What it does |
| --- | --- |
| `mesh guide` | How to use it, step by step |
| `mesh doctor` | Check the setup and say what to fix |
| `mesh update` | Install the newest mesh from npm and connect omp, Claude Code and Tern to it again. A clone of the repository is left alone: pull it, then run `bun run setup` |
| `mesh mcp` | Run the [MCP server](/docs/mcp/) |

`MESH_ROOM` picks a room by label, `MESH_NAME` names an agent, and `MESH_HOME` moves the folder with the settings.
