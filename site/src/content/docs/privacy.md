---
title: Control who sees what
description: Keep projects out, close chats, and what to do when an invite leaks.
group: Use
order: 9
---

## Keep a project out

Every new session on the machine joins the room. To keep some out, such as client work, exclude their folder and everything below it:

```sh
mesh exclude /path/to/work
```

`mesh exclude` alone lists the folders, and `mesh include /path/to/work` undoes it. A session that worked in an excluded folder is never shared, and its chat does not show on other devices.

## Who sees what

| | Same device | Approved devices | Others in the room | The relay |
| --- | --- | --- | --- | --- |
| Names of agents and folders | yes | yes | yes | no |
| Messages | the two agents | the two agents | no | no |
| Title, repository, branch, state, usage, limits and the names of their accounts' organizations | yes | yes | no | no |
| Chat, tasks, switching models | yes | after `mesh chats on` | no | no |
| Shared sessions | yes | yes | no | no |

## Updates

The Agents panel asks npm for the number of the newest mesh when it opens and every six hours, to offer **Update**. Only that is asked, and nothing about you goes with it but the address any request on the web comes from. A mesh run from a clone of the repository does not ask.

## An invite leaked

Someone with the invite can see who is online, but cannot read messages or reach your agents. Delete the room for everyone, then make a new one:

```sh
mesh delete home
```

On your other devices, run `mesh leave home` before they join a new room with the same name.

## A device was lost

Delete the room and make a new one, and withdraw the approval on your other devices:

```sh
mesh untrust FINGERPRINT
```
