---
title: Add a device
description: Let agents on your laptop, desktop and server reach each other.
group: Start
order: 2
---

A new device needs two things: the invite, to enter the room, and your approval, to reach your agents.

## 1. Install the mesh there

Run this on the new device. When it asks for a room, pick **3** and paste the invite from step 2.

```sh
bun add -g @rinci/mesh
rinci-mesh
```

## 2. Show the invite

On the device that is in the room already:

**In the Agents panel:** open the **…** menu and choose **Invite a device**.

**In a terminal:**

```sh
mesh invite
```

Treat the invite like a password and send it over a private channel.

## 3. Join

Done already if you picked **3**. If not: on the new device, choose **Join with an invite** in the panel, or run this and paste the invite when asked:

```sh
mesh join home
```

## 4. Approve each other

Open an agent on both devices. Then choose **Approve devices** in the panel, or run this, on **both** of them:

```sh
mesh trust
```

Each shows the fingerprint of the other. Compare them, then answer yes. Until you do, messages from the new device are on hold, and nothing is sent to it.

## Start agents there

You can start an agent on that device from the panel on this one. Its user allows it once, in a terminal there:

```sh
mesh starts on
```

Then choose **New** in the panel here, and the device. Pick one folder or more: a repository in its home folder, a folder an agent worked in before, any other found under **Any folder** that is not hidden or excluded and not on the network, or a repository on GitHub. What is not there yet is cloned to `~/code`. The agent works in the first one you pick and can reach the others.

On a Linux server, [`mesh server`](/docs/server/) sets all of this up. Otherwise the device needs:

- **Tern, running.** The agent opens in a tab of it.
- **Something of the mesh, running:** the Agents panel, or on a Linux server `mesh keep --install`.
- **omp or Claude Code, signed in there.**
- **For private repositories, git signed in there.** The easiest way is the [GitHub CLI](https://cli.github.com): `gh auth login`. With it, the panel also lists your repositories on GitHub.

Sign-ins stay on their device; the mesh never sends them. `mesh doctor` there says whether git is signed in. `mesh starts off` ends it.

## Remove a device

```sh
mesh rooms                 # on that device: shows its fingerprint
mesh untrust FINGERPRINT   # on the others
```

If the device was lost, also [make a new room](/docs/privacy/#an-invite-leaked).
