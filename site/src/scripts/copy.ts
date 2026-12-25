/** Adds a working copy button to every block of commands. Without scripts there is none. */
for (const block of document.querySelectorAll<HTMLElement>("[data-command], .docs pre")) {
  const code = block.querySelector("code")?.textContent?.trim()
  if (!code || !navigator.clipboard) continue
  let frame = block
  if (block.tagName === "PRE") {
    // Around the block, not in it: there the button would scroll away with a long line.
    frame = document.createElement("div")
    frame.className = "copy-frame"
    block.replaceWith(frame)
    frame.append(block)
  }
  const button = document.createElement("button")
  button.type = "button"
  button.className = "copy-button"
  button.textContent = "Copy"
  button.setAttribute("aria-label", `Copy ${block.dataset.command || "this command"}`)
  frame.append(button)
  button.addEventListener("click", async () => {
    const copied = await navigator.clipboard.writeText(code).then(() => true, () => false)
    button.textContent = copied ? "Copied" : "Failed"
    setTimeout(() => (button.textContent = "Copy"), 1500)
  })
}
