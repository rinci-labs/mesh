import type { APIRoute } from "astro"
import { overview } from "../lib/markdown"

export const GET: APIRoute = async () => new Response(await overview())
