---
title: Share a session
description: Start on one machine, go on with any agent on another.
group: Use
order: 5
---

An agent on another machine, or in another program, can read a session you share and go on with its work.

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

## Read it while your laptop is off

A device gets its copies while an agent is open on it. A Linux server can keep them all the time:

```sh
mesh keep --install
```

## Stop sharing

**Stop sharing** in the panel, in the chat or under the shared session, `/mesh unshare` in omp, or `/mesh:unshare` in Claude Code. Other devices drop their copy when they are next online. A copy also goes away 30 days after the session last changed.

A device that had a copy can have kept it, so share only what may leave this machine.
