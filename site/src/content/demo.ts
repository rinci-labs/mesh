/**
 * The simulation on the home page: four agents, and what happens after each thing a
 * visitor can ask. It shows only what the mesh does, with the animals of the panel.
 */
export const cast = {
  fox: { name: "Fox", program: "omp", device: "laptop", repo: "shop-web", scene: "ocean", tint: "#1f6fb2", context: 8 },
  cat: { name: "Cat", program: "Claude Code", device: "laptop", repo: "shop-web", scene: "sunset", tint: "#a34a2c", context: 5 },
  penguin: { name: "Penguin", program: "omp", device: "desktop", repo: "shop-web", scene: "night", tint: "#4a3f9c", context: 14 },
  koala: { name: "Koala", program: "Claude Code", device: "server", repo: "shop-api", scene: "forest", tint: "#2c7a4d", context: 11 },
} as const

export type Who = keyof typeof cast

export type Act =
  /** One thing it does, as the panel lists it. */
  | { who: Who; does: string }
  /** It writes to another agent, and goes on, waits for the answer, or is done. */
  | { who: Who; to: Who; text: string; then?: "wait" | "done" }
  /** It answers its user, and is done. */
  | { who: Who; says: string }

export interface Task {
  who: Who
  ask: string
  acts: Act[]
}

export const tasks: Task[] = [
  {
    who: "fox",
    ask: "Ask Koala which port staging uses, then fix our config",
    acts: [
      { who: "fox", to: "koala", text: "Which port does staging use?", then: "wait" },
      { who: "koala", does: "Read deploy/compose.yml" },
      { who: "koala", to: "fox", text: "8443. The old one, 8080, is closed.", then: "done" },
      { who: "fox", does: "Edit src/config.ts" },
      { who: "fox", says: "Staging uses 8443. I changed it in src/config.ts." },
    ],
  },
  {
    who: "penguin",
    ask: "Let Fox review my login change",
    acts: [
      { who: "penguin", does: "Run git diff" },
      { who: "penguin", to: "fox", text: "Can you review the login change on branch login-v2?", then: "wait" },
      { who: "fox", does: "Run git diff main...login-v2" },
      { who: "fox", does: "Read src/login.ts" },
      { who: "fox", to: "penguin", text: "It works. A test for an expired session is missing.", then: "done" },
      { who: "penguin", does: "Edit tests/login.test.ts" },
      { who: "penguin", says: "Fox found one gap: an expired session. I added a test for it, and it passes." },
    ],
  },
  {
    who: "koala",
    ask: "Tell the others that staging restarts at six",
    acts: [
      { who: "koala", does: "Look who is online" },
      { who: "koala", to: "fox", text: "Staging restarts at six. Push before that." },
      { who: "koala", to: "penguin", text: "Staging restarts at six. Push before that." },
      { who: "koala", to: "cat", text: "Staging restarts at six. Push before that." },
      { who: "koala", says: "Done. Fox, Penguin and Cat know." },
      { who: "fox", says: "Noted. My changes are pushed." },
      { who: "penguin", says: "Noted. I push the login test first." },
      { who: "cat", says: "Noted. Nothing open here." },
    ],
  },
  {
    who: "cat",
    ask: "Is the deploy done?",
    acts: [
      { who: "cat", to: "koala", text: "Is the last deploy done?", then: "wait" },
      { who: "koala", does: "Run docker compose ps" },
      { who: "koala", to: "cat", text: "Yes, two minutes ago. All services are healthy.", then: "done" },
      { who: "cat", says: "Yes. It went out two minutes ago, and all services are healthy." },
    ],
  },
  {
    who: "fox",
    ask: "Who is online?",
    acts: [
      { who: "fox", does: "Look who is online" },
      { who: "fox", says: "Three others: Koala on the server, Penguin on the desktop, and Cat here on the laptop." },
    ],
  },
]
