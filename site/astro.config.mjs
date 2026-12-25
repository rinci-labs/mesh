// @ts-check
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "astro/config"

export default defineConfig({
  site: "https://mesh.rin.ci",
  // Commands are short; one colour reads better, and needs no styles in the page.
  markdown: { syntaxHighlight: false },
  vite: {
    plugins: [tailwindcss()],
    // Scripts stay files, so the content security policy can name 'self'.
    build: { assetsInlineLimit: 0 },
  },
})
