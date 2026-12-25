---
title: Set up a server
description: Make a Linux machine a place where your agents start and stay reachable.
group: Start
order: 2.5
---

## On a new server

Sign in as the user your agents should run as, not as root, and run:

```sh
curl -fsSL https://mesh.rin.ci/install.sh | sh
```

It installs [Bun](https://bun.sh) if it is missing, then the mesh. Everything goes into your home folder. When it asks:

1. Pick **3** and paste the invite. To see it, run `mesh invite` on a device that is in the room, or choose **Invite a device** in its panel.
2. Say yes to **Is this a server**.

You can [read the script](https://mesh.rin.ci/install.sh) first.

## On a server that has the mesh

```sh
mesh server
```

This is the same second part. You can run it again at any time: what is done already stays as it is.

## What it does

| Step | Asks you first |
| --- | --- |
| Runs `mesh keep` as a service of your user, from boot on | no |
| Lets your approved devices start agents there and read their chats | yes |
| Installs the [GitHub CLI](https://cli.github.com) for your user, after checking its checksum | yes |
| Signs in to GitHub, for git too | you sign in, in a browser on any device |
| Sets the name and address of your commits: the private one GitHub gives you, or one you type | yes |
| Checks omp, Claude Code, Tern and approved devices, and says what to do | |

## What is left for you

- **Tern** opens the agents. If it is missing, choose **Add remote host…** in Tern on your computer. That installs it there.
- **omp or Claude Code:** install one, run `rinci-mesh`, then start it once to sign in.
- **Approve each other:** run `mesh trust` on both, and compare the fingerprints.

Then open the Agents panel on your computer, choose **New**, and pick the server.

If the service does not start at boot, the setup says so and shows the one command that needs `sudo`.
