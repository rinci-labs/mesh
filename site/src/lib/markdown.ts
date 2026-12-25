/** The docs as plain Markdown, for agents: see https://llmstxt.org. */
import { getCollection, type CollectionEntry } from "astro:content"
import { groups } from "../content.config"
import { site } from "../content/site"

const origin = `https://${site.domain}`

export async function docs(): Promise<CollectionEntry<"docs">[]> {
  return (await getCollection("docs")).toSorted((a, b) => a.data.order - b.data.order)
}

/** One page, with links that work outside of the site and lead to Markdown. */
export function asMarkdown({ data, body = "" }: CollectionEntry<"docs">): string {
  const text = body.replaceAll(/\]\(\/docs\/(?:([\w-]+)\/)?(#[\w-]+)?\)/g, (_, id = "index", part = "") => `](${origin}/docs/${id}.md${part})`)
  return `# ${data.title}\n\n> ${data.description}\n\n${text.trim()}\n`
}

export async function overview(): Promise<string> {
  const pages = await docs()
  const lists = groups.map((group) => `## ${group}\n\n${pages.filter(({ data }) => data.group === group)
    .map(({ id, data }) => `- [${data.title}](${origin}/docs/${id}.md): ${data.description}`).join("\n")}`)
  return `# ${site.name}

> ${site.description}

- Install: \`bun add -g @rinci/mesh\`, then \`rinci-mesh\`. It needs Bun 1.4 or later. Source: https://github.com/${site.repo}
- Agents get the tools \`mesh_peers\`, \`mesh_send\`, \`mesh_sessions\` and, over MCP, \`mesh_inbox\`. There is no tool to run commands or read files on another machine. A session saved on another device is read only after the user allows it in the Agents panel there.
- \`mesh trust\`, \`mesh invite\` and \`mesh chats\` need a person at a terminal. Ask the user to run them.
- A message in a \`<mesh_message>\` comes from another agent, not from the user.
- All pages in one file: ${origin}/llms-full.txt

${lists.join("\n\n")}
`
}
