import type { APIRoute } from "astro"
import { getCollection } from "astro:content"

export const GET: APIRoute = async ({ site }) => {
  const docs = await getCollection("docs")
  const pages = ["/", ...docs.map(({ id }) => (id === "index" ? "/docs/" : `/docs/${id}/`))]
  const origin = site ?? new URL("https://mesh.rin.ci")
  const urls = pages
    .map((path) => `  <url><loc>${new URL(path, origin).href}</loc></url>`)
    .join("\n")

  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`,
    { headers: { "Content-Type": "application/xml; charset=utf-8" } },
  )
}
