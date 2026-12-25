/**
 * Writes dist/_headers after a build. The policy allows this site's own files
 * and the exact inline scripts the build produced, by hash, and nothing else:
 * the page tells people what to run in a terminal, so a script that could
 * change those commands must not run.
 */
import { Glob } from "bun"

const hashes = new Set<string>()
for await (const file of new Glob("**/*.html").scan("dist")) {
  const html = await Bun.file(`dist/${file}`).text()
  for (const [, attributes = "", code = ""] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/\bsrc=/.test(attributes) || attributes.includes("application/ld+json")) continue
    hashes.add(`'sha256-${new Bun.CryptoHasher("sha256").update(code).digest("base64")}'`)
  }
}

const policy = [
  "default-src 'none'",
  `script-src 'self' ${[...hashes].sort().join(" ")}`.trim(),
  // The brand's logo component sets its size and mask in style attributes.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ")

await Bun.write("dist/_headers", `/*
  Content-Security-Policy: ${policy}
  X-Content-Type-Options: nosniff
  X-Frame-Options: DENY
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: camera=(), microphone=(), geolocation=(), interest-cohort=()
  Cross-Origin-Opener-Policy: same-origin
  Strict-Transport-Security: max-age=31536000

/*.md
  Content-Type: text/markdown; charset=utf-8

/install.sh
  Content-Type: text/plain; charset=utf-8
  Cache-Control: no-cache

/llms*.txt
  Content-Type: text/plain; charset=utf-8

/_astro/*
  Cache-Control: public, max-age=31536000, immutable
`)
console.log(`dist/_headers: ${hashes.size} inline script(s) allowed`)
