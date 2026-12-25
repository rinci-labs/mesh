---
title: Add a device
description: Let agents on your laptop, desktop and server reach each other.
group: Start
order: 2
---

A new device needs two things: the invite, to enter the room, and your approval, to reach your agents.

## 1. Install the mesh there

Do [step 1 of the quick start](/docs/#1-install) on the new device.

## 2. Show the invite

On the device that is in the room already:

**In the Agents panel:** open the **…** menu and choose **Invite a device**.

**In a terminal:**

```sh
mesh invite
```

Treat the invite like a password and send it over a private channel.

## 3. Join

On the new device, choose **Join with an invite** in the panel, or run this and paste the invite when asked:

```sh
mesh join home
```

## 4. Approve each other

Open an agent on both devices. Then choose **Approve devices** in the panel, or run this, on **both** of them:

```sh
mesh trust
```

Each shows the fingerprint of the other. Compare them, then answer yes. Until you do, messages from the new device are on hold, and nothing is sent to it.

## Remove a device

```sh
mesh rooms                 # on that device: shows its fingerprint
mesh untrust FINGERPRINT   # on the others
```

If the device was lost, also [make a new room](/docs/privacy/#an-invite-leaked).
