import type { APIRoute } from "astro"
import { asMarkdown, docs } from "../lib/markdown"

export const GET: APIRoute = async () => new Response((await docs()).map(asMarkdown).join("\n---\n\n"))
