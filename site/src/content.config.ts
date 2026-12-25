import { defineCollection } from "astro:content"
import { glob } from "astro/loaders"
import { z } from "astro/zod"

/** The menu shows the groups in this order. */
export const groups = ["Start", "Use", "Reference"] as const

export const collections = {
  docs: defineCollection({
    loader: glob({ pattern: "*.md", base: "./src/content/docs" }),
    schema: z.object({
      title: z.string(),
      description: z.string(),
      group: z.enum(groups),
      order: z.number(),
    }),
  }),
}
