--!strict
-- The agents panel: your agents on the left, the chat of one on the right, and
-- a field to write to it. `mesh watch` keeps the connection and sends what to
-- show; this draws it and passes on what the user does.
local animals = require("./animals")
local scenes = require("./scenes")
local ui = tern.ui

local BUN = { "bun", "--no-env-file", "--config=" .. tern.plugin.dir .. "/bunfig.toml", tern.plugin.dir .. "/mesh.js" }
local RETRY_MS = 5000
local SETTLE_S = 10
-- A chat comes within a second or two, or its program does not send it.
local CHAT_S = 6
-- So long a restart may take.
local REOPEN_S = 45
local STALE_S = 60

type Limit = { label: string, used: number, resetsAt: number? }
-- `accounts`: each of several accounts at the provider of `account`, with its own limits. `limits` are of the one with most room.
type Usage = {
	model: string, tokens: number?, window: number?, cost: number?, account: string?, limits: { Limit },
	accounts: { { name: string, plan: string, limits: { Limit }, using: boolean? } }?,
}
-- `name` is "" until the user gives one. Animals and colors: src/look.ts.
type Look = { name: string, animal: string, color: string, opacity: number?, blur: number?, speed: string?, box: number? }
type Spawn = { id: string, name: string, task: string, folder: string, program: string, profile: string, model: string }
-- An agent that omp started for a part of the work. Times are milliseconds since the epoch.
-- `key`: its full id, unique where its name is so only within its parent.
type Sub = {
	id: string, key: string?, agent: string, task: string, status: string, depth: number, tool: { name: string, intent: string }?,
	model: string?, tools: number, context: number?, cost: number?, started: number, ended: number?,
}
-- What an agent waits for the user to answer: a tool call to allow, or a question in its own tab.
-- `answers`: what this panel may answer, only for an agent on this device. `text` is "" when its chats are not shown here.
-- `options`: of a question, what it offers to pick from.
type Wait = { id: string, kind: string, text: string, answers: { string }?, options: { string }? }
type Agent = {
	-- Not `dressable`: it runs a version of the mesh that cannot change its look.
	look: Look?, dressable: boolean?,
	-- One more agent it asks for.
	spawn: Spawn?,
	-- `pane`: the Tern tab it runs in, when that is on this device.
	waits: { Wait }?, pane: string?,
	id: string, approved: boolean, name: string?, kind: string?, folder: string?,
	device: string, fingerprint: string, state: string?, task: string?, since: number?, usage: Usage?, doing: string?,
	progress: { done: number, total: number }?, repo: string?, branch: string?,
	subagents: { Sub }?,
}
type Session = { id: string, at: number, title: string, program: string, folder: string, turns: number, device: string }
-- An agent on another device wants to read a session that is saved here.
type Ask = { id: string, who: string, device: string, title: string, folder: string, kept: boolean }
type Mesh = {
	asks: { Ask }?,
	-- The approved ones, by the user's name for them.
	devices: { string },
	chats: boolean, user: string,
	room: string, status: string, reason: string, fingerprint: string,
	agents: { Agent }, keepers: { Agent }, sessions: { Session },
}
type Task = { text: string, status: string }
type Detail = {
	id: string, session: string, tasks: { { title: string, items: { Task } } }, models: { { id: string, name: string } },
	model: string?, efforts: { string }, effort: string?, sharedWith: { string }?,
	outdated: boolean?,
	-- Text stands in its own field.
	typed: boolean?,
}
-- `device` is where a message came from: "this device", the user's name for it, or its fingerprint.
type Turn = { role: string, text: string, from: string?, user: string?, to: string?, failed: boolean?, peer: string?, device: string?, actions: { string }?, live: boolean? }
type Chat = { id: string, turns: { Turn }, private: boolean?, earlier: number?, at: number? }
-- `adds`: it asks an agent to join in on the open chat, from the page for sharing.
type Sent = { to: string, n: number, text: string, status: string?, before: number, at: number, queued: boolean, adds: boolean? }
-- An image or a file in a message being written. The text names it by its place in the list, as in "[Image #1]" or "[File #2]".
type Shot = { name: string, width: number?, height: number?, size: number? }
-- `images` has all that were added; those the text still names go with the message. `cursor` counts bytes before the caret; `typing` joins letters into one step to undo.
type Draft = { text: string, cursor: number, past: { { text: string, cursor: number } }, typing: boolean, images: { Shot }? }
type Topic = { id: string, title: string, text: string, acts: { string } }
type Places = {
	device: string, there: boolean, allowed: boolean, programs: { { id: string, label: string, detail: string } },
	folders: { { folder: string, repo: string, branch: string } }, git: string, github: { string },
}
type Program = { label: string, detail: string, command: { string }, program: string, args: { string } }
-- The folders in one folder of a device, to pick one from. `roots`: its home folder, then its drives or "/".
type Browsed = { device: string, path: string, parent: string, folders: { { name: string, git: boolean } }, more: number, roots: { string }, error: string }
-- Asks for a folder, in place of a chat: to start an agent in it, or to keep it out.
-- `session`: the new agent goes on with this shared one.
-- With `look` it asks for the look of an agent, and `path` is its name.
type Page = {
	act: string, folders: { string }, path: Draft, programs: { Program }?, session: Session?,
	-- The device to name or to start on, for the pages that do it.
	device: string?,
	-- What is on that device, once it said so, and what of it the agent gets: folders, and repositories to clone.
	places: Places?, picked: { { text: string, clone: boolean } }?, busy: boolean?,
	-- The folder the user looks through, once the device said what is in it, and whether it is asked for one.
	-- `ask_n`: which ask it waits for, so that the time of an earlier one does not run out on a later one.
	browse: Browsed?, browsing: boolean?, asked: string?, ask_n: number?,
	-- Groups of repositories the user opened or folded, by key.
	folds: { [string]: boolean }?,
	-- It will ask that device again, until agents can start there.
	checking: boolean?,
	-- What the page does with a command of the mesh, and what that said.
	task: string?, said: { string }?, failed: boolean?,
	look: { to: string, animal: string, color: string, opacity: number, blur: number, speed: string, box: number }?,
}
type Typing = { turn: number, shown: number, rate: number, ticking: boolean }
type State = {
	-- The last question of an agent that a toast told about.
	asked: string?,
	-- What agents wait for that a toast told about, by id.
	told: { [string]: boolean },
	-- No room on this machine yet.
	setup: boolean,
	-- A newer mesh on npm, to offer.
	newer: string?,
	-- The guide shows in place of a chat, once it is read.
	guide: boolean, topics: { Topic }?,
	page: Page?,
	-- Says what sharing the open chat means, in its place.
	share: boolean?,
	-- How the list is grouped, and the groups that are folded. Kept with the pane.
	by: string, folded: { [string]: boolean },
	-- The list shows only the faces.
	slim: boolean,
	mesh: Mesh?, problem: string?, child: Child?,
	-- The chosen row: an agent or a shared session.
	-- `gone`: turns that fell out at the top, so that the others keep their keys.
	-- `typing`: the turn whose text still comes in, how many bytes of it show, and how many more each second.
	gone: number, typing: Typing?,
	open: string?, chat: Chat?, detail: Detail?, away: boolean,
	-- When it was opened, and how to draw again once its chat should be there.
	asked: number, redraw: () -> (), add: () -> (), start: (id: string) -> (), launch: (command: { string }, folder: string) -> (),
	-- The user chose it, not the panel.
	chosen: boolean,
	-- The open agent as last seen: it stays open when it goes offline.
	last: Agent?,
	opened: number,
	-- Messages on their way to a chat, which does not show them yet.
	sent: { Sent }, count: number,
	-- The picture of an image by its name, once it is on this device.
	picture: (name: string) -> any,
	-- Whom the open chat is shared for: agents to ask, or "new", once its copy is there.
	adding: { [string]: boolean },
	-- The user allowed it here. It starts once its agent agrees, which only one panel hears.
	starting: Spawn?,
	-- An agent that restarts, which gives it a new id: those that were there before.
	reopening: { id: string, device: string, kind: string, known: { [string]: boolean } }?,
	drafts: { [string]: Draft }, note: { ok: boolean, text: string }?,
}

-- Whether two paths name one folder: the answer to a question can come after the user asked the next.
local function same_folder(a: string, b: string): boolean
	local function plain(path: string): string
		local slashed = string.gsub(path, "\\", "/")
		local trimmed = string.gsub(slashed, "(.)/+$", "%1")
		return string.lower(trimmed)
	end
	return plain(a) == plain(b)
end

-- A list without the empty places among these: Tern shows nothing of what follows one.
local function given(...: any): { any }
	local list = {}
	for i = 1, select("#", ...) do
		local value = select(i, ...)
		if value ~= nil then
			table.insert(list, value)
		end
	end
	return list
end

local function span(text: string, style: string?): any
	return ui.span(text, style)
end

local function running(pane: number): boolean
	for _, p in tern.pane.list() do
		if p.pane == pane then
			return true
		end
	end
	return false
end

