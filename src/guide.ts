/** How to use the mesh, for the panel in Tern, `/mesh help` in omp, `/mesh:help` in Claude Code and `mesh guide`. */
export interface Topic {
  id: string;
  title: string;
  /** Markdown. */
  text: string;
  /** Buttons of the panel that do it. */
  acts: string[];
}

export const GUIDE: Topic[] = [
  {
    id: "talk", title: "Let agents ask each other", acts: [],
    text: `Tell any agent what you want to know. It finds the other one and asks:

> Ask the agent in the api folder which field holds the total, and wait for its answer.

You can also write to an agent yourself: pick its card in the Agents panel, or run \`mesh send NAME "your message"\`.`,
  },
  {
    id: "programs", title: "Connect more agents", acts: ["new", "setup"],
    text: `**omp and Claude Code:** choose *Connect programs*, or run \`rinci-mesh\` (in a clone of the mesh: \`bun run setup\`). It adds the mesh to each program it finds. Sessions that were open already join after a restart.

**omp with several profiles:** the mesh is added to one profile at a time. *Connect programs* lists the others with the command for each.

**Other programs that speak MCP,** such as Cursor or Codex: add a stdio server with the command \`mesh mcp\`. *Connect programs* shows its full path. They can send, wait for an answer, and read their inbox.

**A new session:** choose *New agent*, pick one or more repositories and the program, or open the program as always. It shows up by itself.`,
  },
  {
    id: "look", title: "Give an agent a name and a look", acts: [],
    text: `Open its chat and choose *Customize*: a name, an animal, and a background that moves. Other agents can write to it by that name, or by its animal while it has none. In omp, \`/mesh name NAME\` sets the name too.

What agents call **you** is under *Your name* in the **…** menu.`,
  },
  {
    id: "spawn", title: "Let an agent bring in another one", acts: [],
    text: `Tell an agent to ask for one, such as "ask for a reviewer for this change". The panel shows its name, folder, model and task above the field. Choose *Allow*, and it opens in a tab of its own, does the task and sends the result back. Without your answer nothing starts.`,
  },
  {
    id: "devices", title: "Add another device", acts: ["invite", "trust"],
    text: `1. Install the mesh there: see https://mesh.rin.ci/docs/
2. Here, choose *Invite a device*, or run \`mesh invite\`. It shows the invite. Treat it like a password.
3. There, choose *Join with an invite* in the panel, or run \`mesh join home\`, and paste it.
4. Open an agent on both. Then choose *Approve devices*, or run \`mesh trust\`, on **both**, and compare the fingerprints.`,
  },
  {
    id: "share", title: "Share a session", acts: [],
    text: `1. Open the chat of an agent on this device and choose *Share…* at the top. It says who gets it and what. Or type \`/mesh share\` in omp, or \`/mesh:share\` in Claude Code.
2. On another approved device, open the panel, pick it under *Shared sessions* and choose *Continue here*. Or tell any agent there: "Read the shared session about the login bug and continue it."

It gets the conversation and what was done, without what tools answered. *Stop sharing* takes it back.

**To bring another agent into the chat,** choose *Add* next to it on the same page. It reads the chat, says so there, and asks what to take on.`,
  },
  {
    id: "chats", title: "Read chats from your other devices", acts: ["chatson"],
    text: `Chats, tasks and model switching stay on the device where the agent runs. To see them on your other devices too, choose *Open chats to my devices* **there**, or run \`mesh chats on\`. All devices approved there can then read them.`,
  },
  {
    id: "starts", title: "Start an agent on another device", acts: ["new"],
    text: `1. **There,** run \`mesh starts on\` once, or \`mesh server\` on a Linux server, which does step 2 too. All devices approved there can then start omp and Claude Code in its repositories, with the accounts it is signed in to.
2. **There,** keep the Agents panel open, or run \`mesh keep --install\` on a Linux server. Tern has to run too: the agent opens in a tab of it.
3. Here, choose *New agent* and the device, pick one or more repositories, then the program. What is not there yet is cloned to \`~/code\`.

For private repositories, sign in there first: \`gh auth login\`. Sign-ins are never sent between devices.`,
  },
  {
    id: "server", title: "Set up a server", acts: [],
    text: `On a new Linux server, run \`curl -fsSL https://mesh.rin.ci/install.sh | sh\` and answer its questions. If the mesh is there already, run \`mesh server\`.

It keeps the server reachable from boot on, lets your devices start agents there, signs in to GitHub, and says what is still missing. The server also keeps your shared sessions while your laptop is off.`,
  },
  {
    id: "private", title: "Keep work out", acts: ["exclude"],
    text: `Every new session joins. To keep a project out, choose *Keep a folder out*, or run \`mesh exclude /path/to/work\`. Then restart the agents in it.`,
  },
  {
    id: "fix", title: "Something does not work", acts: ["doctor"],
    text: `Choose *Check the mesh*, or run \`mesh doctor\`. It says what works and what to fix. An agent that does not show up was mostly open before the mesh was added: restart it.`,
  },
];

export const guideText = () => `${GUIDE.map(({ title, text }) => `${title.toUpperCase()}\n${text.replaceAll("**", "").replaceAll(/(?<!\w)\*(\S[^*]*)\*/g, "\"$1\"")}`).join("\n\n")}\n\nMore: https://mesh.rin.ci/docs/`;
