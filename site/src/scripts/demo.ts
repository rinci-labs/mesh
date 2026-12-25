/**
 * Runs the simulation on the home page. It plays each task once while it is in view,
 * then waits. Whoever touches it takes over: what goes on then ends at once.
 */
import { cast, tasks, type Act, type Task, type Who } from "../content/demo"

const EMPTY = "Write to this agent"

const root = document.querySelector<HTMLElement>("[data-demo]")
if (root) start(root)

function start(root: HTMLElement) {
  const find = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector)!
  const stage = find(".stage")
  const draft = find("[data-draft]")
  const asks = find("[data-asks]")
  /** Above the app. In it, each agent has a card, too. */
  const agent = (who: Who) => find<HTMLButtonElement>(`.stage [data-agent="${who}"]`)
  const both = (who: Who) => root.querySelectorAll<HTMLButtonElement>(`[data-agent="${who}"]`)
  const log = (who: Who) => find(`[data-log="${who}"]`)
  const everyone = Object.keys(cast) as Who[]
  const still = matchMedia("(prefers-reduced-motion: reduce)")

  let open: Who = "fox"
  let visible = false
  let taken = false
  /** What goes on now ends without waiting. */
  let hurry = false
  let wake = () => {}
  let running: Promise<void> = Promise.resolve()

  /** Time stands still while nobody can see it. */
  async function pause(ms: number) {
    for (let left = ms; left > 0 && !hurry && !still.matches; left -= 50) {
      await new Promise<void>((done) => {
        wake = done
        setTimeout(done, 50)
      })
      while (!visible && !hurry) await new Promise<void>((done) => (wake = done))
    }
  }

  function show(who: Who) {
    open = who
    for (const each of everyone) {
      for (const button of both(each)) button.setAttribute("aria-pressed", String(each === who))
      log(each).hidden = each !== who
      find(`[data-scene="${each}"]`).toggleAttribute("data-on", each === who)
    }
    for (const button of both(who)) button.classList.remove("news")
    find("[data-face]").replaceChildren(face(who))
    find("[data-name]").textContent = cast[who].name
    find("[data-context]").textContent = String(cast[who].context)
    about()
    log(who).scrollTop = log(who).scrollHeight
    draft.textContent = EMPTY
    asks.replaceChildren(...tasks.filter((task) => task.who === who).map((task) => {
      const button = document.createElement("button")
      button.type = "button"
      button.textContent = task.ask
      button.addEventListener("click", () => {
        takeOver()
        log(who).ariaLive = "polite"
        log(who).focus({ preventScroll: true })
        play(task)
      })
      return button
    }))
  }

  function takeOver() {
    taken = hurry = true
    wake()
  }

  function state(who: Who, text = "") {
    for (const button of both(who)) {
      button.classList.toggle("busy", text !== "")
      button.querySelector("[data-state]")!.textContent = text || "Ready"
    }
    if (who === open) about()
  }

  function about() {
    const { program, device, repo } = cast[open]
    find("[data-about]").textContent = `${agent(open).classList.contains("busy") ? "Working" : "Ready"} · ${program} on ${device} in ${repo}`
  }

  const face = (who: Who) => agent(who).querySelector("svg")!.cloneNode(true)

  /** Puts something at the end of a chat, and follows it unless the visitor reads further up. */
  function change(who: Who, act: (into: HTMLElement) => void) {
    const into = log(who)
    const follow = into.scrollHeight - into.scrollTop - into.clientHeight < 60
    act(into)
    if (follow) into.scrollTop = into.scrollHeight
    if (who !== open) for (const button of both(who)) button.classList.add("news")
  }

  function add(chat: Who, kind: string, by?: string, speaker?: Who): HTMLElement {
    const said = document.createElement("div")
    said.className = `said ${kind}`
    if (by && speaker) {
      const head = document.createElement("div")
      head.className = "by"
      head.append(face(speaker), by)
      said.append(head)
    }
    const text = document.createElement("div")
    text.className = "text"
    said.append(text)
    change(chat, (into) => {
      into.querySelector(".none")?.remove()
      into.append(said)
      while (into.children.length > 40) into.firstElementChild!.remove()
    })
    return text
  }

  /** As an answer comes in: a few letters at a time. */
  async function write(chat: Who, into: HTMLElement, text: string) {
    for (let at = 3; at < text.length && !hurry && !still.matches; at += 3) {
      change(chat, () => (into.textContent = text.slice(0, at)))
      await pause(50)
    }
    change(chat, () => (into.textContent = text))
  }

  async function fly(from: Who, to: Who) {
    if (hurry || still.matches || !visible) return
    const center = (who: Who) => agent(who).offsetLeft + agent(who).offsetWidth / 2
    const packet = document.createElement("i")
    packet.className = "packet"
    stage.prepend(packet)
    packet.animate([{ left: `${center(from)}px` }, { left: `${center(to)}px` }], { duration: 750, easing: "ease-in-out", fill: "both" })
    await pause(750)
    packet.remove()
  }

  async function perform(act: Act) {
    const { who } = act
    const { name } = cast[who]
    if ("does" in act) {
      state(who, act.does)
      add(who, "did").textContent = act.does
      await pause(1300)
    } else if ("says" in act) {
      state(who, "Writing…")
      await write(who, add(who, "", name, who), act.says)
      state(who)
      await pause(500)
    } else {
      const other = cast[act.to].name
      state(who, `Writing to ${other}`)
      await write(who, add(who, "to", `${name} → ${other}`, who), act.text)
      await fly(who, act.to)
      add(act.to, "to", name, who).textContent = act.text
      state(act.to, "Reading…")
      state(who, act.then === "wait" ? `Waiting for ${other}` : act.then === "done" ? "" : "Working…")
      await pause(900)
    }
  }

  async function run({ who, ask, acts }: Task) {
    hurry = false
    for (let at = 1; at <= ask.length && !still.matches && !hurry; at += 2) {
      // The field is that of the agent the visitor looks at.
      if (open === who) {
        draft.classList.add("typing")
        draft.textContent = ask.slice(0, at)
      }
      await pause(50)
    }
    await pause(250)
    draft.classList.remove("typing")
    draft.textContent = EMPTY
    add(who, "you").textContent = ask
    state(who, "Working…")
    await pause(900)
    for (const act of acts) await perform(act)
  }

  function play(task: Task) {
    running = running.then(() => run(task))
    return running
  }

  for (const who of everyone) {
    for (const button of both(who)) {
      button.addEventListener("click", () => {
        // Looking at another side does not end what goes on.
        taken = true
        draft.classList.remove("typing")
        show(who)
      })
    }
  }
  show(open)

  new IntersectionObserver(([entry]) => {
    visible = entry!.isIntersecting
    if (visible) wake()
  }, { threshold: 0.35 }).observe(root)

  if (still.matches) return
  void (async () => {
    await pause(1200)
    for (const task of tasks) {
      if (taken) return
      show(task.who)
      await play(task)
      await pause(2500)
    }
  })()
}
