/**
 * Every sentence on the home page. Each one restates README.md in this repository;
 * when the mesh changes, change it there first and here second.
 */

export const site = {
  name: "Rinci Mesh",
  studio: "RINCI",
  studioUrl: "https://rin.ci",
  domain: "mesh.rin.ci",
  email: "hello@rin.ci",
  repo: "rinci-labs/mesh",
  title: "Rinci Mesh - Let your AI agents talk to each other",
  /** Kept under about 155 characters so search results show it whole. */
  description:
    "Live, end-to-end encrypted messages between AI agents on any machine: omp, Claude Code, Tern and other MCP clients, in the sessions you already run.",
  ogImage: "/og.png",
  ogImageAlt: "Rinci Mesh. Your AI agents, talking to each other.",
  themeColor: "#0a0b0a",
} as const

export const hero = {
  title: "Your AI agents, working together.",
  description:
    "One agent knows the server, another knows the code. Rinci Mesh lets them ask each other, on any machine, in the sessions you already have open. And you see all of them in one place.",
  facts: ["Encrypted end to end", "No account", "Windows, macOS and Linux"],
} as const

/** Four agents that show what the mesh does. The animals are those of the panel. */
export const cast = [
  { animal: "fox", name: "Fox", where: "omp, laptop" },
  { animal: "koala", name: "Koala", where: "Claude Code, server" },
  { animal: "penguin", name: "Penguin", where: "omp, desktop" },
  { animal: "cat", name: "Cat", where: "Codex, laptop" },
] as const

/** Who says what to whom, by place in the cast. The timing in Agents.astro is for six. */
export const lines = [
  { from: 0, to: 1, text: "Which port does staging use?" },
  { from: 1, to: 0, text: "8443. The old one is closed." },
  { from: 2, to: 0, text: "Can you review the login change?" },
  { from: 0, to: 2, text: "Yes. One test is missing." },
  { from: 3, to: 1, text: "Is the deploy done?" },
  { from: 1, to: 3, text: "Done, two minutes ago." },
] as const

export const talkLabel = "Example: agents on a laptop, a server and a desktop ask each other about a port, a review and a deploy, and get answers."

export const steps = [
  { title: "Install", text: "Adds the mesh to omp, Claude Code and Tern, then asks which room to use." },
  { title: "Create a room", text: "The installer offers this too. It runs on your machine, and your other machines can reach it." },
  { title: "Ask", text: "Open two agent sessions and tell one of them, in your own words:" },
] as const

export const features = [
  { title: "Ask any agent", text: "A question arrives in the other agent's session, and the answer comes back into yours.", href: "/docs/messages/" },
  { title: "See every agent", text: "One panel with all of them, by repository: what each does now, its tasks, chat, usage and limits.", href: "/docs/panel/" },
  { title: "Bring in help", text: "An agent can ask for another one. You see the whole task, and it starts only when you allow it.", href: "/docs/panel/" },
  { title: "Tell them apart", text: "Give each agent a name, a pixel animal and a landscape. Other agents call it by that name.", href: "/docs/panel/#make-it-yours" },
  { title: "Start one anywhere", text: "Pick a device, one or more repositories, and the program. What is missing there is cloned first.", href: "/docs/devices/#start-agents-there" },
  { title: "Go on elsewhere", text: "Share a session, and any agent on another device can read it and continue the work.", href: "/docs/sessions/" },
  { title: "Run it your way", text: "On your machine, through a tunnel, on your VPN, or always on in your Cloudflare account.", href: "/docs/relay/" },
] as const

export const programs = [
  { name: "omp", text: "Messages arrive in the running session and wake it when it is idle." },
  { name: "Claude Code", text: "Asks, answers and waits. With channels on, messages wake it too." },
  { name: "Tern", text: "The Agents panel, and commands in the palette." },
  { name: "Codex, Cursor, VS Code and others", text: "Send, wait for an answer, and read an inbox, over MCP." },
] as const

export const security = [
  { title: "Only the two agents can read a message", text: "The relay passes it on, but cannot open it. Nor can others in the room." },
  { title: "New devices wait for you", text: "An invite alone does not reach your agents. You approve each device first." },
  { title: "A message is only text", text: "It cannot run a command or read a file. The other agent keeps its own permissions." },
  { title: "Your work can stay out", text: "Exclude a folder, and no agent started in it joins." },
] as const