local function ago(ms: number?): string
	return if ms and ms > 0 then tern.i18n.ago(ms // 1000, { now = os.time() }) else ""
end

local function tell(state: State, command: { [string]: any })
	local child = state.child
	if child then
		pcall(function()
			child:write(tern.json.encode(command) .. "\n")
		end)
	end
end

local function agent_of(state: State): Agent?
	for _, agent in if state.mesh then state.mesh.agents else {} do
		if agent.id == state.open and agent.approved then
			return agent
		end
	end
	return nil
end

local function session_of(state: State): Session?
	for _, session in if state.mesh then state.mesh.sessions else {} do
		if session.id == state.open then
			return session
		end
	end
	return nil
end

-- What it waits for the user to answer first.
local function need(agent: Agent): Wait?
	return if agent.approved and agent.waits then agent.waits[1] else nil
end

-- What the card and the title say of it.
local function need_text(wait: Wait): string
	if wait.kind == "approval" then
		return if wait.text ~= "" then "Wants to run " .. wait.text else "Waits for you to allow a tool call"
	end
	return if wait.text ~= "" then "Asks: " .. wait.text else "Asks you something"
end

-- What the user writes in the panel answers its question: omp on this device closes its form for it.
local function answers_here(agent: Agent): boolean
	local wait = need(agent)
	return wait ~= nil and wait.kind == "ask" and agent.device == "this device" and agent.kind == "omp"
end

-- The dot on its face.
local function dot(agent: Agent): string
	return if need(agent) then "warning" elseif agent.state == "working" then "pending" elseif agent.state == "idle" then "success" else "muted"
end

local function at_work(mesh: Mesh): number
	local count = 0
	for _, agent in mesh.agents do
		count += if agent.approved and agent.state == "working" then 1 else 0
	end
	return count
end

-- Its subagents that still work.
local function subs_at_work(agent: Agent): number
	local count = 0
	for _, sub in agent.subagents or {} do
		count += if sub.status == "running" then 1 else 0
	end
	return count
end

-- `device`: the group is that device, where a new agent can start.
-- `needs`: of its agents, those that wait for the user.
type Group = { key: string, title: string, icon: string?, agents: { Agent }, working: number, needs: number, device: string? }

-- Keys of nodes may hold letters, digits and a few signs; a folder has any name.
local function group_key(title: string): string
	return "g-" .. string.gsub(title, "[^%w]", function(sign)
		return string.format("_%x", string.byte(sign))
	end)
end

-- The agents by repository, folder, device or state. What is at work comes first; otherwise the
-- order stays, so cards do not jump about.
local function groups(state: State, mesh: Mesh): { Group }
	local found: { Group }, by_title = {}, {} :: { [string]: Group }
	local function device_group(device: string): Group
		local title = if device == "this device" then "This device" else device
		return { key = group_key(title), title = title, agents = {}, working = 0, needs = 0, icon = "monitor", device = device }
	end
	if state.by == "device" then
		-- Also those without an agent: one can start there.
		local names = { "this device" }
		for _, keeper in mesh.keepers do
			table.insert(names, keeper.device)
		end
		for _, name in names do
			local group = device_group(name)
			if not by_title[group.title] and (name == "this device" or table.find(mesh.devices, name)) then
				by_title[group.title] = group
				table.insert(found, group)
			end
		end
	end
	for _, agent in mesh.agents do
		if not agent.approved then
			continue
		end
		local working = agent.state == "working"
		local title = if state.by == "device" then (if agent.device == "this device" then "This device" else agent.device)
			elseif state.by == "state" then (if working then "Working" else "Ready")
			elseif state.by == "repo" and (agent.repo or "") ~= "" then agent.repo :: string
			else agent.folder or "No folder"
		local group = by_title[title]
		if not group then
			group = if state.by == "device" then device_group(agent.device) else {
				key = group_key(title), title = title, agents = {}, working = 0, needs = 0,
				icon = if state.by == "state" then nil
					elseif title == agent.repo then "git-branch" else "folder",
			}
			by_title[title] = group
			table.insert(found, group)
		end
		table.insert(group.agents, agent)
		group.working += if working then 1 else 0
		group.needs += if need(agent) then 1 else 0
	end
	for _, group in found do
		-- What waits for the user first, then what is at work.
		table.sort(group.agents, function(a, b)
			local asks, other = need(a) ~= nil, need(b) ~= nil
			if asks ~= other then
				return asks
			end
			local first, second = a.state == "working", b.state == "working"
			if first ~= second then
				return first
			end
			return (a.name or a.id) < (b.name or b.id)
		end)
	end
	table.sort(found, function(a, b)
		if (a.needs > 0) ~= (b.needs > 0) then
			return a.needs > 0
		end
		if (a.working > 0) ~= (b.working > 0) then
			return a.working > 0
		end
		return string.lower(a.title) < string.lower(b.title)
	end)
	return found
end

-- The rows as they show, without those in a folded group.
local function row_ids(state: State, mesh: Mesh, all: boolean?): { string }
	local ids = {}
	for _, group in groups(state, mesh) do
		if all or not state.folded[group.key] then
			for _, agent in group.agents do
				table.insert(ids, agent.id)
			end
		end
	end
	if all or not state.folded.shared then
		for _, session in mesh.sessions do
			table.insert(ids, session.id)
		end
	end
	return ids
end

local function choose(state: State, id: string?)
	if id == state.open and state.chat then
		return
	end
	state.open, state.chat, state.detail, state.note, state.last, state.share = id, nil, nil, nil, nil, nil
	state.adding, state.gone, state.typing = {}, 0, nil
	state.asked = os.time()
	tern.timer((CHAT_S + 1) * 1000, state.redraw)
	state.last = agent_of(state)
	local agent = agent_of(state)
	tell(state, { chat = if agent then agent.id else tern.json.null })
	if session_of(state) then
		tell(state, { read = id })
	end
end

-- Shows the agent that was opened again in place of the one that closed.
local function follow_reopened(state: State)
	local wanted = state.reopening
	if not wanted or not state.mesh then
		return
	end
	for _, agent in state.mesh.agents do
		if agent.approved and not wanted.known[agent.id] and agent.device == wanted.device and agent.kind == wanted.kind then
			state.reopening = nil
			if state.open == wanted.id then
				choose(state, agent.id)
			end
			return
		end
	end
end

local function step(state: State, by: number)
	local mesh = state.mesh
	if not mesh then
		return
	end
	local ids = row_ids(state, mesh)
	local at = table.find(ids, state.open or "")
	state.chosen = true
	choose(state, ids[math.clamp(if at then at + by else 1, 1, math.max(1, #ids))])
end

local function update(state: State, mesh: Mesh)
	state.mesh, state.problem = mesh, nil
	local session, chat = session_of(state), state.chat
	state.last = agent_of(state) or state.last
	-- While the agents still come in, one at work is more worth to see.
	-- One from before an update tells nothing about itself, so it comes last.
	local ids = row_ids(state, mesh, true)
	local silent = {}
	for _, agent in mesh.agents do
		silent[agent.id] = agent.state == "unknown"
	end
	local first = ids[1]
	for _, id in ids do
		if not silent[id] then
			first = id
			break
		end
	end
	local better = os.time() - state.opened < SETTLE_S and first ~= state.open and (at_work(mesh) > 0 or silent[state.open or ""] == true)
	if state.chosen and not agent_of(state) and not session and not (state.last and state.last.id == state.open) then
		state.chosen = false -- A shared session that is no longer there.
	end
	if not state.chosen and (better or not agent_of(state)) then
		-- Agents come first, also those that connect a moment later. What the user
		-- chose stays open: another agent must not get what is being typed.
		choose(state, first)
	elseif session and chat and chat.at ~= session.at then
		tell(state, { read = session.id }) -- It went on.
	end
end

local function is_panel(turn: Turn): boolean
	return turn.role == "other" and string.find(turn.from or "", "^panel%-") ~= nil
end

-- Written by the user in a panel. Any device can call an agent "panel", so only
-- one on this device counts.
local function is_own(turn: Turn): boolean
	return is_panel(turn) and turn.device == "this device"
end

-- How often a chat holds this text from a panel. An answer to a question of omp arrives as if
-- typed in its tab: a turn of the user, which counts too.
local function times_said(chat: Chat?, text: string): number
	local function plain(value: string): string
		return (string.gsub(value, "%s+", ""))
	end
	local wanted, count = plain(text), 0
	for _, turn in if chat then chat.turns else {} do
		if (is_own(turn) or turn.role == "user") and plain(turn.text) == wanted then
			count += 1
		end
	end
	return count
end

local tell_waits: (state: State, cx: any) -> ()
local browse_to: (state: State, page: Page, path: string) -> ()

-- Drops what the chat shows by now, and what it never will.
local has_chat: (string?) -> boolean
local function settle(state: State)
	local agent = agent_of(state)
	local kind = if agent then agent.kind else nil
	-- Only a chat that is there can show a message in its place.
	local seen = state.chat ~= nil and not state.chat.private and has_chat(kind)
	local left = {}
	for _, message in state.sent do
		local shown = message.to == state.open and times_said(state.chat, message.text) > message.before
		if not shown and not (message.status and os.time() - message.at > (if seen then STALE_S else 3600)) then
			table.insert(left, message)
		end
	end
	state.sent = left
end

-- A line under the field, for a moment: the model and effort come back in its place.
local function notify(state: State, cx: any, note: { ok: boolean, text: string })
	state.note = note
	tern.timer(4000, function()
		if state.note == note and running(cx.pane) then
			state.note = nil
			cx:render()
		end
	end)
end

-- ------------------------------------------------------------------ the draft

local function draft_of(state: State, id: string): Draft
	local draft = state.drafts[id]
	if not draft then
		draft = { text = "", cursor = 0, past = {}, typing = false }
		state.drafts[id] = draft
	end
	return draft
end

-- Tern counts UTF-16 units, Luau bytes.
local function units(text: string): number
	local count = 0
	for _, code in utf8.codes(text) do
		count += if code > 0xFFFF then 2 else 1
	end
	return count
end

local function bytes(text: string, wanted: number): number
	local count = 0
	for at, code in utf8.codes(text) do
		if count >= wanted then
			return at - 1
		end
		count += if code > 0xFFFF then 2 else 1
	end
	return #text
end

local function replace(draft: Draft, from: number, to: number, text: string, typing: boolean?)
	if from ~= to or text ~= "" then
		if not (typing and draft.typing) then
			table.insert(draft.past, { text = draft.text, cursor = draft.cursor })
			if #draft.past > 100 then
				table.remove(draft.past, 1)
			end
		end
		draft.text = string.sub(draft.text, 1, from) .. text .. string.sub(draft.text, to + 1)
	end
	draft.cursor = from + #text
	draft.typing = typing == true and text ~= " "
end

local function undo(draft: Draft)
	local before = table.remove(draft.past)
	if before then
		draft.text, draft.cursor, draft.typing = before.text, before.cursor, false
	end
end

-- One letter to a side, from the caret.
local function beside(draft: Draft, by: number): number
	if by < 0 then
		local at = if draft.cursor > 0 then utf8.offset(draft.text, -1, draft.cursor + 1) else nil
		return if at then at - 1 else 0
	end
	local at = if draft.cursor < #draft.text then utf8.offset(draft.text, 2, draft.cursor + 1) else nil
	return if at then at - 1 else #draft.text
end

-- What a key does to the draft; false when nothing.
local function edit(draft: Draft, key: any): boolean
	local at = draft.cursor
	if key.name == "backspace" then
		-- An image goes as a whole.
		local whole = string.find(string.sub(draft.text, 1, at), "%[Image #%d+%] ?$") or string.find(string.sub(draft.text, 1, at), "%[File #%d+%] ?$")
		replace(draft, if whole then whole - 1 else beside(draft, -1), at, "")
	elseif key.name == "delete" then
		local to = beside(draft, 1)
		replace(draft, at, to, "")
	elseif key.name == "left" or key.name == "right" then
		draft.cursor, draft.typing = beside(draft, if key.name == "left" then -1 else 1), false
	elseif key.name == "home" then
		local before = string.sub(draft.text, 1, at)
		draft.cursor, draft.typing = #(string.match(before, "^(.*\n)") or ""), false
	elseif key.name == "end" then
		draft.cursor, draft.typing = (string.find(draft.text, "\n", at + 1, true) or #draft.text + 1) - 1, false
	elseif key.name == "enter" then
		replace(draft, at, at, "\n")
	elseif key.text and (key.name == "paste" or not (key.ctrl or key.meta)) then
		replace(draft, at, at, (string.gsub(key.text, "\r\n?", "\n")), key.name ~= "paste")
	else
		return false
	end
	return true
end

-- A chat opens at its newest message. Only once it is drawn: until then there is
-- nothing to scroll.
local CLIPBOARD = if tern.getenv("USERPROFILE")
	then { "powershell.exe", "-NoProfile", "-NonInteractive", "-Command", "[Console]::OutputEncoding = [Text.UTF8Encoding]::new(); $text = Get-Clipboard -Raw; if ($text) { $text } else { [string][char]1; (Get-Clipboard -Format FileDropList).FullName }" }
	elseif tern.getenv("WAYLAND_DISPLAY") then { "wl-paste", "--no-newline" }
	else { "xclip", "-selection", "clipboard", "-o" }

local IMAGES_MAX = 4
-- As src/images.ts names an image or a file in a message.
local MARK = "%[(%l+):([^%[%]\n]+)%]"
local REFERENCE = "%[(%a+) #(%d+)%]"

local function is_file(name: string): boolean
	return string.find(name, "/", 1, true) ~= nil
end

local function is_mark(kind: string, name: string): boolean
	return (kind == "image" and string.find(name, "^%x+%.webp$") ~= nil) or (kind == "file" and string.find(name, "^%x+/[^/\\]+$") ~= nil)
end

local function label_of(name: string, n: number): string
	return "[" .. (if is_file(name) then "File" else "Image") .. " #" .. n .. "]"
end

local function images_in(text: string): { string }
	local names = {}
	for kind, name in string.gmatch(text, MARK) do
		if is_mark(kind, name) and not table.find(names, name) and #names < IMAGES_MAX then
			table.insert(names, name)
		end
	end
	return names
end

-- The text of a message as people read it, and whether it says more than what goes with it.
local function spoken(text: string): (string, boolean)
	local names = images_in(text)
	local bare = string.gsub(text, MARK, function(kind, name)
		return if is_mark(kind, name) then "" else nil
	end)
	return (string.gsub(text, MARK, function(kind, name)
		return if is_mark(kind, name) then label_of(name, table.find(names, name) or 0) else nil
	end)), string.find(bare, "%S") ~= nil
end

-- The images the text of a draft still names, with their numbers.
local function shots_of(draft: Draft): { { n: number, shot: Shot, from: number, to: number } }
	local found, seen, at = {}, {}, 1
	while true do
		local from, to, _, digits = string.find(draft.text, REFERENCE, at)
		if not from or not to then
			return found
		end
		local n = tonumber(digits) or 0
		local shot = if draft.images then draft.images[n] else nil
		if shot and not seen[n] then
			seen[n] = true
			table.insert(found, { n = n, shot = shot, from = from - 1, to = to })
		end
		at = to + 1
	end
end

-- Adds an image where the caret is. False when the message is full.
local function attach(draft: Draft, shot: Shot): boolean
	local present = shots_of(draft)
	for _, one in present do
		if one.shot.name == shot.name then
			return true
		end
	end
	if #present >= IMAGES_MAX then
		return false
	end
	local images = if #present == 0 then {} else draft.images or {}
	table.insert(images, shot)
	draft.images = images
	local before = string.sub(draft.text, 1, draft.cursor)
	replace(draft, draft.cursor, draft.cursor, (if before == "" or string.find(before, "%s$") then "" else " ") .. label_of(shot.name, #images) .. " ")
	return true
end

-- What is sent: each image by its name.
local function message_of(draft: Draft): string
	return (string.gsub(string.gsub(draft.text, REFERENCE, function(_, digits)
		local shot = if draft.images then draft.images[tonumber(digits) or 0] else nil
		return if shot then "[" .. (if is_file(shot.name) then "file:" else "image:") .. shot.name .. "]" else nil
	end), "%s+$", ""))
end

-- A message that was not sent goes back into the field, with its images.
local function put_back(draft: Draft, text: string)
	replace(draft, #draft.text, #draft.text, if draft.text ~= "" then "\n" else "")
	local images = if #shots_of(draft) == 0 then {} else draft.images or {}
	draft.images = images
	replace(draft, #draft.text, #draft.text, (string.gsub(text, MARK, function(kind, name)
		if not is_mark(kind, name) then
			return nil
		end
		table.insert(images, { name = name })
		return label_of(name, #images)
	end)))
end

-- The files a pasted or dropped text names, when all of them are images. A path of
-- another file stays text, unless files were copied: then CLIPBOARD says so first.
local function image_files(text: string): { string }?
	local files, copied = {}, string.sub(text, 1, 1) == "\1"
	for line in string.gmatch(string.gsub(text, "\1", ""), "[^\r\n]+") do
		local path = string.match(line, "^%s*[\"']?(.-)[\"']?%s*$") or ""
		local kind = string.lower(string.match(path, "%.(%a+)$") or "")
		if not (copied or table.find({ "png", "jpg", "jpeg", "webp", "gif", "bmp" }, kind)) or not (string.find(path, "^%a:[/\\]") or string.find(path, "^[/\\]")) then
			return nil
		end
		table.insert(files, path)
	end
	return if #files > 0 then files else nil
end

-- On a PC, Tern pastes with Ctrl+Shift+V and passes Ctrl+V on, which people expect to paste too.
-- Text goes first: a copied table is on the clipboard as a picture, too.
local function paste(draft: Draft, cx: any, no_text: (files: { string }?) -> ())
	pcall(tern.process.run, CLIPBOARD, { timeout_ms = 5000 }, function(result)
		local text = string.gsub(string.gsub(result.stdout, "\r\n?", "\n"), "\n$", "")
		local files = if result.status == 0 then image_files(text) else nil
		if files or result.status ~= 0 or text == "" then
			no_text(files)
		else
			replace(draft, draft.cursor, draft.cursor, text)
			cx:render()
		end
	end)
end

local function to_end(state: State, cx: any)
	local id = state.open
	tern.timer(100, function()
		if id and id == state.open and running(cx.pane) then
			cx:frame({ { "scroll", "main.split.chat.log-" .. string.gsub(id, "%.", "~"), "end" } })
		end
	end)
end

-- Runs `mesh watch` for as long as the pane is there.
local TYPE_MS = 100

-- Shows a few more words at each step, up to all there is.
local function type_on(state: State, typing: Typing)
	if typing.ticking then
		return
	end
	typing.ticking = true
	tern.timer(TYPE_MS, function()
		typing.ticking = false
		local turns = if state.chat then state.chat.turns else {}
		local turn = turns[#turns]
		if state.typing ~= typing or not turn then
			return
		end
		local at = math.floor(typing.shown + typing.rate * TYPE_MS / 1000)
		typing.shown = if at >= #turn.text then #turn.text else (string.find(turn.text, "%s", at) or #turn.text)
		if typing.shown < #turn.text then
			type_on(state, typing)
		elseif not turn.live then
			state.typing = nil
		end
		state.redraw()
	end)
end

-- Takes the new state of the open chat, so that only what is new in it moves.
local function flow(state: State, chat: Chat)
	local old, new, gone = if state.chat then state.chat.turns else {}, chat.turns, state.gone
	local function same(a: Turn?, b: Turn?): boolean
		return a ~= nil and b ~= nil and a.role == b.role and a.text == b.text
	end
	for shift = 1, #old - 1 do
		if #new > 1 and not same(old[1], new[1]) and same(old[shift + 1], new[1]) then
			state.gone += shift
			break
		end
	end
	state.chat = chat
	local last, was = new[#new], old[#old]
	-- A new session gets its file, and with it the turn before, only once the first answer is done.
	if was and was.live and last and last.role == "agent" and string.sub(last.text, 1, 40) == string.sub(was.text, 1, 40) then
		state.gone = gone + #old - #new
	end
	local number = state.gone + #new
	local before = old[number - gone]
	if #old == 0 or not last or last.role ~= "agent" then
		state.typing = nil
		return
	end
	local typing = state.typing
	if not typing or typing.turn ~= number then
		if same(before, last) then
			state.typing = nil
			return
		end
		typing = { turn = number, shown = if before and before.role == "agent" then #before.text else 0, rate = 0, ticking = false }
	end
	-- Another text, not more of it: nothing to type.
	if before and before.role == "agent" and string.sub(last.text, 1, typing.shown) ~= string.sub(before.text, 1, typing.shown) then
		typing.shown = #last.text
	end
	state.typing = typing
	-- It arrives once a second. Spread over a little more than that, it flows instead of jumping.
	typing.rate = math.max(40, (#last.text - typing.shown) / (if last.live then 1.2 else 0.8))
	type_on(state, typing)
end

local function can_start(places: Places?): boolean
	return places ~= nil and places.there and places.allowed and #places.programs > 0
end

-- The user has to do something on that device first. The page goes on by itself once it is done.
local function check_again(state: State, page: Page)
	if page.checking or can_start(page.places) then
		return
	end
	page.checking = true
	tern.timer(4000, function()
		page.checking = false
		if state.page == page and page.device and not can_start(page.places) then
			tell(state, { places = page.device })
			check_again(state, page)
		end
	end)
end

local function connect(state: State, cx: any)
	if not running(cx.pane) then
		return
	end
	local function again(problem: string)
		state.child, state.problem = nil, problem
		if running(cx.pane) then
			cx:render()
			tern.timer(RETRY_MS, function()
				connect(state, cx)
			end)
		end
	end
	local argv = table.clone(BUN)
	table.insert(argv, "watch")
	local ok, child = pcall(function()
		return tern.process.spawn(argv, {
			stdout = function(line)
				if not running(cx.pane) then
					if state.child then
						state.child:kill()
					end
					return
				end
				local good, data = pcall(tern.json.decode, line)
				if not good then
					return
				end
				if data.setup then
					state.setup, state.mesh = true, nil
				elseif data.update then
					state.newer = if type(data.update) == "string" then string.sub(data.update, 1, 20) else nil
				elseif data.agents then
					state.setup = false
					local ask = if data.asks then data.asks[#data.asks] else nil
					if ask and ask.id ~= state.asked then
						state.asked = ask.id
						cx:toast("info", ask.who .. " on " .. ask.device .. " asks to read a session", "Answer in the Agents panel")
					end
					update(state, data)
					tell_waits(state, cx)
					follow_reopened(state)
					state.add()
				elseif data.sent then
					for at, message in state.sent do
						if message.n ~= data.sent.n then
							continue
						end
						if data.sent.ok then
							message.status = data.sent.text
							-- A chat that stays on its device never shows it.
							if state.chat and state.chat.private and message.to == state.open then
								table.remove(state.sent, at)
								notify(state, cx, data.sent)
							end
						else
							table.remove(state.sent, at)
							-- Not lost: back into the field, after what the user wrote since.
							if not message.adds then
								put_back(draft_of(state, message.to), message.text)
							end
							if message.to == state.open or message.adds then
								state.note = data.sent
							end
						end
						break
					end
				elseif data.chat and data.chat.id == state.open then
					if not state.chat then
						to_end(state, cx)
					end
					flow(state, data.chat)
					settle(state)
				elseif data.detail and data.detail.id == state.open then
					state.detail = data.detail
					state.add()
				elseif data.places and state.page and state.page.device == data.places.device then
					local page = state.page
					page.places = data.places
					check_again(state, page)
					-- The first look said it may not, or that it was offline: now it may.
					if can_start(page.places) and not page.browsing and (not page.browse or page.browse.error ~= "") then
						browse_to(state, page, page.asked or "")
					end
				elseif data.browsed and state.page and state.page.act == "new" and state.page.device == data.browsed.device then
					local page = state.page
					if page.asked == "" or page.asked == nil or same_folder(page.asked, data.browsed.path) then
						page.browse, page.browsing = data.browsed, false
					end
				elseif data.pasted then
					if data.pasted.error then
						cx:toast("error", "Not added", data.pasted.error)
					elseif data.pasted.page then
						state.launch({ BUN[1], BUN[2], BUN[3], BUN[4], "attach", data.pasted.to }, "")
					elseif data.pasted.name ~= "" then
						if not attach(draft_of(state, data.pasted.to), { name = data.pasted.name, width = data.pasted.width, height = data.pasted.height, size = data.pasted.size }) then
							cx:toast("error", "Not added", "A message takes " .. IMAGES_MAX .. " images and files")
						end
						state.chosen = true
					end
				elseif data.begun then
					local page = state.page
					if not data.begun.ok then
						cx:toast("error", "Mesh", data.begun.text)
						if page then
							page.busy = false
						end
					else
						if data.begun.command then
							state.launch(data.begun.command, data.begun.folder)
						else
							cx:toast("success", if page and page.device then "Starting on " .. page.device else "Starting", "It shows in the list once it is ready")
						end
						if page and page.act == "new" then
							state.page, state.away = nil, true
						end
					end
				elseif data.reopened then
					if not data.reopened.ok then
						state.reopening = nil
						cx:toast("error", "Mesh", data.reopened.text)
					end
				elseif data.changed and data.changed.spawn and state.starting and state.starting.id == data.changed.spawn then
					if data.changed.ok then
						state.start(data.changed.spawn)
					end
					state.starting = nil
				elseif data.changed and data.changed.id == state.open then
					if not data.changed.ok then
						state.adding = {}
					end
					notify(state, cx, data.changed)
				elseif data.read and data.read.id == state.open then
					if not state.chat then
						to_end(state, cx)
					end
					state.chat = data.read
				end
				cx:render()
			end,
			exit = function(result)
				local why = string.gsub(result.stderr, "%s+$", "")
				state.chat = nil
				-- What had no answer yet goes back into its field.
				for _, message in state.sent do
					local draft = draft_of(state, message.to)
					if not message.status and not message.adds then
						put_back(draft, message.text)
					end
				end
				state.sent = {}
				again(if why ~= "" then why else "The connection to the mesh ended")
			end,
		})
	end)
	if ok then
		state.child = child
		-- A new process does not know which chat is open.
		if state.open then
			state.asked = os.time()
			tern.timer((CHAT_S + 1) * 1000, state.redraw)
			tell(state, if session_of(state) then { read = state.open } else { chat = state.open })
		end
	else
		again("Mesh needs Bun on the PATH: https://bun.sh")
	end
end

local function post(state: State, agent: Agent, text: string, adds: boolean?)
	state.count += 1
	table.insert(state.sent, {
		to = agent.id, n = state.count, text = text, at = os.time(), adds = adds,
		before = if agent.id == state.open then times_said(state.chat, text) else 0, queued = agent.state == "working",
	})
	tell(state, { send = { to = agent.id, text = text, n = state.count } })
end

local function send(state: State)
	local agent = agent_of(state)
	local text = if agent then message_of(draft_of(state, agent.id)) else ""
	-- Without a connection it stays in the field.
	if agent and state.child and string.find(text, "%S") then
		state.drafts[agent.id], state.note = nil, nil
		post(state, agent, text)
	end
end

-- ------------------------------------------------------------------ the list

-- Keys of nodes hold no dots, which part the levels of an id.
local function key_of(id: string): string
	return (string.gsub(id, "%.", "~"))
end

-- What a control under the chat is about.
local function control(detail: Detail): string
	return key_of(detail.id .. "~" .. detail.session)
end

local function id_of(node: string): string
	local key = string.match(node, "([^%.]+)$") or ""
	return (string.gsub(key, "~", "."))
end

local function group(state: State, key: string, title: string, icon: string?, working: number, items: { any }, device: string?, needs: number?): any
	local path = "main.split.side.list." .. key
	local head: { any } = {}
	if icon then
		table.insert(head, ui.node("icon", { name = icon, tone = "muted" }))
	end
	table.insert(head, ui.text(if #items > 0 then { span(title), span("  " .. #items, "dim") } else { span(title) }))
	if needs and needs > 0 then
		table.insert(head, ui.text({ span(needs .. (if needs == 1 then " needs you" else " need you"), "warning") }))
	end
	if working > 0 and state.by ~= "state" then
		table.insert(head, ui.text({ span(working .. " working", "accent") }))
	end
	if device then
		table.insert(head, ui.node("button", {
			key = "start-" .. key, icon = "plus", size = "sm", variant = "quiet", title = "New agent on " .. (if device == "this device" then device else title), actions = { click = "start-on" },
		}))
	end
	return ui.node("section", { key = key, head = path .. ".head", collapsible = true, collapsed = state.folded[key] == true }, {
		ui.node("row", { key = "head", align = "center", gap = "sm" }, head),
		ui.node("list", { key = "items", selected = if state.open then path .. ".items." .. key_of(state.open) else nil }, items),
	})
end

local WARN, BAD = 0.8, 0.95

local function thousands(tokens: number): string
	return if tokens >= 1e6 then string.format("%.1fM", tokens / 1e6) else math.floor(tokens / 1000 + 0.5) .. "K"
end

local function until_text(ms: number?): string
	local minutes = if ms then (ms / 1000 - os.time()) / 60 else 0
	if minutes <= 0 then
		return ""
	elseif minutes < 60 then
		return "resets in " .. math.ceil(minutes) .. " min"
	elseif minutes < 48 * 60 then
		return "resets in " .. math.floor(minutes / 60 + 0.5) .. " h"
	end
	return "resets in " .. math.floor(minutes / 1440 + 0.5) .. " days"
end

local function one_line(spans: { any }, grow: boolean?): any
	return ui.node("text", { spans = spans, wrap = "none", lines = 1, grow = if grow then 1 else 0, shrink = if grow then 1 else 0 })
end

-- Of several accounts at its provider, the one the agent's last request went through.
local function in_use(usage: Usage?): string?
	for _, one in if usage and usage.accounts then usage.accounts else {} do
		if one.using then
			return one.name
		end
	end
	return nil
end

-- The field, and in the same box what the next message runs on: the model, the
-- effort, how full the context is, the cost.
local function bytes_text(size: number): string
	return if size < 1024 then size .. " B" elseif size < 1024 * 1024 then math.ceil(size / 1024) .. " KB" else string.format("%.1f MB", size / 1024 / 1024)
end

-- An image of a message. Of one that is on another device only, it says so.
local function shot(state: State, name: string, height: string): any
	if is_file(name) then
		return ui.node("attachment", { key = "file-" .. string.sub(name, 1, 12), name = string.match(name, "/(.+)$"), mime = "application/octet-stream" })
	end
	local picture = state.picture(name)
	return if picture then ui.node("image", { key = "img-" .. string.sub(name, 1, 12), blob = picture, alt = "Image", max = { h = height } })
		else ui.node("row", { key = "img-" .. string.sub(name, 1, 12), gap = "xs", align = "center" }, { ui.node("icon", { name = "image", tone = "muted" }), ui.text({ span("Image", "muted") }) })
end

local function composer(state: State, agent: Agent, online: boolean): any
	local usage, detail = agent.usage, if online then state.detail else nil
	local draft = draft_of(state, agent.id)
	local account = in_use(usage)
	local left: { any } = {}
	if state.note then
		left = { one_line({ span(state.note.text, if state.note.ok then "muted" else "error") }, true) }
	elseif detail and #detail.models > 0 then
		local options = {}
		for _, model in detail.models do
			table.insert(options, { value = model.id, label = model.name, group = string.match(model.id, "^[^/]+") })
		end
		left = { ui.node("select", { key = "model-" .. control(detail), variant = "quiet", value = detail.model, options = options }) }
		if #detail.efforts > 0 then
			local efforts = {}
			for _, effort in detail.efforts do
				table.insert(efforts, { value = effort, label = effort })
			end
			table.insert(left, ui.node("select", { key = "effort-" .. control(detail), variant = "quiet", label = "Effort", value = detail.effort, options = efforts }))
		end
		if account then
			table.insert(left, ui.node("text", { key = "account", spans = { span(account, "muted") }, wrap = "none", lines = 1, title = "The account in use. omp moves on to the one with most room." }))
		end
	elseif usage then
		left = { ui.text({ span(usage.model .. (if account then " · " .. account else ""), "muted") }) }
	end
	if #left == 0 then
		left = { ui.text("") } -- It holds the button at the other end.
	end
	local right: { any } = {}
	if usage and usage.tokens then
		local window = usage.window
		if window and window > 0 then
			local used = usage.tokens / window
			table.insert(right, ui.node("meter", {
				style = "ring", value = math.min(1, used), thresholds = { warn = WARN, bad = BAD },
				title = thousands(usage.tokens) .. " of " .. thousands(window) .. " tokens",
			}))
			table.insert(right, ui.node("text", { key = "used", spans = { span(math.floor(used * 100 + 0.5) .. "% context", "muted") }, wrap = "none", lines = 1 }))
		else
			table.insert(right, one_line({ span(thousands(usage.tokens) .. " in context", "muted") }))
		end
	end
	if usage and usage.cost and usage.cost >= 0.005 then
		table.insert(right, ui.node("text", { key = "cost", spans = { span(string.format("$%.2f", usage.cost), "muted") }, wrap = "none", lines = 1 }))
	end
	table.insert(right, ui.node("button", {
		key = "send", icon = "arrow-up", variant = "primary", size = "sm", title = "Send (Enter)",
		disabled = not online or not string.find(draft.text, "%S"), actions = { click = "send" },
	}))
	table.insert(right, #right, ui.node("button", {
		key = "add-image", icon = "plus", variant = "quiet", size = "sm", title = "Add images or files. Or paste or drop them here", disabled = not online, actions = { click = "add-image" },
	}))
	local shots: { any }, decor: { any } = {}, {}
	for _, one in shots_of(draft) do
		local size, file = one.shot, is_file(one.shot.name)
		local picture = if file then nil else state.picture(one.shot.name)
		table.insert(shots, ui.node("attachment", {
			key = "shot-" .. one.n, name = if file then string.match(one.shot.name, "/(.+)$") else "#" .. one.n, removable = true,
			mime = if file then "application/octet-stream" else "image/webp", blob = picture,
			meta = if size.width and size.height then size.width .. "×" .. size.height elseif file and size.size then bytes_text(size.size) elseif file then "File" else "Image",
		}))
		table.insert(decor, { from = units(string.sub(draft.text, 1, one.from)), to = units(string.sub(draft.text, 1, one.to)), s = "accent", blob = picture })
	end
	local rows = {
		ui.node("editor", {
			key = "draft-" .. key_of(agent.id), text = draft.text, cursor = units(string.sub(draft.text, 1, draft.cursor)), maxLines = 10, decor = decor,
			placeholder = if not online then "This agent is offline" elseif answers_here(agent) then "Your answer, then Enter" else "Write to this agent", readonly = not online,
		}),
		ui.node("row", { key = "bar", justify = "between", align = "center" }, {
			ui.node("row", { key = "left", align = "center", gap = "xs", shrink = 1 }, left), ui.node("row", { key = "right", align = "center", gap = "sm" }, right),
		}),
	}
	-- Not as an empty place in the list: what follows one does not show.
	if #shots > 0 then
		table.insert(rows, 1, ui.node("row", { key = "shots", gap = "sm", wrap = true }, shots))
	end
	return ui.node("col", { key = "composer", gap = "none" }, rows)
end

-- Where it runs: the folder, and the device when it is another one.
local function place(folder: string?, device: string): string
	if device == "this device" then
		return folder or ""
	end
	-- "device laptop 2fd6-c4e1-…": the name the user gave it says enough, if it has one.
	local note = string.gsub(string.gsub(device, "^device ", ""), " %x%x%x%x%-[%x%-]+$", "")
	return (folder or "") .. " · " .. note
end


-- What runs out first, when something is about to.
local function shortage(agent: Agent): (string?, string?)
	local usage = agent.usage
	if not usage then
		return nil, nil
	end
	local text, most = nil, WARN
	for _, limit in usage.limits do
		if limit.used >= most then
			text, most = math.floor(limit.used * 100) .. "% of " .. limit.label, limit.used
		end
	end
	if not text and usage.tokens and usage.window and usage.tokens >= usage.window * WARN then
		return "context " .. math.floor(usage.tokens / usage.window * 100) .. "%", "warning"
	end
	return text, if most >= BAD then "error" else "warning"
end

-- Programs that show their chat. Others only speak MCP, which has no way to.
function has_chat(kind: string?): boolean
	return kind == "omp" or kind == "claude-code"
end

-- A client of MCP names itself, such as "codex-mcp-client".
local function program_name(kind: string?): string
	local name = kind or "Agent"
	if name == "claude-code" then
		return "Claude Code"
	elseif name == "omp" then
		return name
	end
	local short = string.gsub(string.gsub(name, "%-mcp%-client$", ""), "[-_]mcp$", "")
	return string.upper(string.sub(short, 1, 1)) .. string.sub(short, 2)
end

-- The name the user gave it.
local function named(agent: Agent?): string?
	local name = if agent and agent.look then agent.look.name else ""
	return if name ~= "" then name else nil
end

local function capital(word: string): string
	return string.upper(string.sub(word, 1, 1)) .. string.sub(word, 2)
end

-- Who speaks in its chat: the name the user gave it, else its animal.
local function speaker(agent: Agent?, program: string): string
	return named(agent) or (if agent and agent.look then capital(agent.look.animal) else program_name(program))
end

-- A toast for each new thing an agent waits for, once: it may be in a tab the user does not look at.
function tell_waits(state: State, cx: any)
	local told: { [string]: boolean } = {}
	for _, agent in if state.mesh then state.mesh.agents else {} do
		for _, wait in if agent.approved and agent.waits then agent.waits else {} do
			told[wait.id] = true
			if not state.told[wait.id] then
				local who = speaker(agent, agent.kind or "") .. (if agent.device ~= "this device" then " on " .. agent.device else "")
				cx:toast("warning", who .. (if wait.kind == "approval" then " waits for you to allow a tool call" else " asks you something"),
					if wait.text ~= "" then wait.text else nil)
			end
		end
	end
	state.told = told
end

local function logo(kind: string?): string?
	local name = string.lower(kind or "")
	return if string.find(name, "claude") then "provider:anthropic" elseif string.find(name, "codex") or string.find(name, "openai") then "provider:openai"
		elseif string.find(name, "cursor") then "provider:cursor" elseif string.find(name, "gemini") then "provider:google"
		elseif string.find(name, "code") or string.find(name, "copilot") then "provider:github-copilot" else nil
end

-- The program and where it runs. What stands above it already, as the heading of
-- the group or as the title, is left out.
local function about(agent: Agent, group: string?, digits: string?): string
	local repo, folder = agent.repo or "", agent.folder or ""
	local same = folder == (string.match(repo, "([^/]+)$") or repo)
	-- The device comes first: what follows is up to the agent, and long names get cut.
	local text = program_name(agent.kind) .. (if agent.device == "this device" then "" else " on " .. agent.device) .. (digits or "")
	if folder ~= "" and folder ~= group and not (group == repo and same) then
		text ..= " in " .. folder
	end
	if repo ~= "" and group == nil and not same then
		text ..= " · " .. repo
	end
	if (agent.branch or "") ~= "" then
		text ..= " · " .. agent.branch :: string
	end
	return text
end

-- The pictures of the animals, by name, once a pane has handed them over.
local PICTURES: { [string]: any } = {}

-- An agent has its animal. A shared session has the logo of its program.
local function face(kind: string?, look: Look?, extra: { [string]: any }?): any
	local picture = if look then PICTURES[look.animal] else nil
	local props: { [string]: any } = {
		key = "face", text = kind or "", seed = kind or "", title = kind, variant = "square",
		blob = picture, icon = if picture then nil else logo(kind),
	}
	for name, value in extra or {} do
		props[name] = value
	end
	return ui.node("avatar", props)
end

-- The landscape behind a chat. How it is shown is in its key, for panel.css.
local function scene(look: Look?): any
	local picture = if look then PICTURES["scene-" .. look.color] else nil
	if not look or not picture then
		return nil
	end
	return ui.node("image", {
		key = string.format("scene-%s-o%d-b%d-x%d-%s", look.color, look.opacity or 40, look.blur or 0, look.box or 0, look.speed or "normal"), blob = picture, alt = "",
	})
end

-- A new node for each animal and state: Tern drops the picture of one that changes.
local function framed(kind: string?, look: Look?, extra: { [string]: any }): any
	return ui.node("row", { key = "of-" .. (if look then look.animal else "none") .. "-" .. (extra.status or "") }, { face(kind, look, extra) })
end

-- The digits at the end of its name, where another agent would read the same.
local function digits_of(mesh: Mesh, agent: Agent): string
	local name = named(agent)
	for _, other in mesh.agents do
		if other ~= agent and other.device == agent.device and named(other) == name
			and (name ~= nil or (other.kind == agent.kind and other.folder == agent.folder)) then
			local digits = string.match(agent.name or "", "%-(%x%x%x%x)$")
			return if digits then " (" .. digits .. ")" else ""
		end
	end
	return ""
end

-- Who "omp-codes-9ec4" is, in words: "omp in codes" or the name the user gave it, with its program and look.
-- An agent picks its own name, so for a message `peer` and `device` say whose it is.
local function who(mesh: Mesh?, name: string, peer: string?, device: string?): (string, string?, Look?)
	local found: Agent? = nil
	for _, agent in if mesh then mesh.agents else {} do
		local called = string.lower(agent.name or "")
		if agent.approved and (agent.id == (peer or name) or (not peer and not device
			-- An agent can leave out the digits.
			and (called == string.lower(name) or string.match(called, "^(.+)%-%x%x%x%x$") == string.lower(name)))) then
			found = agent
		end
	end
	local full = if found then found.name or name else name
	local plain = string.match(full, "^(.+)%-%x%x%x%x$") or full
	local kind = if found then found.kind else nil
	for _, known in { "claude-code", "omp" } do
		if not kind and string.sub(plain, 1, #known + 1) == known .. "-" then
			kind = known
		end
	end
	local text = plain
	if kind and string.sub(plain, 1, #kind + 1) == kind .. "-" then
		local folder = if found then found.folder or "" else string.sub(plain, #kind + 2)
		text = program_name(kind) .. (if folder ~= "" then " in " .. folder else "")
	end
	text = if found and found.look then speaker(found, found.kind or "") else text
	local place = if found then found.device else device
	if place and place ~= "this device" then
		text ..= " on " .. place
	end
	if mesh and found and not named(found) then
		text ..= digits_of(mesh, found)
	end
	return text, kind, if found then found.look else nil
end

-- What an agent did, as a name and what it was done to. The mesh's own tools in words.
local function step_of(mesh: Mesh?, action: string): (string, string?)
	local name, target = string.match(action, "^([%w_%-]+): (.*)$")
	local tool = string.match(name or action, "mesh_%l+$")
	if tool == "mesh_send" then
		return "Message", if target then "to " .. who(mesh, target) else nil
	elseif tool == "mesh_peers" then
		return "Look who is online", nil
	elseif tool == "mesh_spawn" then
		return "Ask to start an agent", nil
	elseif tool == "mesh_sessions" then
		return "Read a session", nil
	elseif tool == "mesh_inbox" then
		return "Read messages", nil
	end
	return name or action, target
end

-- One agent, with all there is to know at a glance: what it is on, what it does
-- right now, how far its tasks are, where it runs, its model and its context.
-- The key of its face, by which panel.css colors the card or the chat around it.
local function tint(agent: Agent): string
	return if agent.look and agent.look.color ~= "" then "bg-" .. agent.look.color else "face"
end

local PROVIDERS = { anthropic = "Claude", ["openai-codex"] = "Codex", openai = "OpenAI", google = "Gemini", ["github-copilot"] = "GitHub Copilot" }

-- Limits belong to an account, not to a chat: each account once, for all its
-- agents, which report at different moments.
local function limits(state: State, mesh: Mesh): { any }
	-- `key`: an account that the agent named, which is the same for all agents that use it.
	-- `title` and `plan`: of such an account. `using`: the agents whose last request went through it.
	type Account = { name: string, limits: { Limit }, users: { string }, key: string?, title: string?, plan: string?, using: { string }? }
	local accounts: { Account } = {}
	local now = os.time() * 1000
	local function merge(found: Account, given: { Limit })
		for _, limit in given do
			local at = nil
			for i, known in found.limits do
				at = if known.label == limit.label then i else at
			end
			if not at then
				table.insert(found.limits, limit)
			else
				-- The later window is the newer word; in the same one, the higher.
				local known = found.limits[at]
				local later = (limit.resetsAt or 0) - (known.resetsAt or 0)
				if later >= 600000 or (later > -600000 and limit.used > known.used) then
					found.limits[at] = limit
				end
			end
		end
	end
	-- Two accounts at one provider start over at different times, so one time in common makes it the same.
	local function same(account: Account, name: string, limits: { Limit }): boolean
		for _, limit in limits do
			for _, known in account.limits do
				if account.name == name and known.label == limit.label and math.abs((known.resetsAt or 0) - (limit.resetsAt or 0)) < 600000 then
					return true
				end
			end
		end
		return false
	end
	for _, agent in mesh.agents do
		local usage = agent.usage
		local who = speaker(agent, agent.kind or "agent")
		if agent.approved and usage and usage.accounts and #usage.accounts > 1 then
			-- Several accounts at one provider: a card for each, which its agent moves between.
			local name = usage.account or "account"
			for _, one in usage.accounts do
				local key = name .. "/" .. one.name
				local found: Account? = nil
				for _, other in accounts do
					found = found or (if other.key == key then other else nil)
				end
				if not found then
					found = { name = name, limits = {}, users = {}, key = key, title = one.name, plan = one.plan, using = {} }
					table.insert(accounts, found :: Account)
				end
				local account = found :: Account
				table.insert(account.users, who)
				if one.using then
					table.insert(account.using :: { string }, who)
				end
				merge(account, one.limits)
			end
		elseif agent.approved and usage and #usage.limits > 0 then
			local name = usage.account or "account"
			local account: Account? = nil
			for _, other in accounts do
				account = account or (if not other.key and same(other, name, usage.limits) then other else nil)
			end
			local found: Account = account or { name = name, limits = {}, users = {} }
			if not account then
				table.insert(accounts, found)
			end
			table.insert(found.users, who)
			merge(found, usage.limits)
		end
	end
	-- An agent of an older mesh tells only the one with most room: one of those named, when it starts over at the same time.
	for i = #accounts, 1, -1 do
		local plain = accounts[i]
		if not plain.key then
			for _, other in accounts do
				if other.key and same(other, plain.name, plain.limits) then
					table.remove(accounts, i)
					break
				end
			end
		end
	end
	-- An agent that has not asked again since a window ended still tells how full that one was.
	for _, account in accounts do
		for i, limit in account.limits do
			if limit.resetsAt and limit.resetsAt < now then
				account.limits[i] = { label = limit.label, used = 0 }
			end
		end
	end
	if #accounts == 0 then
		return {}
	end
	-- A bar for each limit. When it starts over shows once it runs low, and before that in its tooltip.
	local function bars(lines: { any }, prefix: string, given: { Limit }, about: { [string]: string }?)
		for n, limit in given do
			local tone = if limit.used >= BAD then "error" elseif limit.used >= WARN then "warning" else "muted"
			local again = if limit.resetsAt then until_text(limit.resetsAt) else ""
			local title = if about and about[limit.label] then about[limit.label] else limit.label .. (if again ~= "" then ", " .. again else "")
			table.insert(lines, ui.node("row", { key = prefix .. n, align = "center", gap = "sm" }, {
				ui.node("text", { key = "label", spans = { span(limit.label, "muted") }, wrap = "none", lines = 1 }),
				ui.node("meter", { key = "used", style = "bar", value = math.min(1, limit.used), thresholds = { warn = WARN, bad = BAD }, title = title }),
				ui.node("text", { key = "part", spans = { span(math.floor(limit.used * 100 + 0.5) .. "%", tone) }, wrap = "none", lines = 1 }),
			}))
			if limit.used >= WARN and again ~= "" then
				table.insert(lines, ui.text({ span(limit.label .. " " .. again, "warning") }))
			end
		end
	end
	local cards: { any } = {}
	local pooled: { [string]: boolean } = {}
	for i, account in accounts do
		local provider = PROVIDERS[account.name] or capital(account.name)
		if not account.key then
			local lines: { any } = { ui.node("row", { key = "whose", align = "center", gap = "sm" }, {
				ui.node("icon", { name = "provider:" .. account.name }),
				ui.node("text", {
					spans = { span(provider, "strong"), span(if #accounts > 1 then "  " .. table.concat(account.users, ", ") else "", "muted") },
					wrap = "none", lines = 1, shrink = 1, title = "The account of " .. table.concat(account.users, ", "),
				}),
			}) }
			bars(lines, "limit", account.limits)
			table.insert(cards, ui.node("col", { key = "account" .. i, gap = "xs" }, lines))
		elseif not pooled[account.name] then
			-- The accounts at one provider that omp moves between: one card, of all of them together until it is opened.
			pooled[account.name] = true
			local pool: { Account } = {}
			for _, other in accounts do
				if other.key and other.name == account.name then
					table.insert(pool, other)
				end
			end
			local key = "accounts-" .. account.name
			-- Folded unless the user opened it, which `false` marks.
			local open = state.folded[key] == false
			local used: { string }, shares: { [string]: string }, how: { string } = {}, {}, {}
			for _, one in pool do
				if #(one.using :: { string }) > 0 then
					table.insert(used, one.title :: string)
					table.insert(how, (one.title :: string) .. ": " .. table.concat(one.using :: { string }, ", "))
				end
			end
			local head = ui.node("row", { key = "head", align = "center", gap = "sm" }, {
				ui.node("icon", { name = "provider:" .. account.name }),
				ui.node("text", {
					spans = {
						span(provider, "strong"),
						span(if #used > 0 then "  " .. table.concat(used, ", ") .. " in use" else "", "muted"),
						span((if #used > 0 then " · " else "  ") .. #pool .. " accounts", "dim"),
					},
					wrap = "none", lines = 1, shrink = 1,
					title = "omp moves on to the account with most room." .. (if #how > 0 then " " .. table.concat(how, ". ") .. "." else ""),
				}),
			})
			local body: { any } = { head }
			if open then
				for n, one in pool do
					local lines: { any } = { ui.node("row", { key = "name", align = "center", gap = "sm" }, given(
						ui.node("text", {
							spans = { span(one.title :: string), span(if one.plan and one.plan ~= "" then "  " .. one.plan else "", "dim") },
							wrap = "none", lines = 1, shrink = 1,
						}),
						if #(one.using :: { string }) > 0 then ui.node("text", {
							key = "using", spans = { span("in use by " .. table.concat(one.using :: { string }, ", "), "accent") },
							wrap = "none", lines = 1, shrink = 1,
						}) else nil
					)) }
					bars(lines, "limit", one.limits)
					table.insert(body, ui.node("col", { key = "one" .. n, gap = "xs" }, lines))
				end
			end
			local card: { any } = { ui.node("section", { key = key, head = "main.split.side.limits.pool-" .. account.name .. "." .. key .. ".head", collapsible = true, collapsed = not open }, body) }
			if not open then
				-- Of all of them together, as much as omp has left to move between.
				local together: { Limit }, counts: { number } = {}, {}
				for _, one in pool do
					for _, limit in one.limits do
						local at = nil
						for n, known in together do
							at = if known.label == limit.label then n else at
						end
						if at then
							together[at].used += limit.used
							counts[at] += 1
						else
							table.insert(together, { label = limit.label, used = limit.used })
							table.insert(counts, 1)
						end
						shares[limit.label] = (if shares[limit.label] then shares[limit.label] .. ", " else limit.label .. " of all " .. #pool .. " together: ")
							.. (one.title :: string) .. " " .. math.floor(limit.used * 100 + 0.5) .. "%"
					end
				end
				-- Of the accounts that have it: one that only some have is not spread over all.
				for n, limit in together do
					limit.used /= counts[n]
				end
				bars(card, "together", together, shares)
			end
			table.insert(cards, ui.node("col", { key = "pool-" .. account.name, gap = "xs" }, card))
		end
	end
	return { ui.node("col", { key = "limits", gap = "sm" }, cards) }
end

-- One subagent, as omp's own Agent Hub draws it. `compact` leaves out what a card has no room for.
local function sub_node(sub: Sub, compact: boolean): any
	local now = os.time() * 1000
	local running = sub.status == "running"
	local intent = if sub.tool and sub.tool.intent ~= "" then sub.tool.intent else nil
	return ui.node("agent", {
		key = "sub-" .. key_of(sub.key or sub.id), name = sub.id, status = sub.status, depth = sub.depth,
		agent = if sub.agent ~= "" and sub.agent ~= "task" then sub.agent else nil,
		task = if sub.task ~= "" then sub.task else nil,
		model = if compact then nil else sub.model,
		stats = {
			tools = sub.tools,
			context = if compact then nil else sub.context,
			cost = if compact then nil else sub.cost,
			age = if sub.started > 0 then math.max(0, now - sub.started) else nil,
			took = if sub.ended and sub.started > 0 then math.max(0, sub.ended - sub.started) else nil,
		},
		tool = if running and sub.tool then { name = sub.tool.name, intent = intent } else nil,
	})
end

-- Under a card: those at work, and how many more there are.
local SUBS_ON_CARD = 3

local function card_subs(agent: Agent): any?
	local subs = agent.subagents
	if not subs or #subs == 0 then
		return nil
	end
	local rows: { any } = {}
	local running, done = 0, 0
	for _, sub in subs do
		if sub.status == "running" then
			running += 1
			if running <= SUBS_ON_CARD then
				table.insert(rows, sub_node(sub, true))
			end
		else
			done += 1
		end
	end
	local rest: { string } = {}
	if running > SUBS_ON_CARD then
		table.insert(rest, "+" .. (running - SUBS_ON_CARD) .. " working")
	end
	if done > 0 then
		table.insert(rest, done .. (if done == 1 then " subagent" else " subagents") .. " done")
	end
	if #rest > 0 then
		table.insert(rows, one_line({ span(table.concat(rest, " · "), "dim") }, true))
	end
	return ui.node("col", { key = "subs", gap = "none" }, rows)
end

-- All its subagents, over the chat. It folds, and stays as the user left it.
local function subagents_box(state: State, agent: Agent, prefix: string): any?
	local subs = agent.subagents
	if not subs or #subs == 0 then
		return nil
	end
	local rows: { any } = {}
	for _, sub in subs do
		table.insert(rows, sub_node(sub, false))
	end
	local running = subs_at_work(agent)
	return ui.node("section", { key = "subagents", head = prefix .. ".subagents.head", collapsible = true, collapsed = state.folded.subagents == true }, {
		ui.node("row", { key = "head", align = "center", gap = "sm" }, given(
			ui.node("icon", { name = "users", tone = "muted" }),
			ui.text({ span("Subagents"), span("  " .. #subs, "dim") }),
			if running > 0 then ui.text({ span(running .. " working", "accent") }) else nil
		)),
		ui.node("col", { key = "items", gap = "none" }, rows),
	})
end

local CARD_MENU = {
	{ id = "looks", label = "Rename…", icon = "edit" }, { id = "sharing", label = "Share and add agents…", icon = "share" }, { id = "copy", hidden = true },
}
-- Of an agent in a tab on this device.
local CARD_MENU_TAB = { { id = "tab", label = "Go to its tab", icon = "terminal" }, table.unpack(CARD_MENU) }

local function agent_row(mesh: Mesh, agent: Agent, group: string?): any
	local name = named(agent)
	local working = agent.state == "working"
	local task, doing = agent.task or "", agent.doing or ""
	if string.find(doing, "mesh_%l+") then
		local name, target = step_of(mesh, doing)
		doing = name .. (if target then " " .. target else "")
	end
	local usage, progress = agent.usage, agent.progress
	local short, tone = shortage(agent)
	local now = if working then (if doing ~= "" then doing else "Working…") elseif agent.state == "idle" then "Ready for you" elseif has_chat(agent.kind) then "Online" else "Online, reads its mesh inbox"
	local waiting = need(agent)
	if waiting then
		now = need_text(waiting)
	elseif agent.spawn then
		now = "Asks to start " .. agent.spawn.name
	end
	local second: { any } = { one_line({ span(now, if agent.spawn or waiting then "warning" elseif working then "accent" else "muted") }, true) }
	if progress then
		table.insert(second, ui.node("meter", { style = "ring", value = progress.done / progress.total, tone = "success" }))
		table.insert(second, one_line({ span(progress.done .. "/" .. progress.total .. " tasks", "muted") }))
	end
	local account = in_use(usage)
	local third: { any } = { one_line({ span(about(agent, group, digits_of(mesh, agent)) .. (if usage and usage.model ~= "" then " · " .. usage.model else "")
		.. (if account then " · " .. account else ""), "dim") }, true) }
	if short then
		table.insert(third, one_line({ span(short, tone) }))
	elseif usage and usage.tokens and usage.window and usage.window > 0 then
		table.insert(third, one_line({ span(math.floor(usage.tokens / usage.window * 100 + 0.5) .. "% context", "dim") }))
	end
	local menu = if agent.pane and agent.pane ~= "" then CARD_MENU_TAB else CARD_MENU
	return ui.node("item", { key = key_of(agent.id), actions = { menu = menu, hold = menu } }, {
		ui.node("row", { key = "card", gap = "md", align = "start" }, {
			framed(agent.kind, agent.look, { key = tint(agent), size = "md", status = dot(agent) }),
			ui.node("col", { key = "about", grow = 1, shrink = 1, gap = "none" }, given(
				ui.node("row", { key = "top", align = "center", gap = "sm" }, {
					one_line(if name then { span(name, "strong"), span(if task ~= "" then "  " .. task else "", "muted") }
						else { span(if task ~= "" then task else speaker(agent, agent.kind or ""), "strong") }, true),
					one_line({ span(ago(agent.since), "dim") }),
				}),
				ui.node("row", { key = "now", align = "center", gap = "sm" }, second),
				ui.node("row", { key = "where", align = "center", gap = "sm" }, third),
				card_subs(agent)
			)),
		}),
	})
end

local function session_row(session: Session): any
	return ui.node("item", {
		key = key_of(session.id), icon = "file", tone = "muted",
		label = { span(session.title) },
		detail = { span(place(session.folder, session.device)) },
		value = { span(ago(session.at), "dim") },
	})
end

-- Which devices are there, and how many agents run on each. A click puts the agents in groups by device.
local function device_row(state: State, mesh: Mesh): any
	local names = table.move(mesh.devices, 1, #mesh.devices, 2, { "this device" })
	local chips: { any } = {}
	for i, name in names do
		local count, there = 0, i == 1
		for _, agent in mesh.agents do
			count += if agent.approved and agent.device == name then 1 else 0
		end
		for _, keeper in mesh.keepers do
			there = there or keeper.device == name
		end
		there = there or count > 0
		table.insert(chips, ui.node("button", {
			key = (if there then "on" else "off") .. "-device" .. i, size = "sm", variant = "quiet",
			text = (if i == 1 then "This device" else name) .. "  " .. (if count > 0 then tostring(count) elseif there then "online" else "offline"),
			title = (if count == 1 then "1 agent online" elseif count > 0 then count .. " agents online" elseif there then "Online, with no agent open" else "No agent or mesh keep runs there now")
				.. ". Click to group by device",
			actions = { click = "by-device" },
		}))
	end
	return ui.node("row", { key = "devices", gap = "xs", align = "center", wrap = true }, chips)
end

-- The folded list: a face for each agent, in the order of the list.
local function rail(state: State, mesh: Mesh): any
	local faces: { any } = {}
	for _, found in groups(state, mesh) do
		for _, agent in found.agents do
			table.insert(faces, ui.node("row", { key = if agent.id == state.open then "current" else "other-" .. key_of(agent.id) }, {
				framed(agent.kind, agent.look, {
					key = "open-" .. key_of(agent.id), size = "md", title = speaker(agent, agent.kind or "") .. ", " .. about(agent, nil, digits_of(mesh, agent)),
					status = dot(agent), actions = { click = "open" },
				}),
			}))
		end
	end
	return ui.node("col", { key = "rail", grow = 1, gap = "sm", align = "center" }, {
		ui.node("button", { key = "unfold", icon = "sidebar", title = "Open the list", variant = "quiet", actions = { click = "fold" } }),
		ui.node("button", { key = "new", icon = "plus", title = "Start an agent in a folder", variant = "quiet", actions = { click = "new" } }),
		ui.node("scroll", { key = "faces", grow = 1, basis = 0, gap = "xs" }, faces),
	})
end

local function side(state: State, mesh: Mesh): any
	local online = mesh.status == "online" and not state.problem
	local children: { any } = {}
	local top = {
		ui.node("row", { key = "head", justify = "between", align = "center" }, {
			ui.text({ span("Agents", "title"), if online then span("  ● ", "success") else span("  ● ", "warning"),
				span(if online then mesh.room else "Reconnecting", "muted") }),
			ui.node("row", { key = "tools", align = "center", gap = "xs" }, given(
				if state.newer then ui.node("button", {
					key = "update", icon = "arrow-up", text = "Update", size = "sm", variant = "primary", title = "mesh " .. state.newer .. " is out", actions = { click = "update" },
				}) else nil,
				ui.node("button", { key = "new", icon = "plus", text = "New", size = "sm", title = "Start an agent in a folder", actions = { click = "new" } }),
				ui.node("button", { key = "fold", icon = "sidebar", size = "sm", variant = "quiet", title = "Fold the list", actions = { click = "fold" } }),
				ui.node("menu", { key = "more", trigger = "quiet", size = "sm", align = "end", title = "Devices and settings", items = given(
					{ header = "Devices" },
					{ id = "invite", label = "Invite a device…", icon = "link" },
					{ id = "trust", label = "Approve devices…", icon = "check" },
					{ id = "join", label = "Join another room…", icon = "globe" },
					if #mesh.devices > 0 then { id = "names", label = "Rename a device…", icon = "edit" } else nil,
					"-",
					{ header = "This device" },
					{ id = "me", label = "Your name…", icon = "user" },
					if mesh.chats then { id = "chatsoff", label = "Keep chats on this device", icon = "eye-off" }
						else { id = "chatson", label = "Open chats to my devices…", icon = "eye" },
					{ id = "exclude", label = "Keep a folder out…", icon = "folder" },
					{ id = "setup", label = "Connect programs…", icon = "plug" },
					{ id = "doctor", label = "Check the mesh", icon = "list-checks" },
					{ id = "update", label = if state.newer then "Update to " .. state.newer .. "…" else "Update the mesh…", icon = "arrow-up" },
					"-",
					{ header = "Group agents by" },
					{ id = "by-repo", label = "Repository", radio = "by", checked = state.by == "repo" },
					{ id = "by-folder", label = "Folder", radio = "by", checked = state.by == "folder" },
					{ id = "by-state", label = "State", radio = "by", checked = state.by == "state" },
					{ id = "by-device", label = "Device", radio = "by", checked = state.by == "device" },
					"-",
					{ id = "guide", label = "How to…", icon = "help" }
				) })
			)),
		}),
	}
	if online then
		table.insert(top, device_row(state, mesh))
	else
		table.insert(top, ui.node("text", { key = "problem", spans = { span(state.problem or mesh.reason, "warning") } }))
	end
	local strangers, waiting = {}, 0
	for _, agent in mesh.agents do
		if not agent.approved and not strangers[agent.fingerprint] then
			strangers[agent.fingerprint] = true
			waiting += 1
		end
	end
	if waiting > 0 then
		table.insert(top, ui.node("empty", {
			key = "waiting", variant = "inline", frame = true, tone = "warning",
			title = if waiting == 1 then "A new device wants in" else waiting .. " new devices want in",
			text = "Its messages are on hold",
		}, { ui.node("button", { key = "trust", text = "Review", size = "sm", actions = { click = "trust" } }) }))
	end
	for _, found in groups(state, mesh) do
		local cards = {}
		for _, agent in found.agents do
			table.insert(cards, agent_row(mesh, agent, if state.by == "folder" or state.by == "repo" then found.title else nil))
		end
		table.insert(children, group(state, found.key, found.title, found.icon, found.working, cards, found.device, found.needs))
	end
	if #mesh.sessions > 0 then
		local rows = {}
		for _, session in mesh.sessions do
			table.insert(rows, session_row(session))
		end
		table.insert(children, group(state, "shared", "Shared sessions", "share", 0, rows))
	end
	table.insert(top, ui.node("scroll", { key = "list", grow = 1, basis = 0, gap = "md" }, children))
	for _, node in limits(state, mesh) do
		table.insert(top, node)
	end
	if state.slim then
		table.insert(top, rail(state, mesh))
	end
	-- A window that attaches later, such as a phone, asks for the pictures it lacks, but Tern
	-- looks for those in image nodes only, not in avatars. These name them and are not shown.
	local pictures: { any } = {}
	for _, animal in animals.order do
		table.insert(pictures, ui.node("image", { key = "picture-" .. animal, blob = PICTURES[animal], alt = "", w = 1, h = 1 }))
	end
	table.insert(top, ui.node("row", { key = "pictures" }, pictures))
	return ui.node("col", { key = "side", grow = 1, gap = "md" }, top)
end

-- ------------------------------------------------------------------ the chat

-- Markdown can load files and pages, and this text comes from elsewhere. An
-- invisible character in the opening of a tag or picture leaves it as text.
local function safe(text: string): string
	local broken = "\u{200b}"
	text = string.gsub(string.gsub(text, "<([%a/!?])", "<" .. broken .. "%1"), "!%[", "!" .. broken .. "[")
	-- Nor may a link in it press a button of the panel or open a file: only web pages.
	-- What cannot be an address, as in code such as `list[0](x)`, stays as it is.
	text = string.gsub(text, "%]([%(:]%s*[^%s%)%]]*)", function(rest)
		local target = string.match(rest, "^[%(:]%s*(.*)$") or ""
		return if string.find(target, "^https?://") or not string.find(target, "[:&/\\%%]") then nil else "]" .. broken .. rest
	end)
	return (string.gsub(text, "rinci%-mesh:", "rinci-mesh" .. broken .. ":"))
end

-- By the tool's name in lower case, of omp and of Claude Code, and the mesh's own in words: see step_of.
local ICONS = {
	bash = "terminal", read = "doc", edit = "pen", write = "pen", multiedit = "pen", notebookedit = "pen", ast_edit = "pen",
	grep = "search", glob = "search", find = "search", ast_grep = "search", lsp = "braces", eval = "code", debug = "bug",
	web_search = "globe", webfetch = "globe", websearch = "globe", browser = "globe",
	task = "users", agent = "users", todo = "list-checks", todowrite = "list-checks", ask = "help", wait = "clock",
	message = "message", ["read messages"] = "inbox", ["read a session"] = "history", ["look who is online"] = "users", ["ask to start an agent"] = "user",
}

-- What the agent did, folded into one line; the last one is live while it works.
local function steps(mesh: Mesh?, actions: { string }, live: boolean): any
	local lines = {}
	for i, action in actions do
		local name, target = step_of(mesh, action)
		table.insert(lines, {
			id = tostring(i), icon = ICONS[string.lower(name)] or "plug", title = name, target = target,
			status = if live and i == #actions then "running" else "done",
		})
	end
	return ui.node("trace", {
		key = "steps", variant = "summary", lines = lines, status = if live then "running" else "done",
		summary = if live then lines[#lines].title .. (if lines[#lines].target then " " .. lines[#lines].target else "") else "Worked",
	})
end

local function bubble(state: State, mesh: Mesh?, turn: Turn, index: number, before: Turn?, program: string, agent: Agent?, live: boolean, typing: Typing?): any
	local key = "t" .. index
	if turn.role == "summary" then
		return ui.node("section", { key = key, head = { span("Summary of what came before", "muted") }, collapsible = true, collapsed = true },
			{ ui.node("md", { key = "text", text = safe(turn.text), run = false }) })
	end
	-- What the user writes here arrives as a message from a panel.
	local panel = is_own(turn)
	-- So does what the user writes on another approved device, with a line that says who and where.
	local away = is_panel(turn) and not panel and mesh ~= nil and table.find(mesh.devices, turn.device or "") ~= nil
	local mine = turn.role == "user" or panel or away
	local other, kind, look = "Another agent", nil :: string?, nil :: Look?
	if is_panel(turn) then
		other = "From a panel on " .. (turn.device or "another device")
	elseif turn.role == "other" and turn.from then
		other, kind, look = who(mesh, turn.from, turn.peer, if turn.peer then turn.device or "another device" else nil)
	end
	local body: { any } = {}
	if turn.role == "agent" then
		table.insert(body, face(program, if agent then agent.look else nil, { size = "xs" }))
	elseif not mine then
		table.insert(body, face(kind or other, look, { size = "xs" }))
	end
	if turn.text ~= "" then
		local shown = if typing then string.sub(turn.text, 1, typing.shown) else turn.text
		-- Only what a person sent: an agent can write about such a name.
		local names = if turn.role == "agent" then {} else images_in(turn.text)
		local says = true
		if #names > 0 then
			shown, says = spoken(shown)
		end
		if says then
			table.insert(body, ui.node("md", { key = "text", text = safe(shown), run = false, stream = typing ~= nil or turn.live == true }))
		end
		for _, name in names do
			table.insert(body, shot(state, name, "14lines"))
		end
	end
	local actions = turn.actions or {}
	if #actions > 0 then
		-- Steps without a word need no bubble of their own.
		key = if turn.text == "" then key .. "-steps" else key
		table.insert(body, steps(mesh, actions, live))
	end
	-- What it writes to another agent, and what that one answers, reads as a conversation.
	if turn.to then
		key ..= "-to"
	end
	local author = if panel then "From a panel" elseif mine then "You" elseif turn.role == "other" then other else speaker(agent, program)
	return ui.node("message", {
		key = key, side = if mine then "end" else "start",
		author = if turn.to then author .. " → " .. (who(mesh, turn.to)) else author,
		avatar = if not mine then key else nil,
		status = if away then (if turn.user then turn.user .. " on " else "From ") .. (turn.device or "") elseif turn.failed then "Not sent" else nil,
		continued = before ~= nil and before.role == turn.role and before.to == turn.to and before.from == turn.from and before.peer == turn.peer and before.device == turn.device,
		actions = if turn.text ~= "" and not mine then { { act = "copy" } } else nil,
	}, body)
end

local function nothing(icon: string, title: string, text: string, buttons: { any }?): any
	return ui.node("empty", { key = "log", grow = 1, icon = icon, title = title, text = text }, buttons or {})
end

local function log(state: State, program: string, working: boolean, agent: Agent?, prefix: string): any
	local chat = state.chat
	local why: { string }? = nil
	if not chat and not session_of(state) and not agent_of(state) then
		why = { "sparkle", "This agent went offline", "Its chat shows again when it is back." }
	elseif not chat and os.time() - state.asked >= CHAT_S then
		why = { "refresh", "This chat did not load",
			"The session was probably opened before the mesh was updated. Close it and open it again to see its chat here. Until then your messages reach it, and its answers are in its own tab." }
	elseif not chat then
		return ui.node("col", { key = "log", grow = 1 }, { ui.node("skeleton", { rows = 5 }) })
	elseif chat.private then
		why = { "lock", "This chat stays on its device",
			"To read chats from there here, run “mesh chats on” in a terminal on that device. You can write to the agent either way." }
	end
	local children: { any } = {}
	local wrote = false
	for _, message in state.sent do
		wrote = wrote or message.to == state.open
	end
	if why then
		if not wrote then
			return nothing(why[1], why[2], why[3])
		end
		-- What the user wrote stays in view, also where the chat does not.
		children = { ui.lines({ ui.text({ span(why[2], "strong") }), ui.text({ span(why[3], "muted") }) }) }
		chat = { id = state.open or "", turns = {} }
	elseif #chat.turns == 0 and not wrote and not has_chat(program) then
		return nothing("sparkle", "This program does not show its chat",
			"You can write to it. It reads its messages when it checks its mesh inbox: ask it to there.")
	elseif #chat.turns == 0 and not wrote then
		return nothing("sparkle", "Nothing said yet", "Write the first message below.")
	end
	-- Each chat has its own place to scroll, so a new one opens at its end.
	local name = "log-" .. key_of(chat.id)
	if (chat.earlier or 0) > 0 then
		table.insert(children, ui.text({ span(chat.earlier .. " earlier turns are not shown", "dim") }))
	end
	local last = chat.turns[#chat.turns]
	local live = working and last ~= nil and last.role == "agent" and not last.to and #(last.actions or {}) > 0
	-- A message on its way stands where the chat will have it: before the answer to
	-- it, which can come first, and after an answer that was being written already.
	local function on_the_way(queued: boolean)
		for _, message in state.sent do
			if message.to == chat.id and message.queued == queued then
				local body: { any } = {}
				local said, says = spoken(message.text)
				if says then
					table.insert(body, ui.node("md", { key = "text", text = safe(said), run = false }))
				end
				for _, name in images_in(message.text) do
					table.insert(body, shot(state, name, "14lines"))
				end
				table.insert(children, ui.node("message", {
					key = "s" .. message.n, side = "end", pending = message.status == nil,
					status = if not message.status then "Sending…"
						-- Without channels nothing wakes these; the message is in their inbox.
						elseif not working and program ~= "omp" then message.status .. ". It is in its mesh inbox"
						elseif not working then message.status
						elseif queued then "The agent reads it at its next step" else nil,
				}, body))
			end
		end
	end
	local writing = last ~= nil and last.live == true
	for index, turn in chat.turns do
		if writing and turn == last then
			on_the_way(false)
		end
		local number = state.gone + index
		local node = bubble(state, state.mesh, turn, number, chat.turns[index - 1], program, agent, live and turn == last, if state.typing and state.typing.turn == number then state.typing else nil)
		if node.p.avatar then
			node.p.avatar = prefix .. "." .. name .. "." .. node.p.key .. ".face"
		end
		table.insert(children, node)
	end
	if not writing then
		on_the_way(false)
	end
	on_the_way(true)
	if working and not live and not writing then
		table.insert(children, ui.node("message", {
			key = "busy", author = speaker(agent, program), avatar = prefix .. "." .. name .. ".busy.face",
			continued = last ~= nil and last.role == "agent" and #state.sent == 0,
		}, { face(program, if agent then agent.look else nil, { size = "xs" }), ui.node("shimmer", { key = "text", text = "Working…" }) }))
	end
	return ui.node("scroll", { key = name, grow = 1, basis = 0, stick = "end", gap = "none" }, children)
end

local function head(state: State, title: string, about: string, mark: any, agent: Agent?): any
	local left: { any } = {}
	if not state.away then
		-- Only a narrow screen shows it, and there it stands for the chat: see panel.css.
		table.insert(left, ui.node("button", { key = "back", title = "Back to the list", icon = "arrow-left", variant = "quiet", actions = { click = "back" } }))
	end
	if agent then
		table.insert(left, framed(agent.kind, agent.look, { key = tint(agent), size = "md", status = if agent_of(state) then dot(agent) else "muted" }))
	end
	table.insert(left, ui.node("col", { key = "title", grow = 1, shrink = 1, gap = "none" }, {
		one_line({ span(title, "strong") }, true), one_line({ span(about, "muted") }, true),
	}))
	return ui.node("row", { key = "head", justify = "between", align = "center", gap = "sm" }, {
		ui.node("row", { key = "left", align = "center", gap = "sm", grow = 1, shrink = 1 }, left), mark,
	})
end

-- Its own list of tasks. It opens upwards, so it sits right above the field.
local function tasks(detail: Detail?): any?
	if not detail or #detail.tasks == 0 then
		return nil
	end
	local phases = {}
	for i, phase in detail.tasks do
		local items = {}
		for j, task in phase.items do
			table.insert(items, { id = i .. "-" .. j, text = task.text, status = task.status })
		end
		table.insert(phases, { id = tostring(i), title = phase.title, items = items })
	end
	return ui.node("row", { key = "tasks", justify = "end" }, { ui.node("checklist", { key = "list", mode = "hud", phases = phases }) })
end

-- The agents online that wrote in the open chat.
local function joined(state: State, mesh: Mesh): { [string]: boolean }
	local peers, found = {}, {}
	for _, turn in if state.chat then state.chat.turns else {} do
		if turn.peer then
			peers[turn.peer] = true
		end
	end
	for _, other in mesh.agents do
		found[other.id] = other.approved and peers[other.id] or nil
	end
	return found
end

-- Who is in the chat, sharing and state, at the end of the head.
local function agent_marks(state: State, agent: Agent, online: boolean): any
	local marks: { any } = {}
	local there, faces = if state.mesh then joined(state, state.mesh) else {}, {}
	for _, other in if state.mesh then state.mesh.agents else {} do
		if there[other.id] and other.id ~= agent.id then
			table.insert(faces, { variant = "square", text = other.kind or "", title = speaker(other, other.kind or ""), blob = if other.look then PICTURES[other.look.animal] else nil })
		end
	end
	if #faces > 0 then
		table.insert(marks, ui.node("avatars", { key = "with", items = faces, max = 4, size = "sm", title = "Agents in this chat", actions = { click = "sharing" } }))
	end
	local detail = if online then state.detail else nil
	if detail then
		-- Who may read the chat may share it: a copy goes to the devices approved where it runs.
		if state.chat and not state.chat.private and #state.chat.turns > 0 then
			table.insert(marks, ui.node("button", {
				key = "sharing", icon = "share", text = if detail.sharedWith then "Shared" else "Share…", size = "sm", variant = "quiet",
				title = if detail.sharedWith then "Your other devices have a copy" else "Let agents on your other devices read this chat and go on with it",
				actions = { click = "sharing" },
			}))
		end
	end
	if online then
		table.insert(marks, ui.node("button", {
			key = "looks", icon = "edit", text = "Customize", size = "sm", variant = "quiet",
			title = "Its name, animal and background", actions = { click = "looks" },
		}))
	end
	-- A narrow screen has this menu in place of the buttons: see panel.css.
	if online then
		local items: { any } = { { id = "looks", label = "Customize…", icon = "edit" } }
		if detail and state.chat and not state.chat.private and #state.chat.turns > 0 then
			table.insert(items, 1, { id = "sharing", label = "Share and add agents…", icon = "share" })
		end
		table.insert(marks, ui.node("menu", { key = "actions", trigger = "quiet", align = "end", title = "What to do with this agent", items = items }))
	end
	return ui.node("row", { key = "marks", align = "center", gap = "sm" }, marks)
end

local ACT_NAMES = {
	new = "New agent", setup = "Connect programs", invite = "Invite a device", trust = "Approve devices",
	chatson = "Open chats to my devices", exclude = "Keep a folder out", doctor = "Check the mesh",
}

-- The copy that agents read, once the open chat is shared. Its id is the start of its key.
local function copy_of(mesh: Mesh, detail: Detail, device: string): Session?
	for _, session in if detail.sharedWith then mesh.sessions else {} do
		if session.device == device and string.find(detail.session, session.id, 1, true) then
			return session
		end
	end
	return nil
end

local function join_prompt(session: Session, agent: Agent): string
	return "Read the shared session " .. session.id .. " with mesh_sessions. The user wants you to join in on that work. Then tell its agent, "
		.. (agent.name or agent.id) .. ", with mesh_send that you are there, and ask what to take on."
end

-- One line of a page: a mark, what it is, and what can be done with it.
local function box(key: string, mark: any, title: { any }, text: string, actions: { any }): any
	return ui.node("row", { key = "box-" .. key, align = "center", gap = "md" }, {
		mark, ui.node("col", { key = "about", grow = 1, shrink = 1, gap = "none" }, { one_line(title, true), one_line({ span(text, "muted") }, true) }),
		ui.node("row", { key = "acts", align = "center", gap = "xs" }, actions),
	})
end

-- An open agent keeps the version it was opened with. This says so, and opens it again.
local function outdated(state: State, agent: Agent): any?
	if not state.detail or not state.detail.outdated then
		return nil
	end
	local claude = string.find(string.lower(agent.kind or ""), "claude") ~= nil
	local wait = if agent.state == "working" then "Wait until it is done"
		elseif state.detail.typed then "Send or delete the text in its own field first" else nil
	return ui.node("row", { key = "outdated", align = "center", justify = "between", gap = "md" }, given(
		ui.node("row", { key = "about", align = "center", gap = "sm", shrink = 1 }, {
			ui.node("icon", { name = "refresh", tone = "muted" }),
			ui.text(given(span(if claude then "Opened before an update. To use all of it, close it and run " else "Opened before an update. Reopen it to use all of it", "muted"),
				if claude then span("claude -c", "code") else nil), { key = "text" }),
		}),
		if claude then nil else ui.node("button", {
			key = "reopen", text = "Reopen", size = "sm", busy = state.reopening ~= nil and state.reopening.id == agent.id, disabled = wait ~= nil,
			title = wait or "Restarts it in its tab and goes on with the same session. Text in its own field that was not sent is lost", actions = { click = "reopen" },
		})
	))
end

local function share_page(state: State, mesh: Mesh, detail: Detail, agent: Agent): any
	local shared, count = detail.sharedWith ~= nil, #mesh.devices
	local here = agent.device == "this device"
	local receivers = if here then table.concat(mesh.devices, ", ") else "Devices approved on " .. agent.device
	local function part(key: string, title: string, rows: { any }): any
		return ui.node("col", { key = key, gap = "sm" }, { ui.text({ span(title, "muted") }), table.unpack(rows) })
	end
	local share = ui.node("button", {
		key = "share-" .. control(detail), size = "sm", variant = if shared then "default" else "primary",
		text = if shared then "Stop sharing" else "Share", actions = { click = if shared then "unshare" else "share" },
	})
	local devices = if count > 0
		then box("devices", ui.node("icon", { name = "monitor" }), { span(receivers, "strong") },
			if shared then "Has a copy that stays up to date" else "Has no copy yet", { share })
		else box("devices", ui.node("icon", { name = "monitor" }), { span("No other device yet", "strong") }, "Invite one, then approve it", {
			ui.node("button", { key = "invite", text = "Invite", size = "sm", actions = { click = "invite" } }),
			ui.node("button", { key = "trust", text = "Approve", size = "sm", actions = { click = "trust" } }),
			if shared then share else nil,
		})
	local there = joined(state, mesh)
	local inside: { any }, others: { any } = {}, {}
	for _, other in mesh.agents do
		if other.approved and other.id ~= agent.id then
			local asked = false
			for _, message in state.sent do
				asked = asked or (message.adds == true and message.to == other.id)
			end
			local task = other.task or ""
			local actions = { ui.node("button", {
				key = "edit-" .. key_of(other.id), size = "sm", icon = "edit", variant = "quiet", title = "Its name, animal and background", actions = { click = "looks" },
			}) }
			if there[other.id] then
				table.insert(actions, ui.badge("Joined", "success"))
			elseif asked then
				table.insert(actions, ui.badge("Asked", "accent"))
			else
				table.insert(actions, ui.node("button", {
					key = "add-" .. key_of(other.id), size = "sm", icon = "plus", text = "Add", busy = state.adding[other.id] == true, actions = { click = "add" },
				}))
			end
			table.insert(if there[other.id] then inside else others, box(key_of(other.id), framed(other.kind, other.look, { key = "face", size = "md", status = dot(other) }),
				{ span(speaker(other, other.kind or ""), "strong"), span(if task ~= "" then "  " .. task else "", "muted") }, about(other, nil, digits_of(mesh, other)), actions))
		end
	end
	table.insert(others, box("new", ui.node("icon", { name = "plus" }), { span("A new agent", "strong") }, "It reads this chat and goes on", {
		ui.node("button", { key = "fresh", size = "sm", text = "Start", busy = state.adding.new == true, actions = { click = "fresh" } }),
	}))
	local children: { any } = { part("devices", "Your other devices", { devices }) }
	if #inside > 0 then
		table.insert(children, part("inside", "In this chat", inside))
	end
	table.insert(children, part("agents", if shared or count == 0 then "Add an agent" else "Add an agent. This also shares the chat with " .. (if here then receivers else "the devices approved on " .. agent.device) .. ".", others))
	table.insert(children, ui.text({ span("A copy has the conversation and one line for each step, such as a command. Not the output of tools, contents of files or thinking. Known credential formats are removed.", "dim") }))
	-- An older one refuses what this page asks for, in words that no longer hold.
	local older = outdated(state, agent)
	if older then
		table.insert(children, 1, older)
	elseif state.note then
		table.insert(children, 1, ui.text({ span(state.note.text, if state.note.ok then "muted" else "error") }))
	end
	return ui.node("col", { key = "page", gap = "md" }, {
		ui.node("row", { key = "head", justify = "between", align = "center", gap = "sm" }, {
			ui.node("row", { key = "left", align = "center", gap = "sm", grow = 1, shrink = 1 }, {
				framed(agent.kind, agent.look, { key = tint(agent), size = "md" }),
				ui.node("col", { key = "title", grow = 1, shrink = 1, gap = "none" }, {
					one_line({ span("Share and add agents", "strong") }, true),
					one_line({ span(if shared then "Copies follow this chat until you stop sharing" else "This chat is only on " .. agent.device .. " now", "muted") }, true),
				}),
			}),
			ui.node("button", { key = "close", icon = "x", title = "Back to the chat", variant = "quiet", actions = { click = "unsharing" } }),
		}),
		ui.node("scroll", { key = "log", grow = 1, basis = 0, gap = "lg" }, children),
	})
end

-- Under a shared session, where a chat has its field: where it is from, and what to do with it.
local function copy_bar(session: Session): any
	local own = session.device == "this device"
	local buttons: { any } = {}
	if own then
		table.insert(buttons, ui.node("button", { key = "drop", text = "Stop sharing", size = "sm", variant = "quiet", actions = { click = "drop" } }))
	end
	table.insert(buttons, ui.node("button", {
		key = "copy", icon = "copy", text = "Copy prompt", size = "sm", variant = "quiet", title = "For an agent that is already open, on any of your devices",
		actions = { click = "continue" },
	}))
	table.insert(buttons, ui.node("button", {
		key = "resume", text = "Continue here", size = "sm", variant = "primary", title = "Start a new agent on this computer that reads it and goes on",
		actions = { click = "resume" },
	}))
	return ui.node("row", { key = "composer", justify = "between", align = "center", gap = "sm", wrap = true }, {
		ui.text({ span((if own then "Shared from this device" else "A copy from " .. string.sub(place("", session.device), 5)) .. ", updated " .. ago(session.at), "muted") }),
		ui.node("row", { key = "acts", align = "center", gap = "xs", wrap = true }, buttons),
	})
end

local function guide(state: State): any
	local children: { any } = {}
	for i, topic in state.topics or {} do
		local buttons = {}
		for _, act in topic.acts do
			table.insert(buttons, ui.node("button", { key = act, text = ACT_NAMES[act], actions = { click = act } }))
		end
		local body: { any } = { ui.node("md", { key = "text", text = topic.text, run = false }) }
		if #buttons > 0 then
			table.insert(body, ui.node("row", { key = "acts", gap = "sm", wrap = true }, buttons))
		end
		table.insert(children, ui.node("section", {
			key = topic.id, head = { span(topic.title, "strong") }, collapsible = true, collapsed = i > 1,
		}, body))
	end
	return ui.node("col", { key = "page", gap = "md" }, {
		ui.node("row", { key = "head", justify = "between", align = "center" }, {
			ui.text({ span("How to…", "title") }),
			ui.node("row", { gap = "xs" }, {
				ui.node("button", { key = "docs", icon = "globe", text = "All docs", variant = "quiet", actions = { click = "docs" } }),
				ui.node("button", { key = "close", icon = "x", title = "Close", variant = "quiet", actions = { click = "unguide" } }),
			}),
		}),
		if state.topics then ui.node("scroll", { key = "log", grow = 1, basis = 0, gap = "md" }, children)
			else ui.node("skeleton", { key = "log", rows = 6 }),
	})
end

local COLORS = { "none", "ocean", "forest", "sunset", "berry", "sand", "night" }

-- The page shows the look it would get while the user picks.
local function look_page(page: Page, kind: string?, spreads: boolean): any
	local look = page.look :: any
	local faces, tints = {}, {}
	for _, animal in animals.order do
		table.insert(faces, ui.node("row", { key = if animal == look.animal then "chosen" else "other-" .. animal }, {
			face(nil, { name = "", animal = animal, color = "" }, {
				key = "animal-" .. animal, size = "lg", title = capital(animal), actions = { click = "pick" },
			}),
		}))
	end
	for _, color in COLORS do
		local picture = PICTURES["scene-" .. color]
		table.insert(tints, ui.node("row", { key = if color == (if look.color == "" then "none" else look.color) then "current-tint" else "other-" .. color }, {
			ui.node("col", { key = "tint-" .. color, gap = "xs", align = "center", title = capital(color), actions = { click = "pick" } }, {
				if picture then ui.node("image", { key = "view", blob = picture, alt = capital(color), w = 76, h = 50 })
					else ui.node("row", { key = "view", align = "center", justify = "center" }, { ui.node("icon", { name = "x", tone = "muted" }) }),
				ui.text({ span(capital(color), "muted") }),
			}),
		}))
	end
	local function part(key: string, title: string, node: any): any
		return ui.node("col", { key = key, gap = "sm" }, { ui.text({ span(title, "muted") }), node })
	end
	local shown: Look = { name = page.path.text, animal = look.animal, color = look.color, opacity = look.opacity, blur = look.blur, speed = look.speed, box = look.box }
	local function slider(key: string, label: string, min: number, max: number, step: number, unit: string): any
		return ui.node("slider", { key = "slide-" .. key, label = label, value = look[key], min = min, max = max, step = step, unit = unit })
	end
	local speeds = {}
	for _, speed in { "still", "slow", "normal", "fast" } do
		table.insert(speeds, ui.node("button", { key = "speed-" .. speed, text = capital(speed), size = "sm", on = speed == look.speed, actions = { click = "pick" } }))
	end
	return ui.node("col", { key = "page", gap = "md" }, {
		ui.node("row", { key = "head", justify = "between", align = "center", gap = "sm" }, {
			ui.node("row", { key = "left", align = "center", gap = "sm", grow = 1, shrink = 1 }, {
				framed(kind, shown, { key = if look.color ~= "" then "bg-" .. look.color else "face", size = "lg" }),
				ui.node("col", { key = "title", grow = 1, shrink = 1, gap = "none" }, {
					one_line({ span(if page.path.text ~= "" then page.path.text else "Customize this agent", "strong") }, true),
					one_line({ span(if spreads then "Shows on all your devices" else "Shows on this device only", "muted") }, true),
				}),
			}),
			ui.node("button", { key = "close", icon = "x", title = "Back to the chat", variant = "quiet", actions = { click = "unguide" } }),
		}),
		ui.node("scroll", { key = "log", grow = 1, basis = 0, gap = "lg" }, {
			part("name", if spreads then "Name. Other agents can write to it by this name." else "Name", ui.node("input", {
				key = "path", text = page.path.text, cursor = units(string.sub(page.path.text, 1, page.path.cursor)), placeholder = capital(look.animal),
			})),
			part("animals", "Animal", ui.node("row", { key = "grid", wrap = true }, faces)),
			part("tints", "Background", ui.node("row", { key = "grid", wrap = true }, tints)),
			if look.color ~= "" then ui.node("col", { key = "shows", gap = "sm" }, {
				slider("opacity", "Opacity", 10, 100, 10, "%"), slider("blur", "Blur", 0, 10, 2, "px"), slider("box", "Bubbles", 0, 100, 10, "%"),
				ui.node("row", { key = "speeds", gap = "xs", align = "center", wrap = true }, { ui.text({ span("Motion", "muted") }), table.unpack(speeds) }),
			}) else ui.node("row", { key = "none" }, {}),
		}),
		ui.node("row", { key = "acts", gap = "sm", justify = "end" }, {
			ui.node("button", { key = "cancel", text = "Cancel", variant = "quiet", actions = { click = "unguide" } }),
			ui.node("button", { key = "save", text = "Save", variant = "primary", actions = { click = "dress" } }),
		}),
	})
end

-- The name of the user, or of another device.
local function name_page(page: Page, devices: { string }): any
	local others: { any } = {}
	if page.device and #devices > 1 then
		for i, name in devices do
			table.insert(others, ui.node("button", { key = "which-" .. i, text = name, size = "sm", on = name == page.device, actions = { click = "names" } }))
		end
	end
	return ui.node("col", { key = "page", gap = "md" }, {
		ui.node("row", { key = "head", justify = "between", align = "center" }, {
			ui.lines({
				ui.text({ span(if page.device then "Rename " .. page.device else "Your name", "title") }),
				ui.text({ span(if page.device then "Only this device calls it that. Its agents keep their names." else "What agents call you when you write to them from this device", "muted") }),
			}),
			ui.node("button", { key = "close", icon = "x", title = "Close", variant = "quiet", actions = { click = "unguide" } }),
		}),
		ui.node("row", { key = "others", gap = "xs", wrap = true }, others),
		ui.node("input", {
			key = "path", text = page.path.text, cursor = units(string.sub(page.path.text, 1, page.path.cursor)), placeholder = if page.device then "server" else "Your name",
		}),
		ui.node("row", { key = "acts", gap = "sm", justify = "end" }, {
			ui.node("button", { key = "cancel", text = "Cancel", variant = "quiet", actions = { click = "unguide" } }),
			ui.node("button", { key = "save", text = "Save", variant = "primary", actions = { click = "dress" } }),
		}),
	})
end

-- A folder to keep out of the mesh.
local function folder_page(page: Page): any
	local children: { any } = {}
	for i, folder in page.folders do
		table.insert(children, box("folder" .. i, ui.node("icon", { name = "folder" }), { span(string.match(folder, "([^/\\]+)[/\\]*$") or folder, "strong") }, folder, {
			ui.node("button", { key = "out-" .. i, text = "Keep out", size = "sm", actions = { click = "out" } }),
		}))
	end
	return ui.node("col", { key = "page", gap = "md" }, {
		ui.node("row", { key = "head", justify = "between", align = "center" }, {
			ui.lines({ ui.text({ span("Keep a folder out", "title") }), ui.text({ span("Agents started in it do not join the mesh", "muted") }) }),
			ui.node("button", { key = "close", icon = "x", title = "Close", variant = "quiet", actions = { click = "unguide" } }),
		}),
		ui.node("row", { key = "acts", gap = "sm", align = "center" }, {
			ui.node("input", {
				key = "path", icon = "folder", grow = 1, text = page.path.text, cursor = units(string.sub(page.path.text, 1, page.path.cursor)), placeholder = "~/code/app",
			}),
			ui.node("button", { key = "out-path", text = "Keep out", actions = { click = "out" } }),
		}),
		ui.node("scroll", { key = "log", grow = 1, basis = 0, gap = "sm" }, children),
	})
end

local function picked(page: Page, text: string): number?
	for i, one in page.picked or {} do
		if one.text == text then
			return i
		end
	end
	return nil
end

type Choice = { key: string, text: string, clone: boolean, title: string, detail: string, about: string }
type Shelf = { key: string, title: string, icon: string, open: boolean, items: { Choice } }

local function short_name(text: string): string
	return string.match(text, "([^/\\:]+)[/\\]*$") or text
end

-- What matches the search: the folders of the device, then what is on GitHub by owner, the last
-- changed first. Keys carry the place in the whole list.
local function shelves(page: Page): { Shelf }
	local found: { Shelf }, by_key = {}, {} :: { [string]: Shelf }
	local wanted = string.lower(string.match(page.path.text, "^%s*(.-)%s*$") or "")
	local function add(title: string, icon: string, item: Choice)
		if wanted ~= "" and not string.find(string.lower(item.title .. " " .. item.text), wanted, 1, true) then
			return
		end
		local key = "s" .. group_key(title)
		local shelf = by_key[key]
		if not shelf then
			shelf = { key = key, title = title, icon = icon, open = false, items = {} }
			by_key[key] = shelf
			table.insert(found, shelf)
		end
		table.insert(shelf.items, item)
	end
	local here = "On " .. (page.device or "")
	local folders: { [string]: boolean } = {}
	for i, place in if page.places then page.places.folders else {} do
		folders[place.folder] = true
		add(here, "monitor", { key = "repo" .. i, text = place.folder, clone = false, title = if place.repo ~= "" then place.repo else short_name(place.folder), detail = place.branch, about = place.folder })
	end
	-- Folders open in Tern, which can be anywhere on this device.
	for i, folder in if page.device == "this device" then page.folders else {} do
		if not folders[folder] then
			add(here, "monitor", { key = "pane" .. i, text = folder, clone = false, title = short_name(folder), detail = "", about = folder })
		end
	end
	for i, name in if page.places then page.places.github else {} do
		add(string.match(name, "^[^/]+") or name, "git-branch", { key = "hub" .. i, text = name, clone = true, title = short_name(name), detail = "", about = "" })
	end
	-- Open are the folders and the owner worked on last; in a search, all.
	local owners = 0
	for _, shelf in found do
		owners += if shelf.title == here then 0 else 1
		local own = if page.folds then page.folds[shelf.key] else nil
		shelf.open = wanted ~= "" or (if own ~= nil then own else owners <= 1)
	end
	return found
end

-- A folder in that one, with the sign that the path uses.
local function inside(path: string, name: string): string
	local sign = if string.find(path, "\\", 1, true) or string.match(path, "^%a:") then "\\" else "/"
	return (if string.sub(path, -1) == sign then path else path .. sign) .. name
end

-- Looks through the folders of the device, to pick any of them.
local function browser(page: Page): any
	local seen = page.browse
	local rows: { any } = {}
	if not seen or page.browsing then
		table.insert(rows, ui.node("skeleton", { key = "wait", rows = 3 }))
	else
		local roots: { any } = {}
		for i, root in seen.roots do
			table.insert(roots, ui.node("button", {
				key = "root-" .. i, size = "sm", variant = "quiet", icon = if i == 1 then "user" else "monitor", on = root == seen.path,
				text = if i == 1 then "Home" else root, title = root, actions = { click = "root" },
			}))
		end
		local chosen = picked(page, seen.path) ~= nil
		table.insert(rows, ui.node("row", { key = "at", align = "center", gap = "sm" }, {
			ui.node("button", { key = "up", icon = "arrow-up", size = "sm", variant = "quiet", title = "The folder above", disabled = if seen.parent == "" then "This is the top" else nil, actions = { click = "up" } }),
			ui.node("col", { key = "where", grow = 1, shrink = 1 }, { one_line({ span(seen.path, "muted") }, true) }),
			ui.node("button", {
				key = "usedir", size = "sm", icon = if chosen then "check" else "plus", variant = if chosen then "default" else "primary",
				text = if chosen then "Picked" else "Pick this folder", title = seen.path, disabled = if seen.error ~= "" then seen.error else nil, actions = { click = "usedir" },
			}),
		}))
		if #roots > 1 then
			table.insert(rows, ui.node("row", { key = "roots", gap = "xs", wrap = true }, roots))
		end
		if seen.error ~= "" then
			table.insert(rows, ui.text({ span(seen.error, "warning") }))
		elseif #seen.folders == 0 then
			table.insert(rows, ui.text({ span("No folders in here", "dim") }))
		end
		for i, folder in seen.folders do
			local at = picked(page, inside(seen.path, folder.name)) ~= nil
			-- No mark at its right end: the edge of the list, where its bar is, takes no clicks.
			table.insert(rows, ui.node("row", { key = "dir-" .. i, align = "center", gap = "md", actions = { click = "into" } }, {
				ui.node("icon", { name = if at then "check" elseif folder.git then "git-branch" else "folder", tone = if at then "accent" else "muted" }),
				ui.node("col", { key = "name", grow = 1, shrink = 1 }, { one_line({ span(folder.name, if folder.git then "strong" else nil), span("  ›", "dim") }, true) }),
			}))
		end
		if seen.more > 0 then
			table.insert(rows, ui.text({ span(seen.more .. " more. Type the path of one above and press Enter.", "dim") }))
		end
	end
	local open = if page.folds and page.folds.browse ~= nil then page.folds.browse else true
	return ui.node("section", { key = "browse", collapsible = true, collapsed = not open, head = { span("Any folder"), span(if seen and seen.path ~= "" then "  " .. short_name(seen.path) else "", "dim") } }, rows)
end

-- Asks the device for the folders in that one. "" is its home folder. A device on an older
-- mesh, or one that went away, never answers: then the page says so and can be used again.
function browse_to(state: State, page: Page, path: string)
	local n = (page.ask_n or 0) + 1
	page.browsing, page.asked, page.ask_n = true, path, n
	tell(state, { browse = { device = page.device, path = path } })
	tern.timer(12000, function()
		if state.page == page and page.browsing and page.ask_n == n then
			local before = page.browse
			page.browsing = false
			page.browse = {
				device = page.device or "", path = path, parent = if before then before.parent else "", folders = if before then before.folders else {},
				more = 0, roots = if before then before.roots else {}, error = "No answer from " .. (page.device or "that device") .. ". It may need a newer mesh",
			}
			state.redraw()
		end
	end)
end

-- What the buttons and rows of the page for a new agent do.
local NEW_ACTS = { where = true, toggle = true, begin = true, command = true, unpick = true, into = true, up = true, root = true, usedir = true }

local SIGN_IN = "gh auth login"

-- What the user has to run on the picked device before agents can start there.
local function first_do(page: Page, places: Places): { icon: string, title: string, text: string, command: string }
	local here = page.device == "this device"
	local name = if here then "This device" else page.device or ""
	if not places.there then
		return { icon = "monitor", title = name .. " does not answer", text = "Open the Agents panel there, or run this on it. It needs mesh 0.10 or later.", command = "mesh keep" }
	elseif not places.allowed then
		return { icon = "lock", title = "Allow " .. name .. " to start agents", text = "Run this once in a terminal on " .. name .. ". Your approved devices can then start agents there.", command = "mesh starts on" }
	end
	return { icon = "plug", title = "Connect a program first", text = "Run this " .. (if here then "in a terminal" else "on " .. name) .. ". It adds the mesh to omp and Claude Code.", command = "rinci-mesh" }
end

-- Where a new agent runs, and with which repositories.
local function start_page(page: Page, devices: { string }): any
	local places = page.places
	local children: { any } = {}
	local where: { any } = {}
	if #devices > 0 then
		for i, name in table.move(devices, 1, #devices, 2, { "this device" }) do
			table.insert(where, ui.node("button", {
				key = "where-" .. i, text = if i == 1 then "This device" else name, icon = "monitor", on = name == page.device, actions = { click = "where" },
			}))
		end
	end
	local todo = if places and not can_start(places) then first_do(page, places) else nil
	if not places then
		table.insert(children, ui.node("skeleton", { key = "wait", rows = 5 }))
	elseif not todo then
		local all = shelves(page)
		local cloned = false
		local searching = string.find(page.path.text, "%S") ~= nil
		local shown_browser = false
		local function add_browser()
			if not shown_browser and not searching then
				shown_browser = true
				table.insert(children, browser(page))
			end
		end
		-- Before what is on GitHub: the folders of the device go together.
		if not all[1] or all[1].icon ~= "monitor" then
			add_browser()
		end
		for _, shelf in all do
			local rows: { any } = {}
			for _, one in shelf.items do
				if one.clone and not cloned then
					cloned = true
					table.insert(children, ui.text({ span("On GitHub, cloned to ~/code when you start", "dim") }))
				end
				local at = picked(page, one.text)
				local title = { span(one.title, "strong"), span(if one.detail ~= "" then "  " .. one.detail else "", "muted") }
				table.insert(rows, ui.node("row", { key = (if at then "chosen-" else "choice-") .. one.key, align = "center", gap = "md", actions = { click = "toggle" } }, {
					ui.node("icon", { name = if at then "check" elseif one.clone then "download" else "folder", tone = if at then "accent" else "muted" }),
					ui.node("col", { key = "about", grow = 1, shrink = 1, gap = "none" }, if one.about ~= "" then { one_line(title, true), one_line({ span(one.about, "muted") }, true) } else { one_line(title, true) }),
				}))
			end
			table.insert(children, ui.node("section", {
				key = shelf.key, collapsible = true, collapsed = not shelf.open, head = { span(shelf.title), span("  " .. #shelf.items, "dim") },
			}, rows))
			if shelf.icon == "monitor" then
				add_browser()
			end
		end
		add_browser()
		if #all == 0 and searching then
			table.insert(children, ui.text({ span("Nothing here by that name. For another repository, type owner/name or its address and press Enter.", "muted") }))
		end
		if places.git == "" then
			table.insert(children, ui.node("row", { key = "signin", gap = "sm", align = "center", wrap = true }, {
				ui.text({ span("For your private repositories, sign in to GitHub " .. (if page.device == "this device" then "here" else "on " .. page.device) .. ". It needs the GitHub CLI.", "muted") }),
				ui.node("button", { key = "command", icon = "copy", text = SIGN_IN, size = "sm", title = "Copy the command", actions = { click = "command" } }),
			}))
		end
	end
	local ready = can_start(places)
	local bar: { any } = {}
	for i, program in if places and ready then places.programs else {} do
		table.insert(bar, ui.node("button", {
			key = "program-" .. i, text = if program.detail ~= "" then program.label .. ", " .. program.detail else program.label, variant = if i == 1 then "primary" else "default",
			busy = page.busy == true, disabled = if #(page.picked or {}) == 0 then "Pick a folder first" else nil, actions = { click = "begin" },
		}))
	end
	-- Here too, since the list can be folded or searched.
	local picks: { any } = {}
	for i, one in if ready then page.picked or {} else {} do
		if i <= 2 then
			table.insert(picks, ui.text({ span(if i == 1 then "Works in" else "with", "muted") }))
		end
		table.insert(picks, ui.node("button", { key = "unpick-" .. i, text = short_name(one.text), icon = "x", size = "sm", title = "Leave out " .. one.text, actions = { click = "unpick" } }))
	end
	return ui.node("col", { key = "page", gap = "md" }, given(
		ui.node("row", { key = "head", justify = "between", align = "center" }, {
			ui.lines({
				ui.text({ span(if page.session then "Continue “" .. page.session.title .. "”" else "New agent", "title") }),
				ui.text({ span(if todo then "Pick where it runs" else "Pick one or more folders or repositories, then the program", "muted") }),
			}),
			ui.node("button", { key = "close", icon = "x", title = "Close", variant = "quiet", actions = { click = "unguide" } }),
		}),
		ui.node("row", { key = "where", gap = "xs", wrap = true }, where),
		if ready then ui.node("input", {
			key = "path", icon = "search", text = page.path.text, cursor = units(string.sub(page.path.text, 1, page.path.cursor)),
			placeholder = "Search, or owner/name, an address, the path of a folder",
		}) else ui.node("row", { key = "none" }, {}),
		if todo then nothing(todo.icon, todo.title, todo.text, {
			ui.node("button", { key = "command", icon = "copy", text = todo.command, title = "Copy the command", actions = { click = "command" } }),
			ui.text({ span("This page goes on by itself once it is done.", "dim") }),
		}) else ui.node("scroll", { key = "log", grow = 1, basis = 0, gap = "sm" }, children),
		if #picks > 0 then ui.node("row", { key = "picks", gap = "sm", align = "center", wrap = true }, picks) else nil,
		ui.node("row", { key = "acts", gap = "sm", wrap = true }, bar)
	))
end

-- What the menu can do with a command of the mesh. Those with `tab` need a person at
-- a terminal, so that no agent can do them, or show a secret.
type Task = { title: string, about: string, icon: string, button: string, command: { string }, tab: boolean?, at_once: boolean? }
local TASKS: { [string]: Task } = {
	doctor = { title = "Check the mesh", about = "What works on this device, and what to fix", icon = "list-checks", button = "Check again", command = { "doctor" }, at_once = true },
	setup = { title = "Connect programs", about = "Adds the mesh to omp, Claude Code and Tern on this device. Agents that are open join after a restart.", icon = "plug", button = "Connect", command = { "setup" } },
	update = { title = "Update the mesh", about = "Installs the newest mesh from npm, in a terminal, and connects omp, Claude Code and Tern to it again. Open agents and this panel use it once reopened.", icon = "arrow-up", button = "Update", command = { "update" }, tab = true },
	chatsoff = { title = "Keep chats on this device", about = "Your other devices no longer read the chats here, switch models or share sessions.", icon = "eye-off", button = "Keep them here", command = { "chats", "off" } },
	chatson = { title = "Open chats to my devices", about = "The devices approved here can then read the chats of agents here, switch their model and share their sessions.", icon = "eye", button = "Open a terminal", command = { "chats", "on" }, tab = true },
	invite = { title = "Invite a device", about = "Shows the invite of this room and what to do with it on the other device. Whoever has the invite can join, so give it to nobody else.", icon = "link", button = "Show the invite", command = { "invite" }, tab = true },
	trust = { title = "Approve devices", about = "Compare the fingerprint with the one the other device shows. Do this on both devices.", icon = "check", button = "Review in a terminal", command = { "trust" }, tab = true },
	join = { title = "Join another room", about = "Asks for the name of the room and its invite, from the device that runs it.", icon = "globe", button = "Enter an invite", command = { "join" }, tab = true },
	create = { title = "Create a room", about = "Runs a room on this device, which your other devices reach through a tunnel. It is there for as long as its tab is open.", icon = "plus", button = "Create", command = { "relay", "home", "--tunnel" }, tab = true },
}

local function task_page(state: State, page: Page, mesh: Mesh?): any
	local task = TASKS[page.task or "doctor"]
	local lines: { any } = {}
	if page.task == "trust" and mesh then
		local seen = {}
		for _, agent in mesh.agents do
			if not agent.approved and not seen[agent.fingerprint] then
				seen[agent.fingerprint] = true
				table.insert(lines, box("device" .. #lines, ui.node("icon", { name = "monitor", tone = "warning" }), { span("A device waits", "strong") }, agent.fingerprint, {}))
			end
		end
		if #lines == 0 then
			table.insert(lines, ui.text({ span("No device waits for approval now.", "muted") }))
		end
	end
	for i, line in page.said or {} do
		local mark, text = string.match(line, "^(%S+)%s+(.*)$")
		local known = mark == "ok" or mark == "FIX" or mark == "-"
		if known and page.task == "doctor" then
			table.insert(lines, ui.node("row", { key = "line" .. i, align = "start", gap = "sm" }, {
				ui.node("icon", { name = if mark == "ok" then "check" elseif mark == "FIX" then "warn" else "minus", tone = if mark == "ok" then "success" elseif mark == "FIX" then "warning" else "muted" }),
				ui.node("text", { key = "text", spans = { span(text or "", if mark == "-" then "muted" else nil) }, shrink = 1 }),
			}))
		elseif string.find(line, "%S") then
			table.insert(lines, ui.node("text", { key = "line" .. i, spans = { span(line, if page.failed then "warning" else "muted") } }))
		end
	end
	if page.busy and not page.said then
		table.insert(lines, ui.node("skeleton", { key = "wait", rows = 4 }))
	end
	return ui.node("col", { key = "page", gap = "md" }, given(
		ui.node("row", { key = "head", justify = "between", align = "start", gap = "md" }, {
			ui.node("col", { key = "title", grow = 1, shrink = 1, gap = "xs" }, { ui.text({ span(task.title, "title") }), ui.text({ span(task.about, "muted") }) }),
			ui.node("button", { key = "close", icon = "x", title = "Close", variant = "quiet", actions = { click = "unguide" } }),
		}),
		if #lines > 0 then ui.node("scroll", { key = "log", grow = 1, basis = 0, gap = "sm" }, lines) else nil,
		ui.node("row", { key = "acts", gap = "sm", justify = "end" }, {
			ui.node("button", { key = "cancel", text = if page.said then "Done" else "Cancel", variant = "quiet", actions = { click = "unguide" } }),
			ui.node("button", { key = "run", text = task.button, variant = "primary", busy = page.busy, actions = { click = "run-task" } }),
		})
	))
end

-- What the agent asks for, in full: the user allows exactly this.
local function spawn_box(agent: Agent, spawn: Spawn, starting: boolean): any
	local function fact(key: string, icon: string, text: string): any
		return ui.node("row", { key = key, align = "center", gap = "xs" }, { ui.node("icon", { name = icon, tone = "muted" }), ui.text({ span(text, "muted") }) })
	end
	return ui.node("col", { key = "spawn", gap = "md" }, {
		ui.node("row", { key = "top", align = "center", gap = "md" }, {
			framed(agent.kind, agent.look, { key = "face", size = "md" }),
			ui.node("col", { key = "about", grow = 1, shrink = 1, gap = "none" }, {
				one_line({ span("Start " .. spawn.name .. "?", "strong") }, true),
				one_line({ span(speaker(agent, agent.kind or "") .. " wants help with this task", "muted") }, true),
			}),
		}),
		ui.node("scroll", { key = "task", max = { h = "9lines" } }, { ui.text({ span(spawn.task) }) }),
		ui.node("row", { key = "end", align = "center", justify = "between", gap = "md", wrap = true }, {
			ui.node("row", { key = "facts", align = "center", gap = "md", wrap = true }, {
				fact("folder", "folder", spawn.folder),
				if spawn.model ~= "" then fact("model", "sparkle", string.match(spawn.model, "([^/]+)$") or spawn.model) else nil,
			}),
			ui.node("row", { key = "acts", gap = "sm" }, {
				ui.node("button", { key = "deny", text = "Deny", actions = { click = "deny" } }),
				ui.node("button", { key = "allow", text = "Allow", variant = "primary", busy = starting, actions = { click = "allow" } }),
			}),
		}),
	})
end

-- What the agent waits for, with the answers this panel may give. Its own tab answers a question, and also
-- an approval this panel may not: one of another device, or one that only omp itself may answer.
local function wait_box(agent: Agent, wait: Wait, more: number): any
	local approval = wait.kind == "approval"
	local acts: { any } = {}
	if agent.pane and agent.pane ~= "" then
		table.insert(acts, ui.node("button", { key = "tab", text = "Go to its tab", icon = "terminal", variant = "quiet", actions = { click = "tab" } }))
	end
	for _, answer in if approval and wait.answers then wait.answers else {} do
		table.insert(acts, ui.node("button", {
			key = "wait-" .. answer, text = if answer == "once" then "Allow" elseif answer == "session" then "Allow for this session" else "Deny",
			variant = if answer == "once" then "primary" else nil, actions = { click = "wait-" .. answer },
		}))
	end
	local where = if agent.device == "this device" then "its tab" else "its tab on " .. agent.device
	local options = if not approval and wait.options then wait.options else {}
	local here = answers_here(agent)
	local about = if approval and wait.answers then "Here, or in " .. where elseif approval then "Allow or deny it in " .. where
		elseif here and #options > 0 then "Pick one, or type another answer below and press Enter"
		elseif here then "Type your answer in the field below and press Enter" else "Answer it in " .. where
	-- What it offers: a button each where a click answers it, else only to read.
	local choices: { any } = {}
	for n, option in options do
		table.insert(choices, if here then ui.node("button", { key = "pick-" .. n, text = option, actions = { click = "pick-" .. n } })
			else ui.node("text", { key = "pick-" .. n, spans = { span("• " .. option, "muted") }, wrap = "word" }))
	end
	return ui.node("col", { key = "wait", gap = "sm" }, given(
		ui.node("row", { key = "top", align = "center", gap = "sm" }, {
			ui.node("icon", { name = if approval then "lock" else "help", tone = "warning" }),
			one_line({ span(if approval then "Allow this tool call?" else "It asks you", "strong"), span(if more > 0 then "  +" .. more .. " more" else "", "dim") }, true),
		}),
		if wait.text ~= "" then ui.node("scroll", { key = "text", max = { h = "6lines" } }, { ui.text({ span(wait.text, if approval then "code" else nil) }) }) else nil,
		if #choices > 0 then ui.node("row", { key = "choices-" .. key_of(wait.id), gap = "sm", wrap = true }, choices) else nil,
		ui.node("row", { key = "end", align = "center", justify = "between", gap = "md", wrap = true }, {
			one_line({ span(about, "muted") }, true),
			-- Its key names what the buttons answer.
			ui.node("row", { key = "acts-" .. key_of(wait.id), gap = "sm" }, acts),
		})
	))
end

-- Nothing of a session leaves this device before the user says so here.
local function ask_page(ask: Ask): any
	local name = string.gsub(ask.who, "%-%x%x%x%x$", "")
	local children: { any } = {
		ui.lines({
			ui.text({ span("Let " .. string.upper(string.sub(name, 1, 1)) .. string.sub(name, 2) .. " read a session?", "title") }),
			ui.text({ span("This agent on " .. ask.device .. " asks for one that is saved here.", "muted") }),
		}),
		box("session", ui.node("icon", { name = "history", tone = "muted" }), { span(ask.title, "strong") }, ask.folder, {}),
	}
	if ask.kept then
		table.insert(children, ui.node("row", { key = "kept", gap = "sm", align = "center" }, {
			ui.node("icon", { name = "warn", tone = "warning" }),
			ui.node("text", { key = "why", grow = 1, shrink = 1, spans = { span("You keep this folder out of the mesh. If you allow it, " .. ask.device .. " gets what was said there.", "warning") } }),
		}))
	end
	table.insert(children, ui.node("row", { key = "acts", gap = "sm", justify = "end" }, {
		ui.node("button", { key = "refuse", text = "Deny", actions = { click = "refuse" } }),
		ui.node("button", { key = "let", text = "Allow", variant = "primary", actions = { click = "let" } }),
	}))
	return ui.node("col", { key = "page", gap = "md" }, children)
end

-- The question to answer next. It waits while another window is open, so that no click lands on it by chance.
local function ask_of(state: State): Ask?
	local asks = if state.mesh then state.mesh.asks else nil
	return if asks and not state.page and not state.guide and not state.share then asks[1] else nil
end

-- What stands over the chat, as a window of its own, if anything does.
local function page_over(state: State, mesh: Mesh): any?
	local agent = agent_of(state)
	local ask = ask_of(state)
	if ask then
		return ask_page(ask)
	elseif state.page and state.page.look then
		return look_page(state.page, if state.last then state.last.kind else nil, state.last ~= nil and state.last.dressable == true)
	elseif state.page and state.page.act == "me" then
		return name_page(state.page, mesh.devices)
	elseif state.page and state.page.task then
		return task_page(state, state.page, mesh)
	elseif state.page and state.page.act == "new" then
		return start_page(state.page, mesh.devices)
	elseif state.page then
		return folder_page(state.page)
	elseif state.guide then
		return guide(state)
	elseif state.share and agent and state.detail then
		return share_page(state, mesh, state.detail, agent)
	end
	return nil
end

local function pane(state: State, mesh: Mesh): any
	local session = session_of(state)
	local agent = agent_of(state)
	local online = agent ~= nil
	if not agent and not session and state.last and state.last.id == state.open then
		agent = state.last
	end
	local prefix = "main.split.chat"
	local children: { any }
	if agent then
		local working = online and agent.state == "working"
		local task = agent.task or ""
		children = {
			head(state, named(agent) or (if task ~= "" then task else speaker(agent, agent.kind or "")),
				(if not online then "Offline" elseif working then "Working" elseif agent.state == "idle" then "Ready" else "Online") .. " · "
					.. (if named(agent) and task ~= "" then task .. " · " else "") .. about(agent) .. (if state.detail and state.detail.sharedWith then " · shared" else ""),
				agent_marks(state, agent, online), agent),
			log(state, agent.kind or "Agent", working, agent, prefix),
		}
		local list = tasks(if online then state.detail else nil)
		if list then
			table.insert(children, 3, list)
		end
		local subs = subagents_box(state, agent, prefix)
		if subs then
			table.insert(children, 2, subs)
		end
		if online and agent.spawn then
			table.insert(children, spawn_box(agent, agent.spawn, state.starting ~= nil))
		end
		local waiting = if online then need(agent) else nil
		if waiting then
			table.insert(children, wait_box(agent, waiting, #(agent.waits :: { Wait }) - 1))
		end
		local older = if online then outdated(state, agent) else nil
		if older then
			table.insert(children, older)
		end
		table.insert(children, composer(state, agent, online))
		-- While the user picks another look, it shows here.
		local picked = if state.page then state.page.look :: any else nil
		table.insert(children, scene(if picked and picked.to == agent.id then picked else agent.look))
	elseif session then
		children = {
			head(state, session.title, program_name(session.program) .. " in " .. place(session.folder, session.device), ui.badge("Shared", "muted")),
			log(state, session.program, false, nil, prefix),
			copy_bar(session),
		}
	else
		children = { nothing("sparkle", "No agent is online", "Start one here, or open omp or Claude Code on any of your devices.", {
			ui.node("button", { key = "new", icon = "plus", text = "New agent", variant = "primary", actions = { click = "new" } }),
			ui.node("button", { key = "invite", text = "Invite a device", actions = { click = "invite" } }),
			ui.node("button", { key = "guide", text = "How to…", variant = "quiet", actions = { click = "guide" } }),
		}) }
	end
	return ui.node("col", { key = "chat", grow = 1, gap = "md" }, children)
end

-- Closes the page. On a narrow screen one about an agent goes back to its chat, another to the list.
local function leave(state: State)
	state.away = not (state.page and state.page.look)
	state.page, state.guide = nil, false
end

-- Saves the page for a look, or for the user's own name.
local function dress(state: State)
	local page = state.page
	if page and page.act == "me" then
		if not page.device then
			tell(state, { user = page.path.text })
		elseif string.find(page.path.text, "%w") then
			tell(state, { rename = { from = page.device, to = page.path.text } })
		end
		leave(state)
	elseif page and page.look then
		local look = page.look
		tell(state, { set = { to = look.to, session = "", look = { name = page.path.text, animal = look.animal, color = look.color, opacity = look.opacity, blur = look.blur, speed = look.speed, box = look.box } } })
		leave(state)
	end
end

local function focus(state: State, cx: any)
	local agent = agent_of(state)
	if agent and not state.guide and not state.page and not state.share and not ask_of(state) then
		cx:frame({ { "focus", "main.split.chat.composer.draft-" .. key_of(agent.id) } })
	end
end

-- Opens a tab on this computer. The window's half of a plugin could too, but it
-- does not run on every phone, nor in a browser.
local function new_tab(cx: any, act: string, command: { string }, folder: string)
	local argv = { "tern", "new", "tab", "--json", "--cwd", folder, "--" }
	table.move(command, 1, #command, #argv + 1, argv)
	-- The pane says which window: that of the panel.
	local ok = pcall(function()
		local env = { TERN_PANE = tostring(cx.pane) }
		tern.process.run(argv, { timeout_ms = 10000, env = env }, function(result)
			if result.status == 0 then
				cx:toast("success", "Opened in a new tab")
				local good, made = pcall(tern.json.decode, result.stdout)
				if good and made.block then
					tern.process.run({ "tern", "focus", string.format("%d", made.block) }, { timeout_ms = 10000, env = env }, function() end)
				end
			else
				cx:toast("error", "Mesh", (string.gsub(result.stderr, "%s+$", "")))
			end
		end)
	end)
	if not ok then
		-- No `tern` command here, as on a Mac: window.luau does it.
		cx:open("rinci-mesh:" .. act)
	end
end

local HOME = tern.getenv("HOME") or tern.getenv("USERPROFILE") or tern.plugin.dir
local IMAGES = (tern.getenv("MESH_HOME") or HOME .. "/.rinci-mesh") .. "/images/"

local function prompt_of(session: Session): string
	return "Read the shared session " .. session.id .. " with mesh_sessions and continue its work."
end

-- Opens the agent the user allowed, with the program and profile of the one that asked. Its task comes from that one.
local function start_asked(state: State, cx: any, id: string)
	local asked = state.starting
	if not asked or asked.id ~= id then
		return
	end
	local argv = table.clone(BUN)
	table.insert(argv, "agents")
	tern.process.run(argv, { timeout_ms = 10000 }, function(result)
		local good, programs = pcall(tern.json.decode, result.stdout)
		local program: Program? = nil
		local wanted = if asked.program == "claude-code" then "claude" else "omp"
		for _, found in if good then programs else {} do
			local alike = found.program == wanted and (wanted ~= "omp" or found.detail == (if asked.profile ~= "" then "profile " .. asked.profile else ""))
			program = if alike then found else program or found
		end
		if not program then
			cx:toast("error", "Mesh", "No omp or Claude Code with the mesh on this computer")
			return
		end
		local command = table.clone(BUN)
		table.move({ "start", "--as=" .. asked.name, "--", program.program }, 1, 4, #command + 1, command)
		table.move(program.args, 1, #program.args, #command + 1, command)
		if program.program == "omp" and asked.program == "omp" and asked.model ~= "" then
			table.move({ "--model", asked.model }, 1, 2, #command + 1, command)
		end
		if program.program == "claude" then
			-- Nothing wakes it, so it has to look for its task.
			table.insert(command, "Another agent sends you a task over the mesh in a moment. Read it with mesh_inbox, and do it.")
		end
		new_tab(cx, "new", command, asked.folder)
	end)
end

-- Asks a device what an agent can start in there.
local function look_at(state: State, page: Page, device: string)
	page.device, page.places, page.picked, page.busy, page.folds, page.browse = device, nil, {}, false, nil, nil
	tell(state, { places = device })
	browse_to(state, page, "")
	tern.timer(12000, function()
		if state.page == page and page.device == device and not page.places then
			page.places = { device = device, there = false, allowed = false, programs = {}, folders = {}, git = "", github = {} }
			check_again(state, page)
			state.redraw()
		end
	end)
end

-- Takes it, or leaves it out if it was taken.
local function pick(page: Page, text: string, clone: boolean)
	local at = picked(page, text)
	if at and page.picked then
		table.remove(page.picked, at)
	elseif page.picked then
		table.insert(page.picked, { text = text, clone = clone })
	end
end

-- Enter in the search: takes the only match. An address, or a folder on this device, needs no match.
local function pick_typed(page: Page)
	local text = string.match(page.path.text, "^%s*(.-)%s*$") or ""
	local found = shelves(page)
	if text ~= "" and #found == 1 and #found[1].items == 1 then
		local only = found[1].items[1]
		if not picked(page, only.text) then
			pick(page, only.text, only.clone)
		end
		page.path.text, page.path.cursor = "", 0
		return
	elseif not string.find(text, "[/\\~]") then
		return
	end
	local rest = string.match(text, "^~(.*)$")
	if rest and (rest == "" or string.match(rest, "^[/\\]")) then
		-- The home folder of that device, which it said where to look first.
		local home = if page.device == "this device" then HOME elseif page.browse then page.browse.roots[1] else nil
		if home then
			text = home .. rest
		end
	end
	local folder = string.match(text, "^/") or string.match(text, "^%a:[/\\]")
	if text ~= "" and page.picked and not picked(page, text) then
		table.insert(page.picked, { text = text, clone = folder == nil })
	end
	page.path.text, page.path.cursor = "", 0
end

local function begin(state: State, page: Page, id: string)
	local program = if page.places then page.places.programs[tonumber(string.match(id, "program%-(%d+)$")) or 0] else nil
	if not program or page.busy or #(page.picked or {}) == 0 then
		return
	end
	local repos = {}
	for i, one in page.picked or {} do
		repos[i] = if one.clone then { clone = one.text } else { folder = one.text }
	end
	page.busy = true
	tell(state, { begin = {
		device = page.device, program = program.id, session = if page.session then page.session.id else nil,
		repos = repos,
	} })
end

local function open_page(state: State, cx: any, act: string, session: Session?, device: string?)
	local folders, seen = {}, {}
	for _, info in tern.pane.list() do
		local folder = info.cwd
		if folder and folder ~= "" and not seen[folder] then
			seen[folder] = true
			table.insert(folders, folder)
		end
	end
	table.sort(folders)
	local page: Page = { act = act, session = session, folders = folders, path = { text = "", cursor = 0, past = {}, typing = false } }
	state.page, state.guide, state.away = page, false, false
	if act == "new" then
		look_at(state, page, device or "this device")
	end
end

-- Does what the page is for: in a tab, or here with what it says on the page.
local function run_task(state: State, page: Page, cx: any)
	local task = TASKS[page.task or ""]
	if not task or page.busy then
		return
	end
	local argv = table.clone(BUN)
	table.move(task.command, 1, #task.command, #argv + 1, argv)
	if task.tab then
		table.insert(argv, "--pause")
		new_tab(cx, page.task or "", argv, HOME)
		state.page = nil
		return
	end
	page.busy, page.said = true, nil
	local ok = pcall(tern.process.run, argv, { timeout_ms = 180000 }, function(result)
		page.busy, page.failed = false, result.status ~= 0
		page.said = string.split(string.gsub(string.gsub(result.stdout .. (if result.status ~= 0 then "\n" .. result.stderr else ""), "\27%[[%d;]*m", ""), "%s+$", ""), "\n")
		cx:render()
	end)
	if not ok then
		page.busy, page.failed, page.said = false, true, { "It could not be started here." }
	end
end

-- Brings in the agents the user picked, once there is a copy of the open chat for them to read.
local function add(state: State, cx: any)
	local agent = agent_of(state)
	local copy = if state.mesh and state.detail and agent then copy_of(state.mesh, state.detail, agent.device) else nil
	if not state.mesh or not agent or not copy or next(state.adding) == nil then
		return
	end
	local adding = state.adding
	state.adding = {}
	for _, other in state.mesh.agents do
		if adding[other.id] and other.approved then
			post(state, other, join_prompt(copy, agent), true)
		end
	end
	if adding.new then
		open_page(state, cx, "new", copy)
	end
end

-- A button of the page: "out-3" is the third folder.
local function use_folder(state: State, page: Page, cx: any, id: string)
	local row = string.match(id, "%-(%w+)$")
	local folder = if row == "path" then string.match(page.path.text, "^%s*(.-)%s*$") else page.folders[tonumber(row) or 0]
	if not folder or folder == "" then
		cx:toast("info", "Mesh", "Write the path of a folder first")
		return
	end
	local rest = string.match(folder, "^~(.*)$")
	if rest and (rest == "" or string.match(rest, "^[/\\]")) then
		folder = HOME .. rest
	end
	if not (string.match(folder, "^/") or string.match(folder, "^%a:[/\\]") or string.match(folder, "^\\\\")) or not tern.fs.exists(folder) then
		cx:toast("error", "Mesh", "No such folder on this computer: " .. folder)
		return
	end
		local argv = table.clone(BUN)
		table.move({ "exclude", "--", folder }, 1, 3, #argv + 1, argv)
		tern.process.run(argv, { timeout_ms = 10000 }, function(result)
			local ok = result.status == 0
			cx:toast(if ok then "success" else "error", "Mesh", (string.gsub(if ok then result.stdout else result.stderr, "%s+$", "")))
		end)
	state.page, state.away = nil, true
end

tern.block.define("panel", {
	font = "sans",
	features = { "edit", "undo" },
	init = function(cx, _args, saved): State
		local state: State = {
			setup = false, guide = false, by = if saved and saved.by then saved.by else "repo", folded = if saved and saved.folded then saved.folded else {},
			slim = saved ~= nil and saved.slim == true,
			 sent = {}, adding = {}, gone = 0, count = 0, drafts = {}, away = true, chosen = false, opened = os.time(), asked = os.time(), told = {},
			redraw = function()
				if running(cx.pane) then
					cx:render()
				end
			end, add = function() end, start = function() end, launch = function() end, picture = function() end }
		state.picture = function(name)
			if not PICTURES[name] then
				local good, bytes = pcall(tern.fs.read, IMAGES .. name)
				PICTURES[name] = if good then cx:blob(bytes, "image/webp") else nil
			end
			return PICTURES[name]
		end
		state.launch = function(command, folder)
			new_tab(cx, "new", command, if folder ~= "" then folder else HOME)
		end
		state.start = function(id)
			start_asked(state, cx, id)
		end
		state.add = function()
			add(state, cx)
		end
		for _, animal in animals.order do
			PICTURES[animal] = cx:blob(animals.svg(animal), "image/svg+xml")
		end
		for name, drawn in scenes do
			PICTURES["scene-" .. name] = cx:blob(drawn, "image/svg+xml")
		end
		connect(state, cx)
		-- "2 min" grows also when nothing else changes.
		local function tick()
			if running(cx.pane) then
				settle(state)
				cx:render()
				tern.timer(30000, tick)
			end
		end
		tern.timer(30000, tick)
		return state
	end,
	save = function(state: State)
		return { by = state.by, folded = state.folded, slim = state.slim }
	end,
	title = function(state: State)
		local working, subs, needs = 0, 0, 0
		for _, agent in if state.mesh then state.mesh.agents else {} do
			working += if agent.approved and agent.state == "working" then 1 else 0
			subs += if agent.approved then subs_at_work(agent) else 0
			needs += if need(agent) then 1 else 0
		end
		local title = (if needs > 0 then "Agents · " .. needs .. (if needs == 1 then " needs you" else " need you") else "Agents")
			.. (if working > 0 then " · " .. working .. " working" else "")
		return if subs > 0 then title .. " · " .. subs .. (if subs == 1 then " subagent" else " subagents") else title
	end,
	key = function(state: State, key, cx: any): boolean
		if key.name == "v" and (key.ctrl or key.meta) and not (key.alt or key.shift) then
			local agent = agent_of(state)
			if state.page or agent then
				paste(if state.page then state.page.path else draft_of(state, (agent :: Agent).id), cx, function(files)
					if agent and not state.page then
						tell(state, if files then { attach = { to = agent.id, files = files } } else { paste = agent.id })
					end
				end)
			end
			return false
		end
		if key.name == "paste" and not state.page then
			-- A dropped file is pasted, too, as its path.
			local agent, files = agent_of(state), image_files(key.text or "")
			if agent and (files or (key.text or "") == "") then
				tell(state, if files then { attach = { to = agent.id, files = files } } else { paste = agent.id })
				return false
			end
		end
		if state.page then
			if key.name == "escape" then
				leave(state)
				return true
			elseif key.name == "enter" and (state.page.look or state.page.act == "me") then
				dress(state)
				return true
			elseif key.name == "enter" and state.page.act == "new" then
				pick_typed(state.page)
				return true
			end
			return key.name ~= "enter" and edit(state.page.path, key)
		end
		local agent = agent_of(state)
		local draft = if agent then draft_of(state, agent.id) else nil
		if (key.name == "up" or key.name == "down") and not state.guide then
			-- In a text the arrows move the caret; from an empty field, or with Alt, to the next agent.
			if draft and draft.text ~= "" and not key.alt then
				return false
			end
			step(state, if key.name == "up" then -1 else 1)
		elseif key.name == "escape" and state.share then
			state.share = nil
		elseif key.name == "escape" then
			state.away, state.guide = true, false
			return true
		elseif not draft or ((state.guide or state.share) and key.name == "enter") then
			return false
		elseif key.name == "enter" and not (key.shift or key.alt or key.ctrl) then
			send(state)
		elseif edit(draft, key) then
			-- Typing goes to the open chat, wherever the focus is.
			state.note, state.away, state.chosen, state.guide, state.share = nil, false, true, false, nil
		else
			return false
		end
		focus(state, cx)
		return true
	end,
	event = function(state: State, ev: any, cx: any)
		local agent = agent_of(state)
		if ev.ev == "edit" or ev.ev == "undo" then
			local draft: Draft
			if state.page and string.match(ev.id, "%.path$") then
				draft = state.page.path
			elseif agent and string.match(ev.id, "%.draft%-([^%.]+)$") == key_of(agent.id) then
				draft = draft_of(state, agent.id)
			else
				return -- Meant for the one that was open before.
			end
			if ev.ev == "undo" then
				undo(draft)
			elseif ev.len == units(draft.text) then -- Else keys came in between.
				replace(draft, bytes(draft.text, ev.from), bytes(draft.text, ev.to), ev.text)
				draft.cursor = bytes(draft.text, ev.cursor)
			end
			state.chosen = true
		elseif ev.ev == "toggle" then
			local key = string.match(ev.id, "%.list%.([^%.]+)$") or string.match(ev.id, "%.chat%.(subagents)$")
			local pool = string.match(ev.id, "%.limits%.[^%.]+%.(accounts%-[^%.]+)$")
			if key then
				state.folded[key] = if state.folded[key] then nil else true
			elseif pool then
				-- The accounts of a provider stay folded unless opened.
				state.folded[pool] = if state.folded[pool] == false then nil else false
			elseif state.page then
				local page = state.page
				local own = string.match(ev.id, "%.log%.([^%.]+)$")
				if own == "browse" then
					page.folds = page.folds or {}
					page.folds.browse = if page.folds.browse == false then true else false
				end
				for _, shelf in shelves(page) do
					if shelf.key == own and page.path.text == "" then
						page.folds = page.folds or {}
						page.folds[own] = not shelf.open
					end
				end
			end
			return
		elseif ev.act == "guide" then
			state.guide, state.away, state.page = true, false, nil
			if not state.topics then
				local argv = table.clone(BUN)
				table.insert(argv, "guide")
				table.insert(argv, "--json")
				tern.process.run(argv, { timeout_ms = 10000 }, function(result)
					local good, topics = pcall(tern.json.decode, result.stdout)
					if good then
						state.topics = topics
						cx:render()
					end
				end)
			end
			return
		elseif ev.act == "unguide" then
			leave(state)
		elseif ev.act == "looks" and state.mesh then
			-- From the page for sharing, or the menu of a card, it can be another agent.
			local id = string.match(ev.id, "%.edit%-([^%.]+)$") or string.match(ev.id, "%.items%.([^%.]+)$")
			if id then
				choose(state, id_of(id))
				to_end(state, cx)
			end
			local shown = agent_of(state)
			if shown then
				local look = shown.look or { name = "", animal = animals.order[1], color = "" }
				state.page = {
					act = "look", folders = {}, path = { text = look.name, cursor = #look.name, past = {}, typing = false },
					look = { to = shown.id, animal = look.animal, color = look.color,
						opacity = look.opacity or 40, blur = look.blur or 0, speed = look.speed or "normal", box = look.box or 0 },
				}
				state.away, state.chosen = false, true
			end
			return
		elseif (ev.act == "me" or ev.act == "names") and state.mesh then
			local device = if ev.act == "names" then state.mesh.devices[tonumber(string.match(ev.id, "which%-(%d+)$")) or 1] else nil
			local name = device or state.mesh.user
			state.page, state.guide, state.away = { act = "me", device = device, folders = {}, path = { text = name, cursor = #name, past = {}, typing = false } }, false, false
			return
		elseif ev.ev == "change" and state.page and state.page.look then
			local what = string.match(ev.id, "%.slide%-(%l+)$")
			if what and type(ev.value) == "number" then
				(state.page.look :: any)[what] = ev.value
			end
			return
		elseif state.page and state.page.act == "new" and NEW_ACTS[ev.act or ""] then
			local page = state.page
			local seen = page.browse
			if seen and (ev.act == "into" or ev.act == "up" or ev.act == "root" or ev.act == "usedir") then
				local i = tonumber(string.match(ev.id, "%-(%d+)$")) or 0
				if ev.act == "into" and seen.folders[i] then
					browse_to(state, page, inside(seen.path, seen.folders[i].name))
				elseif ev.act == "up" and seen.parent ~= "" then
					browse_to(state, page, seen.parent)
				elseif ev.act == "root" and seen.roots[i] then
					browse_to(state, page, seen.roots[i])
				elseif ev.act == "usedir" and seen.error == "" then
					pick(page, seen.path, false)
				end
				return
			end
			if ev.act == "command" then
				if page.places then
					cx:copy(if can_start(page.places) then SIGN_IN else first_do(page, page.places).command)
					cx:toast("success", "Copied", if page.device == "this device" then "Paste it in a terminal" else "Paste it in a terminal on " .. page.device)
				end
				return
			end
			if ev.act == "where" and state.mesh then
				local i = tonumber(string.match(ev.id, "where%-(%d+)$")) or 1
				look_at(state, page, if i == 1 then "this device" else state.mesh.devices[i - 1] or "this device")
			elseif ev.act == "begin" then
				begin(state, page, ev.id)
			elseif ev.act == "unpick" and page.picked then
				table.remove(page.picked, tonumber(string.match(ev.id, "unpick%-(%d+)$")) or 0)
			else
				local key = string.match(ev.id, "cho%l+%-(%w+)")
				for _, shelf in shelves(page) do
					for _, one in shelf.items do
						if one.key == key then
							pick(page, one.text, one.clone)
						end
					end
				end
			end
			return
		elseif ev.act == "pick" and state.page and state.page.look then
			local what, value = string.match(ev.id, "(%l+)%-(%l+)$")
			if what == "animal" then
				state.page.look.animal = value
			elseif what == "tint" then
				state.page.look.color = if value == "none" then "" else value
			elseif what == "speed" then
				state.page.look.speed = value
			end
			return
		elseif ev.act == "dress" then
			dress(state)
		elseif ev.act == "docs" then
			cx:open("https://mesh.rin.ci/docs/")
			return
		elseif ev.act and string.match(ev.act, "^by%-%l+$") then
			-- A device among the devices also leads back.
			state.by = if ev.act == "by-device" and state.by == "device" and string.find(ev.id, "%-device%d+$") then "repo" else string.sub(ev.act, 4)
		elseif ev.act == "new" or ev.act == "exclude" then
			open_page(state, cx, ev.act)
			return
		elseif ev.act == "dropped" and type(ev.item) == "string" then
			if agent and not state.page then
				tell(state, { attach = { to = agent.id, files = { ev.item } } })
			else
				cx:toast("info", "Images and files", "Open the chat of an agent first")
			end
		elseif ev.act == "add-image" and agent then
			-- As narrow as a phone: its photos are not in a window of this computer.
			tell(state, { attach = { to = agent.id, page = cx.cols < 60 } })
		elseif ev.act == "remove" and agent and string.find(ev.id, "%.shot%-%d+$") then
			local draft = draft_of(state, agent.id)
			for _, one in shots_of(draft) do
				if one.n == tonumber(string.match(ev.id, "(%d+)$")) then
					replace(draft, one.from, if string.sub(draft.text, one.to + 1, one.to + 1) == " " then one.to + 1 else one.to, "")
				end
			end
		elseif ev.act == "start-on" and state.mesh then
			for _, found in groups(state, state.mesh) do
				if found.device and string.sub(ev.id, -#found.key - 6) == "start-" .. found.key then
					open_page(state, cx, "new", nil, found.device)
				end
			end
			return
		elseif ev.act == "reopen" then
			local agent = agent_of(state)
			if agent and state.mesh and state.detail and state.detail.id == agent.id and not state.reopening then
				local known = {}
				for _, other in state.mesh.agents do
					known[other.id] = true
				end
				local asked = { id = agent.id, device = agent.device, kind = agent.kind or "", known = known }
				state.reopening = asked
				tern.timer(REOPEN_S * 1000, function()
					if state.reopening == asked then
						state.reopening = nil
						cx:toast("error", "Mesh", "It did not come back. Look at its tab")
						state.redraw()
					end
				end)
				tell(state, { reopen = { device = agent.device, session = state.detail.session } })
			end
		elseif ev.act == "resume" then
			open_page(state, cx, "new", session_of(state))
			return
		elseif ev.act == "sharing" then
			local id = string.match(ev.id, "%.items%.([^%.]+)$")
			if id and id_of(id) ~= state.open then
				choose(state, id_of(id))
				to_end(state, cx)
			end
			state.share, state.away, state.chosen, state.page, state.guide = true, false, true, nil, false
			return
		elseif ev.act == "unsharing" then
			state.share = nil
		elseif (ev.act == "add" or ev.act == "fresh") and state.share and state.mesh and state.detail and state.child then
			state.adding[if ev.act == "fresh" then "new" else id_of((string.gsub(ev.id, "%.add%-", ".")))] = true
			state.chosen, state.note = true, nil
			if not state.detail.sharedWith then
				tell(state, { set = { to = state.detail.id, session = state.detail.session, share = true } })
			end
			add(state, cx)
			return
		elseif ev.act == "let" or ev.act == "refuse" then
			local ask = ask_of(state)
			if ask and state.mesh and state.mesh.asks then
				tell(state, { answer = { id = ask.id, allow = ev.act == "let" } })
				table.remove(state.mesh.asks, 1)
			end
			return
		elseif ev.act and string.sub(ev.act, 1, 5) == "pick-" and agent then
			-- The answer is the choice itself, sent as if typed: omp closes its form for it.
			local waiting = need(agent)
			local option = if waiting and waiting.options then waiting.options[tonumber(string.sub(ev.act, 6)) or 0] else nil
			if waiting and option and answers_here(agent) and string.find(ev.id, ".choices-" .. key_of(waiting.id) .. ".", 1, true) then
				post(state, agent, option)
			end
			return
		elseif ev.act and string.sub(ev.act, 1, 5) == "wait-" and agent then
			-- The one it shows: another may have come first by the time the click arrives.
			local waiting = need(agent)
			local answer = string.sub(ev.act, 6)
			if waiting and string.find(ev.id, ".acts-" .. key_of(waiting.id) .. ".", 1, true) and waiting.answers and table.find(waiting.answers, answer) then
				tell(state, { set = { to = agent.id, session = "", approval = { id = waiting.id, answer = answer } } })
			end
			return
		elseif ev.act == "tab" and state.mesh then
			-- From the menu of a card, it can be another agent than the open one.
			local id = string.match(ev.id, "%.items%.([^%.]+)$")
			local shown = if id then nil else agent
			for _, other in if id then state.mesh.agents else {} do
				shown = if key_of(other.id) == id then other else shown
			end
			if shown and shown.pane and shown.pane ~= "" then
				tern.process.run({ "tern", "focus", shown.pane }, { timeout_ms = 10000, env = { TERN_PANE = tostring(cx.pane) } }, function(result)
					if result.status ~= 0 then
						cx:toast("error", "Mesh", "Its tab is not there any more")
					end
				end)
			end
			return
		elseif (ev.act == "allow" or ev.act == "deny") and agent and agent.spawn then
			local allow = ev.act == "allow"
			state.starting = if allow then agent.spawn else nil
			state.chosen = true
			tell(state, { set = { to = agent.id, session = "", spawn = { id = agent.spawn.id, allow = allow } } })
			return
		elseif ev.act == "drop" and state.open then
			local argv = table.clone(BUN)
			table.insert(argv, "unshare")
			table.insert(argv, state.open)
			tern.process.run(argv, { timeout_ms = 10000 }, function(result)
				local ok = result.status == 0
				cx:toast(if ok then "success" else "error", if ok then "No longer shared" else "Mesh",
					if ok then "Your other devices drop their copy when they are online" else (string.gsub(result.stderr, "%s+$", "")))
			end)
			state.away = true
			return
		elseif ev.act == "out" then
			if state.page then
				use_folder(state, state.page, cx, ev.id)
			end
			return
		elseif ev.act and TASKS[ev.act] then
			open_page(state, cx, "task")
			local page = state.page :: Page
			page.task = ev.act
			state.share = nil
			if TASKS[ev.act].at_once then
				run_task(state, page, cx)
			end
		elseif ev.act == "run-task" and state.page then
			run_task(state, state.page, cx)
		elseif ev.ev == "select" or ev.ev == "activate" then
			-- Other nodes send these too, such as the tasks when they open.
			local id = id_of(ev.item)
			if state.mesh and table.find(row_ids(state, state.mesh, true), id) then
				choose(state, id)
				state.away, state.chosen, state.guide, state.page = false, true, false, nil
				to_end(state, cx)
			end
		elseif ev.act == "fold" then
			state.slim = not state.slim
		elseif ev.act == "open" then
			local id = id_of((string.gsub(ev.id, "%.open%-", ".")))
			if state.mesh and table.find(row_ids(state, state.mesh, true), id) then
				choose(state, id)
				state.away, state.chosen, state.guide, state.page = false, true, false, nil
				to_end(state, cx)
			end
		elseif ev.act == "send" then
			send(state)
		elseif ev.ev == "change" or ev.act == "share" or ev.act == "unshare" then
			-- The control names its agent and session: another can be open by the time the click arrives.
			local what, key = string.match(ev.id, "(%a+)%-([^%.]+)$")
			local detail = state.detail
			if detail and key == control(detail) and detail.id == state.open then
				state.chosen = true
				local set: { [string]: any } = { to = detail.id, session = detail.session }
				if what == "share" then
					set.share = ev.act == "share"
				else
					set[what] = ev.value
				end
				tell(state, { set = set })
			end
		elseif ev.act == "back" then
			state.away = true
		elseif ev.act == "continue" and state.open then
			local session = session_of(state)
			if session then
				cx:copy(prompt_of(session))
				cx:toast("success", "Prompt copied", "Paste it to an open agent, on any of your devices")
			end
		end
		focus(state, cx)
	end,
	view = function(state: State, cx: any)
		local mesh = state.mesh
		local page = if mesh then page_over(state, mesh) elseif state.page and state.page.task then task_page(state, state.page, nil)
			elseif state.page then folder_page(state.page) elseif state.guide then guide(state) else nil
		local under: any
		if mesh then
			-- Every screen gets the same view, a phone and a wide window at once. On a
			-- narrow one the list and the chat take turns, which panel.css does.
			under = ui.node("split", { key = "split", grow = 1, sizes = { 0.36, 0.64 }, min = { "36ch", "40ch" } }, { side(state, mesh), pane(state, mesh) })
		elseif state.setup then
			under = nothing("sparkle", "Set up the mesh",
				"Agents meet in a room. Create one here, or join the one on your other device with its invite.", {
				ui.node("button", { key = "create", icon = "plus", text = "Create a room", variant = "primary", actions = { click = "create" } }),
				ui.node("button", { key = "join", icon = "link", text = "Join with an invite", actions = { click = "join" } }),
				ui.node("button", { key = "guide", text = "How to…", variant = "quiet", actions = { click = "guide" } }),
			})
		elseif state.problem then
			under = ui.node("empty", { icon = "warn", tone = "error", title = "Not connected", text = state.problem })
		else
			under = ui.node("spinner", { label = { span("Connecting to your agents", "muted") } })
		end
		return { main = ui.col(given(under, if page then ui.node("col", { key = "over" }, {
			ui.node("col", { key = "shade", actions = if mesh and ask_of(state) then {} else { click = if state.share and not state.page and not state.guide then "unsharing" else "unguide" } }, { ui.text(" ") }),
			page,
		}) else nil)) }
	end,
})
