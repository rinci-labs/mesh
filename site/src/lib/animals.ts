/** The faces of agents as the panel draws them, read from its own file so that there is one drawing of each. */
import source from "../../../plugin/animals.luau?raw"

const BLACK = "#1f2024"

/** An animal of 12 by 12 pixels with one pixel of space around. The eyes are a group on top, which can blink. */
export function face(name: string): string {
  const found = new RegExp(`\\t${name} = \\{ back = "(#\\w+)", colors = \\{([^}]*)\\}, rows = \\{([^}]*)\\}`).exec(source)
  if (!found) throw new Error(`plugin/animals.luau has no ${name}`)
  const [, back, palette = "", drawing = ""] = found
  const colors: Record<string, string> = { k: BLACK, w: "#ffffff" }
  for (const [, letter = "", color = ""] of palette.matchAll(/(\w) = "(#\w+)"/g)) colors[letter] = color
  const rows = [...drawing.matchAll(/"([^"]+)"/g)].map(([, half = ""]) => half)
  const draw = (half: string, y: number, use: Record<string, string>) =>
    [...(half + [...half].reverse().join("")).matchAll(/(.)\1*/g)]
      .map(({ 0: run, 1: letter = "", index }) => (use[letter] ? `<path fill="${use[letter]}" d="M${index + 1} ${y + 1}h${run.length}v1h-${run.length}z"/>` : ""))
      .join("")
  const skin = rows.map((half, y) => draw(half.replace(/([a-z])([eg]+)/g, (_, left: string, eye: string) => left.repeat(1 + eye.length)), y, colors)).join("")
  const eyes = rows.map((half, y) => draw(half, y, { e: BLACK, g: "#ffffff" })).join("")
  return `<path fill="${back}" d="M0 0h14v14H0z"/>${skin}<g class="eyes">${eyes}</g>`
}
