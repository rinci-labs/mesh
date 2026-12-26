---
title: Agents panel
description: All your agents in one place, with their chats, tasks, usage and limits.
group: Start
order: 3
---

The panel is part of the [Tern](https://stencil.so/tern) plugin. Open the command palette and choose **Agents panel**.

**On a phone:** connect Tern to a computer that has the plugin and is in your room, open the command palette there and choose **New Agents panel block**. The panel runs on that computer, so the phone needs no setup of its own.

## What you see

**On the left,** a card for each agent on all your devices, grouped by repository, with those at work first. It shows what the agent is on, what it does right now, how many of its tasks are done, its branch, its model, and how full its context is. Above the cards are your devices: a light for each that is online, and how many agents run there. Click one to group the cards by device. A device with no agent open shows as online while [`mesh keep`](/docs/sessions/) runs on it. Below the cards are the sessions you shared and the limits of each account your agents use. With several Claude accounts in omp, each has a card named after its organization and plan, such as “Mulfu · Team 5x”; omp moves on to the one with most room.

**Subagents** that an omp agent starts show under its card while they work, each with its task, the tool it runs and for how long, and below that how many are done. Above its chat, **Subagents** lists them all, done or not, with their model, context and cost. Each agent's subagents of the last half hour stay there.

**On the right,** the chat of the agent you picked, as it goes on. What it writes to another agent has a bubble of its own, such as “foxieee → Koala”, and so has the answer. An agent keeps the version it was opened with, so after an update its chat offers **Reopen**.

## Make it yours

**Customize** at the top of a chat gives an agent:

| | |
| --- | --- |
| A name | Shows on its card and in its chat. Other agents can write to it by this name |
| An animal | One of twenty. Every agent has one from the start, and is called by it until you give it a name: tell another agent to “ask Bear”, and it knows who that is |
| A background | A pixel landscape that moves: ocean, forest, sunset, berry, sand or night. You set its opacity, its blur, how fast it moves, and how solid the bubbles are |

The agent keeps this for its session, also after you close and resume it, and shows it on all your devices. An agent that runs an older version, or another MCP client, cannot keep it. Then only the device you set it on shows it, for as long as the agent runs.

**Your name** in the **…** menu is what agents call you when you write to them from that device. It starts as the name of your account there. Approved devices can see it.

## What you can do

| To | Do this |
| --- | --- |
| Start an agent | **New**, then pick the device, one or more folders or repositories, and the program. **Any folder** looks through the folders of that device, drive by drive: open one, then **Pick this folder**. Or type a path and press Enter. Or group the list by device and press **+** next to one. [On another device](/docs/devices/#start-agents-there) it has to be allowed there first |
| Write to an agent | Pick its card and type. Enter sends, Shift+Enter makes a new line |
| Send images and files | Paste them with Ctrl+V, drop them on the panel, or press **+** in the field. On a phone that button opens a small page: tap **+** there for your photos, the camera or a file. Up to four in a message; the text names each, as `[Image #1]` or `[File #2]`, so you can say which one you mean. The agent sees an image. Of a file it only gets where it is on its device, and reads what it needs |
| Rename an agent | Right-click its card, or hold it on a phone, then **Rename…** |
| Update the mesh | **Update** at the top shows when a newer mesh is out, and **⋯** › **Update the mesh…** is always there. It runs `mesh update` in a terminal. Reopen this panel and your agents afterwards |
| Update an open agent | **Reopen** above the field (omp in a tab of Tern). It restarts in its tab and goes on with the same session. For Claude Code, close it and run `claude -c`. For an agent on another device, that device has to [allow starts](/docs/devices/#start-agents-there) |
| Go to the next agent | Up and Down in an empty field, or Alt+Up and Alt+Down |
| Switch model or effort | The menus under the field (omp only) |
| Share the session | **Share…** at the top. It says who gets it and what. For an agent on another device, that device has to [open its chats](#chats-on-other-devices) first |
| Bring another agent into a chat | **Share…**, then **Add** next to the agent. This shares the chat, and the agent reads it and says hello there. Its face then shows at the top |
| Go on with a shared session | Pick it under **Shared sessions**, then **Continue here** starts a new agent that reads it |
| Group the list by repository, folder, state or device | The **…** menu |
| Let an agent bring in another one | Tell it to, such as “ask for a reviewer”. **Allow** or **Deny** shows above the field, with the whole task |
| Answer an agent that waits for you | Its card says what it asks, the title counts them, and a notice comes up. Open it: a tool call it wants to run has **Allow**, **Allow for this session** and **Deny** above the field (omp on this device). To a question of omp on this device, write your answer in the field. Otherwise, or always, **Go to its tab** |
| Go to an agent's tab | Right-click its card, or hold it on a phone, then **Go to its tab** (agents in Tern on this device) |
| Fold a group | Click its name |
| Fold the list to a strip of faces | The button next to **…** |
| Add, approve or rename a device | The **…** menu. A name is yours alone: each device has its own names for the others |
| Connect omp, Claude Code or another program | **Connect programs** in the **…** menu |
| See what works and what to fix | **Check the mesh** in the **…** menu |
| Read how something works | **How to…** in the **…** menu |
| Keep a folder out | The **…** menu |

Your message arrives with your name, marked as written in a panel. What you write on another approved device shows on your side too, with the name of that device. The agent takes it as your own request, also when you ask it to write to another agent. A message does not approve a tool call: only the buttons above the field do, in a panel on the agent's own device, and the agent's own prompt in its tab stays open beside them. An agent at work reads it at its next step. While omp waits for the answer to its question, what you write there is that answer.

## What each program tells

| | Chat | Tasks | Context | Cost | Account limits | Model switching |
| --- | --- | --- | --- | --- | --- | --- |
| omp | yes | yes | yes | yes | yes, where `omp usage` covers the provider | yes |
| Claude Code | yes | yes | tokens, without the maximum | after the first turns | no | no |
| Codex, Cursor and other MCP clients | no | no | no | no | no | no |

Claude Code does not give its account limits to plugins. Use `/usage` there.

MCP clients still have a card, and you can write to them. MCP has no way to show their chat, and nothing wakes them: they read your message when they check their mesh inbox.

## Chats on other devices

Title, repository, branch, state, usage and limits show on every approved device. Chats, tasks, subagents and model switching stay on the device where the agent runs, until you open them there:

```sh
mesh chats on
```

This opens them to all devices approved there. They can then also share a session, which gives a copy to the devices approved there and no others. `mesh chats off` closes them again.
