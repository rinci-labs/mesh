---
title: Troubleshooting
description: Find out what is wrong, and fix it.
group: Reference
order: 13
---

Start here. It checks the room, the connection and the plugins, and says what to fix:

```sh
mesh doctor
```

## An agent does not show up

- It was open before you installed or joined. Restart it.
- Its folder is excluded. `mesh exclude` lists them.
- It runs in an omp profile without the mesh. See [omp](/docs/programs/#omp).
- It is in another room. `mesh rooms` marks the current one with a star.

## Messages do not arrive

- The device waits for approval. Run `mesh trust` on **both** devices, with an agent open on each.
- Claude Code shows nothing by itself without [channels](/docs/programs/#claude-code). Ask it to read its mesh inbox.

## The room is offline

- The relay on your machine stopped. Start it again with the option you used before, such as `mesh relay home --tunnel`.
- After a restart, a quick tunnel has a new address. Run `mesh join home` on the other machines, with the new invite. For an address that stays, [choose another relay](/docs/relay/).
- On a VPN, allow port 7480 in the firewall of the machine that runs the relay.

## A chat says it stays on its device

Run `mesh chats on` on the device where that agent runs. See [Agents panel](/docs/panel/#chats-on-other-devices).

## The mesh is off in a project

A file of the project sets `MESH_HOME`, `MESH_ROOM` or `MESH_NAME`, and so do you. A project must not decide where your keys are, so the mesh stays off there. Remove one of the two.
