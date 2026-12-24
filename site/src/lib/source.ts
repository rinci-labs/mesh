/**
 * Whether the repository can be read without signing in, found out while the
 * site builds. Until it can, the page says so and does not link to it. Any
 * other answer than yes or no stops the build. Redeploy after publishing it.
 *
 * `MESH_SOURCE` set to `public` or `private` skips the lookup.
 */
export async function isPublic(repo: string): Promise<boolean> {
  const forced = process.env.MESH_SOURCE
  if (forced) return forced === "public"
  const response = await fetch(`https://github.com/${repo}`, { method: "HEAD" })
  if (response.status === 200) return true
  if (response.status === 404) return false
  throw new Error(`GitHub answered ${response.status} for ${repo}. Try again, or set MESH_SOURCE.`)
}
