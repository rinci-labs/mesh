/**
 * Runs for the page itself only, to move plain HTTP to HTTPS: someone on the
 * network could otherwise change the commands the page tells people to run.
 * Everything else is served as a static file without running this.
 */
export default {
  fetch(request: Request, env: { ASSETS: { fetch(request: Request): Promise<Response> } }) {
    const url = new URL(request.url)
    if (url.protocol === "http:" && url.hostname === "mesh.rin.ci") {
      url.protocol = "https:"
      return Response.redirect(url.href, 301)
    }
    return env.ASSETS.fetch(request)
  },
}
