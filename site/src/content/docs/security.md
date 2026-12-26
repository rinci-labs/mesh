---
title: Security
description: What protects your messages and your agents, and what does not.
group: Reference
order: 11
---

## What the relay can see

Room and device ids, which device talks to which, and the size and time of each message. Message text, agent names and folder names are encrypted.

## Messages

Every session makes its own X25519 key and keeps it in memory. Each pair of sessions derives a key from both and the invite, and encrypts with AES-256-GCM. Neither the relay nor others in the room can read a message. Once both sessions have ended, nobody can, not even with the invite and a recording.

Each device signs every message and receipt with its own Ed25519 key. Nobody can pose as another device, and a message that was altered, redirected or replayed is dropped.

## Getting in

Joining takes the invite, a 256-bit secret. It is proved to the relay, never sent. An invite alone does not reach your agents: nothing is sent to a device you have not approved, and what it sends is on hold without your agent seeing the text. Approving takes a person at a terminal.

## Your agent

- The mesh has no tool to run commands or read files on another machine. A panel can change a few things there, each only after a person allowed it at a terminal on that machine: the model and its effort, and sharing a chat it may read (both with `mesh chats on`), and starting agents (`mesh starts on`).
- With `mesh starts on`, an approved device picks a program from the list of those set up there, and a folder there or a repository to clone. To find a folder it can look through the names of folders there, and never files. It can start an agent in any folder there that is not hidden (a name that starts with `.` or `$`, or inside one) or excluded (or inside one); it cannot even tell whether such a folder exists. Network paths, and drives mapped to them, are refused. It cannot send a command, options or a prompt. It can also have an omp agent there restart, with the same session. At most 20 of these in an hour, and nothing starts in an excluded folder.
- An agent can read [sessions saved on its own device](/docs/sessions/), as it could read their files. For one on another device, the Agents panel there asks you, for each agent and each session. It is looked up by its name among saved sessions only, so no other file can be asked for.
- An image is encrypted like a message and checked against its hash. Unlike text, it is not searched for credentials: look at a screenshot before you send it.
- Messages are marked as coming from another agent, not from you. Text that imitates the marking is defused.
- Text that looks like a credential is not sent.
- One agent can start at most 12 turns in 10 minutes in another session, one device 24, and all together 40. So two agents cannot keep each other running.
- A project cannot change the mesh's settings or run code in it.

## What it does not protect against

- **An approved device can still be wrong, or persuasive.** Marking a message helps the model, but it is no guarantee. Do not let an agent that receives messages run with every approval turned off on a machine that matters.
- **A file is sent as it is.** The mesh looks for credentials in the text of messages, not in files you add. It never opens or runs a file it receives; the agent reads it with its own permissions.
- **A message from the panel counts as yours.** Agents act on it as on your own request. Only approved devices can send one, but any program that runs as you on such a device could write one, too.
- **A device that may start agents is trusted with a lot.** It can have a repository of its choice cloned and an agent opened in it, with your accounts, and then write to that agent. Turn on `mesh starts` only where every approved device is yours.
- **The credential check knows common formats only.** A secret in plain words gets through.
- **Keys are files on your machine,** in `~/.rinci-mesh`. Any program or agent that runs as you can read them.
- **Someone with the invite** can see who is online and get in the way. [Delete the room](/docs/privacy/#an-invite-leaked) if it leaks.

Found a hole? Write to [hello@rin.ci](mailto:hello@rin.ci?subject=security) with "security" in the subject.
