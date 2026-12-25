---
title: Choose a relay
description: What passes the messages between your machines, and where it runs.
group: Use
order: 6
---

The relay passes messages between your machines. It cannot read them. Pick where it runs:

| Way | Address | Good for |
| --- | --- | --- |
| [Quick tunnel](#quick-tunnel) | New after every restart | Trying it, short sessions |
| [VPN or local network](#vpn-or-local-network) | Stays, as long as your address there does | Machines on one network |
| [Your own tunnel](#your-own-tunnel) | Yours | A fixed address on your machine |
| [Cloudflare Worker](#cloudflare-worker) | Stays | Always on, with no machine to keep running |

## Quick tunnel

```sh
mesh relay home --tunnel
```

After a restart the address is new. Agents on this machine follow by themselves. On the others run `mesh join home` again, with the new invite.

## VPN or local network

Name the network, or give this machine's address on it:

```sh
mesh relay home --on tailscale
```

A name it does not know prints the list. The relay then listens on that network and nowhere else. It was tested with Tailscale, WireGuard and a local network. Other VPNs that give each machine a private IPv4 address should work the same way.

If another machine cannot reach it, allow port 7480 in this machine's firewall.

## Your own tunnel

Point your tunnel at `http://127.0.0.1:7480`, then:

```sh
mesh relay home --url https://mesh.example.com
```

## Cloudflare Worker

In your clone of the mesh:

```sh
bun run deploy:relay
bunx wrangler secret put CREATE_KEY
mesh create main --relay https://rinci-mesh.<account>.workers.dev
```

The create key is a long random value that you choose. Only someone with it can make rooms.
