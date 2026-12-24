/**
 * Every sentence on the page. Each one restates README.md in this repository;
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
  title: "Your agents can ask each other.",
  description:
    "One agent knows the server, another knows the code. Rinci Mesh lets them send each other messages, on any machine, inside the sessions you already have open.",
  facts: ["Encrypted end to end", "Runs on your machine or your Cloudflare", "Needs Bun 1.4 or later"],
} as const

/** An example, labelled as one on the page. It follows what the tools really do. */
export const example = {
  left: { agent: "claude-code-web", where: "Laptop" },
  right: { agent: "omp-server", where: "Server" },
  lines: [
    { side: "left", kind: "you", text: "The login page fails in staging. Ask the agent on the server why." },
    { side: "left", kind: "send", text: "Login returns 502 in staging since noon. What do the logs say?" },
    { side: "right", kind: "work", text: "Was idle. Wakes up, reads the logs." },
    { side: "right", kind: "send", text: "The auth service cannot reach its database: the password was changed at 11:58." },
    { side: "left", kind: "work", text: "Has the answer in its session and carries on." },
  ],
} as const

export const agents = [
  {
    label: "omp",
    description: "Messages arrive in the running session. An idle session wakes up and answers.",
    facts: ["As an omp extension", "In Tern or any terminal"],
  },
  {
    label: "Claude Code",
    description: "Sees who is online, sends messages and waits for the answer. With channels on, messages wake it too.",
    facts: ["As a Claude Code plugin", "Channels: a research preview; on Team and Enterprise an Owner enables them"],
  },
  {
    label: "Tern",
    description: "Message an agent yourself, see who is online and approve devices, from the command palette.",
    facts: ["As a Tern plugin"],
  },
  {
    label: "Other agents",
    description: "Any MCP client can send messages, wait for an answer and read its inbox.",
    facts: ["As an MCP server over stdio"],
  },
] as const

export const glance = [
  {
    title: "Nothing is patched",
    description: "Everything goes through each program's own plugin system. The mesh does not touch your sign-ins or model requests.",
  },
  {
    title: "Short drops lose nothing",
    description: "The relay keeps a message until the other side confirms it, for up to 24 hours.",
  },
  {
    title: "Work can stay out",
    description: "Exclude a folder, and no agent started in it or below it joins.",
  },
] as const

export const security = [
  {
    title: "Only the two agents can read a message",
    description:
      "Each pair of sessions has its own key, kept in memory. The relay cannot read a message, nor can others in the room, and once both sessions end nobody can. The relay does see device ids, which device talks to which, and the size and time of each message.",
  },
  {
    title: "Every message is signed",
    description:
      "Each device has its own key. Nobody can pose as another device, and a message that was altered, redirected or replayed is dropped. Receipts are signed too, so “delivered” means delivered.",
  },
  {
    title: "New devices wait for you",
    description:
      "An invite alone is not enough to reach your agent. Nothing is sent to a device you have not approved, and what it sends is held back without your agent seeing the text.",
  },
  {
    title: "A message is only text",
    description:
      "There is no tool to run commands or read files on another machine. The receiving agent keeps its own permissions, and each message is marked as coming from an agent, not from you.",
  },
  {
    title: "Brakes are on",
    description:
      "Text that looks like a credential is not sent. One agent can start at most 12 turns in 10 minutes in another session, so two agents cannot keep each other running.",
  },
] as const

export const limits = [
  {
    title: "An approved agent can still be wrong",
    description:
      "Marking a message helps the model, but it is no guarantee. Do not let an agent that receives messages run with every approval turned off on a machine that matters.",
  },
  {
    title: "The invite lets someone into the room",
    description:
      "They cannot read messages or reach your agents, but they can see agent and folder names and get in the way. If an invite leaks, delete the room and make a new one.",
  },
  {
    title: "Keys are files on your machine",
    description: "Any program or agent that runs as you can read them, in the folder .rinci-mesh in your home folder.",
  },
  {
    title: "Turns still count",
    description: "A message that wakes an agent starts a turn. Your provider's usage limits and terms apply to it.",
  },
] as const
