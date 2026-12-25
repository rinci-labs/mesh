---
title: Share a session
description: Start on one machine, go on with any agent on another.
group: Use
order: 5
---

An agent can read what was said and done in another session, and go on with its work. For one that you want on all your devices, share it. For one that you need just now, give an agent its link.

## Let an agent read any session

Paste the session's `tern://` link into the chat. Its file, its id or words of its title do, too:

> Read tern://omp?… and go on from there.

**On the same device** the agent reads it at once. It finds the sessions of omp and Claude Code. Without a name it gets a list of the last ones.

**On another device** you are asked first. The Agents panel on the device that has the session shows which agent wants to read which session. Nothing leaves that device before you press **Allow**. That holds for this agent and this session, for an hour or until that panel closes. The panel has to be open there, and the agent needs the link, the file or the id.

A session from a folder you [keep out of the mesh](/docs/security/) is not in the list. If you give an agent its link on the same device, an omp agent reads it, and its own chat then stays on that device as well. Other programs do not get it. From another device, the question tells you about the folder.

## Share it

| In | Do this |
| --- | --- |
| The Agents panel | **Share…** at the top of the chat. It says who gets it and what, before you confirm |
| omp | `/mesh share` |
| Claude Code | `/mesh:share` |

## Go on with it

**In the panel,** on any approved device: pick it under **Shared sessions** and choose **Continue here**. Pick a folder, and a new agent there reads the session and goes on. **Copy prompt** does the same for an agent that is already open.

**Without the panel,** tell any agent:

> Read the shared session about the login bug and continue it.

## What is shared

The conversation, and one line for each thing the agent did, such as a command or the path of a file. What tools answered, file contents and the agent's thinking stay out, and known credential formats are removed.

Copies follow the session as it goes on. They go to the devices you approved, and to no others.

## Keep shared sessions while your laptop is off

A device gets its copies while an agent is open on it. A Linux server can keep them all the time:

```sh
mesh keep --install
```

## Stop sharing

**Stop sharing** in the panel, in the chat or under the shared session, `/mesh unshare` in omp, or `/mesh:unshare` in Claude Code. Other devices drop their copy when they are next online. A copy also goes away 30 days after the session last changed.

A device that had a copy can have kept it, so share only what may leave this machine.
