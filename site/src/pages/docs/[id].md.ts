import type { APIRoute, GetStaticPaths } from "astro"
import { asMarkdown, docs } from "../../lib/markdown"

export const getStaticPaths = (async () => (await docs()).map((page) => ({ params: { id: page.id }, props: { page } }))) satisfies GetStaticPaths

export const GET: APIRoute = ({ props }) => new Response(asMarkdown(props.page))
