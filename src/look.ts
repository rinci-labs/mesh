/** How the user's panels show an agent: a name, an animal and a color. */
import { cleanText } from "./guard";

/** Drawn in plugin/animals.luau. */
export const ANIMALS = ["cat", "dog", "fox", "bunny", "bear", "panda", "frog", "penguin", "owl", "pig", "koala", "chick",
  "tiger", "lion", "monkey", "raccoon", "mouse", "cow", "wolf", "octopus"] as const;
/** An agent starts as one of the first ones: with more to choose from, those that are open would turn into others. */
const FIRST = 12;
/** Colored in plugin/panel.css. "" is none. */
export const COLORS = ["", "ocean", "forest", "sunset", "berry", "sand", "night"] as const;

export const SPEEDS = ["still", "slow", "normal", "fast"] as const;

export interface Look {
  /** "" until the user gives one. */
  name: string;
  animal: (typeof ANIMALS)[number];
  color: (typeof COLORS)[number];
  /** How the landscape of the color shows: percent, pixels, and how fast it moves. */
  opacity: number;
  blur: number;
  speed: (typeof SPEEDS)[number];
  /** How solid the box behind an answer is, in percent. 0 is no box. */
  box: number;
}

const NAME_MAX = 24;

/** The same animal every time for the same session. */
export function lookOf(seed: string): Look {
  let sum = 0;
  for (const letter of seed) sum = (sum * 31 + letter.codePointAt(0)!) >>> 0;
  return { name: "", animal: ANIMALS[sum % FIRST]!, color: "", opacity: 40, blur: 0, speed: "normal", box: 0 };
}

/** panel.css has a rule for each of these steps. */
const within = (value: unknown, min: number, max: number, step: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value / step) * step)) : undefined;

/** Null for what is no look. What it does not know, a newer version may have sent: that part stays as in `other`. */
export function cleanLook(value: unknown, other: Look): Look | null {
  if (typeof value !== "object" || value === null) return null;
  const { name, animal, color, opacity, blur, speed, box } = value as Record<string, unknown>;
  return {
    name: typeof name === "string" ? cleanText(name).replace(/\s+/g, " ").trim().slice(0, NAME_MAX).trim().toWellFormed() : other.name,
    animal: ANIMALS.find((known) => known === animal) ?? other.animal,
    color: COLORS.find((known) => known === color) ?? other.color,
    opacity: within(opacity, 10, 100, 10) ?? other.opacity,
    blur: within(blur, 0, 10, 2) ?? other.blur,
    speed: SPEEDS.find((known) => known === speed) ?? other.speed,
    box: within(box, 0, 100, 10) ?? other.box,
  };
}
