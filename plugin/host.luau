--!strict
-- The agents panel: your agents on the left, the chat of one on the right, and
-- a field to write to it. `mesh watch` keeps the connection and sends what to
-- show; this draws it and passes on what the user does.
local ui = tern.ui

local BUN = { "bun", "--no-env-file", "--config=" .. tern.plugin.dir .. "/bunfig.toml", tern.plugin.dir .. "/mesh.js" }
local RETRY_MS = 5000
local SETTLE_S = 10
-- Below this many columns the list and the chat take turns.
local NARROW = 90

type Limit = { label: string, used: number, resetsAt: number? }
type Usage = { model: string, tokens: number?, window: number?, cost: number?, account: string?, limits: { Limit } }
type Agent = {
	id: string, approved: boolean, name: string?, kind: string?, folder: string?,
	device: string, fingerprint: string, state: string?, task: string?, since: number?, usage: Usage?, doing: string?,
	progress: { done: number, total: number }?,
}
type Session = { id: string, at: number, title: string, program: string, folder: string, turns: number, device: string }
type Mesh = {
	room: string, status: string, reason: string, fingerprint: string,
	agents: { Agent }, keepers: { Agent }, sessions: { Session },
}
type Task = { text: string, status: string }
type Detail = {
	id: string, session: string, tasks: { { title: string, items: { Task } } }, models: { { id: string, name: string } },
	model: string?, efforts: { string }, effort: string?, sharedWith: { string }?,
}
type Turn = { role: string, text: string, from: string?, actions: { string }? }
type Chat = { id: string, turns: { Turn }, private: boolean?, earlier: number?, at: number? }
type State = {
	mesh: Mesh?, problem: string?, child: Child?,
	-- The chosen row: an agent or a shared session.
	open: string?, chat: Chat?, detail: Detail?, away: boolean,
	-- The user chose it, not the panel.
	chosen: boolean,
	-- The open agent as last seen: it stays open when it goes offline.
	last: Agent?,
	opened: number,
	drafts: { [string]: string }, note: { ok: boolean, text: string, to: string? }?,
}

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

-- Agents at work first; each group keeps its order, so rows do not jump about.
local function groups(mesh: Mesh): ({ Agent }, { Agent })
	local working, rest = {}, {}
	for _, agent in mesh.agents do
		if agent.approved then
			table.insert(if agent.state == "working" then working else rest, agent)
		end
	end
	local function by_name(a: Agent, b: Agent): boolean
		return (a.name or "") < (b.name or "")
	end
	table.sort(working, by_name)
	table.sort(rest, by_name)
	return working, rest
end

local function row_ids(mesh: Mesh): { string }
	local ids = {}
	local working, rest = groups(mesh)
	for _, list in { working, rest, mesh.sessions } :: { { any } } do
		for _, item in list do
			table.insert(ids, item.id)
		end
	end
	return ids
end

local function choose(state: State, id: string?)
	if id == state.open and state.chat then
		return
	end
	state.open, state.chat, state.detail, state.note, state.last = id, nil, nil, nil, nil
	state.last = agent_of(state)
	local agent = agent_of(state)
	tell(state, { chat = if agent then agent.id else tern.json.null })
	if session_of(state) then
		tell(state, { read = id })
	end
end

local function step(state: State, by: number)
	local mesh = state.mesh
	if not mesh then
		return
	end
	local ids = row_ids(mesh)
	local at = table.find(ids, state.open or "")
	state.chosen = true
	choose(state, ids[math.clamp(if at then at + by else 1, 1, math.max(1, #ids))])
end

local function update(state: State, mesh: Mesh)
	state.mesh, state.problem = mesh, nil
	local session, chat = session_of(state), state.chat
	state.last = agent_of(state) or state.last
	-- While the agents still come in, one at work is more worth to see.
	local first = row_ids(mesh)[1]
	local better = os.time() - state.opened < SETTLE_S and first ~= state.open and #(groups(mesh)) > 0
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

-- Runs `mesh watch` for as long as the pane is there.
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
				if data.agents then
					update(state, data)
				elseif data.sent and data.sent.to == state.open then
					state.note = data.sent
					if data.sent.ok then
						state.drafts[data.sent.to] = nil
					end
				elseif data.chat and data.chat.id == state.open then
					state.chat = data.chat
					if state.note and state.note.ok then
						state.note = nil -- What was sent shows in the chat now.
					end
				elseif data.detail and data.detail.id == state.open then
					state.detail = data.detail
				elseif data.changed and data.changed.id == state.open then
					local note = data.changed
					state.note = note
					-- The model and effort come back in its place.
					tern.timer(4000, function()
						if state.note == note and running(cx.pane) then
							state.note = nil
							cx:render()
						end
					end)
				elseif data.read and data.read.id == state.open then
					state.chat = data.read
				end
				cx:render()
			end,
			exit = function(result)
				local why = string.gsub(result.stderr, "%s+$", "")
				state.chat = nil
				again(if why ~= "" then why else "The connection to the mesh ended")
			end,
		})
	end)
	if ok then
		state.child = child
		-- A new process does not know which chat is open.
		if state.open then
			tell(state, { chat = state.open })
		end
	else
		again("Mesh needs Bun on the PATH: https://bun.sh")
	end
end

local function send(state: State)
	local agent = agent_of(state)
	local draft = if agent then state.drafts[agent.id] else nil
	if agent and draft and string.find(draft, "%S") then
		state.note = { ok = true, text = "Sending…" }
		tell(state, { send = { to = agent.id, text = draft } })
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

local function group(state: State, key: string, title: string, items: { any }): { any }
	if #items == 0 then
		return {}
	end
	local selected = if state.open then "main.split.side.list." .. key .. "." .. key_of(state.open) else nil
	return {
		ui.node("text", { key = key .. "-title", spans = { span(title, "muted"), span("  " .. #items, "dim") } }),
		ui.node("list", { key = key, selected = selected }, items),
	}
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

-- Limits belong to an account, not to a chat: each account once, for all its
-- agents. They report at different moments, so the highest number counts.
local function limits(mesh: Mesh): { any }
	local accounts: { { name: string, limits: { Limit } } } = {}
	local seen: { [string]: { name: string, limits: { Limit } } } = {}
	for _, agent in mesh.agents do
		local usage = agent.usage
		if agent.approved and usage and #usage.limits > 0 then
			-- Two accounts at one provider start over at different times.
			local name = usage.account or "account"
			local id = name .. " " .. math.floor((usage.limits[1].resetsAt or 0) / 600000 + 0.5)
			local account = seen[id]
			if not account then
				account = { name = name, limits = {} }
				seen[id] = account
				table.insert(accounts, account)
			end
			for _, limit in usage.limits do
				local at = nil
				for i, known in account.limits do
					at = if known.label == limit.label then i else at
				end
				if not at then
					table.insert(account.limits, limit)
				elseif limit.used > account.limits[at].used then
					account.limits[at] = limit
				end
			end
		end
	end
	local nodes: { any } = {}
	for i, account in accounts do
		local rows: { any } = { ui.text({ span("Limits", "muted"), span("  " .. account.name, "dim") }) }
		for _, limit in account.limits do
			table.insert(rows, ui.node("col", { gap = "xs" }, {
				ui.node("row", { justify = "between" }, {
					ui.text({ span(limit.label), span("  " .. until_text(limit.resetsAt), "dim") }),
					ui.text({ span(math.floor(limit.used * 100 + 0.5) .. "%", if limit.used >= BAD then "error" elseif limit.used >= WARN then "warning" else "muted") }),
				}),
				ui.node("meter", { value = math.min(1, limit.used), thresholds = { warn = WARN, bad = BAD } }),
			}))
		end
		table.insert(nodes, ui.node("col", { key = "limits" .. i, gap = "sm" }, rows))
	end
	return nodes
end

local function one_line(spans: { any }, grow: boolean?): any
	return ui.node("text", { spans = spans, wrap = "none", lines = 1, grow = if grow then 1 else 0, shrink = if grow then 1 else 0 })
end

-- One quiet line under the field: the model, how full the context is, the cost.
local function footer(state: State, usage: Usage?, working: boolean, detail: Detail?): any
	local left: { any } = {}
	if state.note then
		local text = state.note.text .. (if working and state.note.ok and state.note.to then ". The agent reads it at its next step" else "")
		left = { one_line({ span(text, if state.note.ok then "muted" else "error") }, true) }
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
	elseif usage then
		left = { ui.text({ span(usage.model, "muted") }) }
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
			table.insert(right, one_line({ span(math.floor(used * 100 + 0.5) .. "% context", "muted") }))
		else
			table.insert(right, one_line({ span(thousands(usage.tokens) .. " in context", "muted") }))
		end
	end
	if usage and usage.cost and usage.cost >= 0.005 then
		table.insert(right, one_line({ span(string.format("$%.2f", usage.cost), "muted") }))
	end
	return ui.node("row", { key = "foot", justify = "between", align = "center" }, {
		ui.node("row", { align = "center" }, left), ui.node("row", { align = "center", gap = "sm" }, right),
	})
end

-- Where it runs: the folder, and the device when it is another one.
local function place(folder: string?, device: string): string
	return (folder or "") .. (if device == "this device" then "" else " · " .. device)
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

-- One agent, with all there is to know at a glance: what it is on, what it does
-- right now, how far its tasks are, where it runs, its model and its context.
local function agent_row(agent: Agent): any
	local working = agent.state == "working"
	local task, doing = agent.task or "", agent.doing or ""
	local usage, progress = agent.usage, agent.progress
	local short, tone = shortage(agent)
	local now = if working then (if doing ~= "" then doing else "Working…") elseif agent.state == "idle" then "Ready for you" else "Online"
	local second: { any } = { one_line({ span(now, if working then "accent" else "muted") }, true) }
	if progress then
		table.insert(second, ui.node("meter", { style = "ring", value = progress.done / progress.total, tone = "success" }))
		table.insert(second, one_line({ span(progress.done .. "/" .. progress.total .. " tasks", "muted") }))
	end
	local third: { any } = { one_line({ span((agent.kind or "") .. " in " .. place(agent.folder, agent.device) .. (if usage and usage.model ~= "" then " · " .. usage.model else ""), "dim") }, true) }
	if short then
		table.insert(third, one_line({ span(short, tone) }))
	elseif usage and usage.tokens and usage.window and usage.window > 0 then
		table.insert(third, one_line({ span(math.floor(usage.tokens / usage.window * 100 + 0.5) .. "% context", "dim") }))
	end
	return ui.node("item", { key = key_of(agent.id) }, {
		ui.node("row", { key = "card", gap = "md", align = "start" }, {
			ui.node("avatar", {
				size = "md", text = agent.kind or "", seed = agent.kind or "",
				icon = if usage and usage.account then "provider:" .. usage.account elseif agent.kind == "claude-code" then "provider:anthropic" else nil,
				status = if working then "pending" elseif agent.state == "idle" then "success" else "muted",
				title = agent.kind,
			}),
			ui.node("col", { key = "about", grow = 1, shrink = 1, gap = "none" }, {
				ui.node("row", { align = "center", gap = "sm" }, {
					one_line({ span(if task ~= "" then task else agent.folder or "", "strong") }, true),
					one_line({ span(ago(agent.since), "dim") }),
				}),
				ui.node("row", { align = "center", gap = "sm" }, second),
				ui.node("row", { align = "center", gap = "sm" }, third),
			}),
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

local function side(state: State, mesh: Mesh): any
	local online = mesh.status == "online" and not state.problem
	local working, rest = groups(mesh)
	local children: { any } = {}
	local top = {
		ui.node("row", { key = "head", justify = "between", align = "center" }, {
			ui.text({ span("Agents", "title") }),
			if online then ui.text({ span("● ", "success"), span(mesh.room, "muted") }) else ui.badge("Reconnecting", "warning"),
		}),
	}
	if not online then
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
			text = "Choose “Approve devices…” in the command palette",
		}))
	end
	local function map(list: { any }, row: (any) -> any): { any }
		local rows = {}
		for _, item in list do
			table.insert(rows, row(item))
		end
		return rows
	end
	for _, part in {
		group(state, "working", "Working", map(working, agent_row)),
		group(state, "ready", "Ready", map(rest, agent_row)),
		group(state, "shared", "Shared sessions", map(mesh.sessions, session_row)),
	} do
		for _, node in part do
			table.insert(children, node)
		end
	end
	table.insert(top, ui.node("scroll", { key = "list", grow = 1, basis = 0, gap = "md" }, children))
	for _, node in limits(mesh) do
		table.insert(top, node)
	end
	return ui.node("col", { key = "side", grow = 1, gap = "md" }, top)
end

-- ------------------------------------------------------------------ the chat

-- Markdown can load files and pages, and this text comes from elsewhere. An
-- invisible character in the opening of a tag or picture leaves it as text.
local function safe(text: string): string
	local broken = "\u{200b}"
	return (string.gsub(string.gsub(text, "<([%a/!?])", "<" .. broken .. "%1"), "!%[", "!" .. broken .. "["))
end

local function bubble(turn: Turn, index: number, program: string): any
	local body: { any } = {}
	if turn.text ~= "" then
		table.insert(body, ui.node("md", { key = "text", text = safe(turn.text), run = false }))
	end
	local actions = turn.actions or {}
	if #actions > 0 then
		local lines = {}
		for _, action in actions do
			table.insert(lines, ui.text({ span(action, "muted") }))
		end
		table.insert(body, ui.node("section", {
			key = "steps",
			head = { span(if #actions == 1 then actions[1] else #actions .. " steps · " .. actions[#actions], "muted") },
			collapsible = true, collapsed = true,
		}, { ui.lines(lines) }))
	end
	-- What the user writes here arrives as a message from a panel.
	local panel = turn.role == "other" and string.find(turn.from or "", "^panel%-") ~= nil
	local mine = turn.role == "user" or panel
	return ui.node("message", {
		key = "t" .. index,
		side = if mine then "end" else "start",
		author = if panel then "From a panel" elseif mine then "You" elseif turn.role == "other" then turn.from or "Another agent"
			elseif turn.role == "summary" then "Summary of what came before" else program,
	}, body)
end

local function nothing(icon: string, title: string, text: string): any
	return ui.node("empty", { key = "log", grow = 1, icon = icon, title = title, text = text })
end

local function log(state: State, program: string, working: boolean): any
	local chat = state.chat
	if not chat then
		return ui.node("col", { key = "log", grow = 1 }, { ui.node("skeleton", { rows = 5 }) })
	elseif chat.private then
		return nothing("lock", "This chat stays on its device",
			"To read chats from there here, run “mesh chats on” in a terminal on that device. You can write to the agent either way.")
	elseif #chat.turns == 0 then
		return nothing("sparkle", "Nothing said yet", "Write the first message below.")
	end
	local children: { any } = {}
	if (chat.earlier or 0) > 0 then
		table.insert(children, ui.text({ span(chat.earlier .. " earlier turns are not shown", "dim") }))
	end
	for index, turn in chat.turns do
		table.insert(children, bubble(turn, index, program))
	end
	if working then
		table.insert(children, ui.node("shimmer", { key = "busy", text = "Working…" }))
	end
	return ui.node("scroll", { key = "log", grow = 1, basis = 0, stick = "end", gap = "md" }, children)
end

local function head(state: State, title: string, about: string, mark: any, narrow: boolean): any
	local left: { any } = {}
	if narrow then
		table.insert(left, ui.node("button", { text = "Back", icon = "chevron-left", size = "sm", variant = "quiet", actions = { click = "back" } }))
	end
	table.insert(left, ui.lines({ ui.text({ span(title, "strong") }), ui.text({ span(about, "muted") }) }))
	return ui.node("row", { key = "head", justify = "between", align = "center" }, {
		ui.node("row", { align = "center", gap = "sm" }, left), mark,
	})
end

local function shared_with(detail: Detail?, own: boolean): string
	local devices = if detail then detail.sharedWith else nil
	if not devices then
		return ""
	end
	-- Which devices, only the agent's own one says.
	return " · shared" .. (if not own then "" elseif #devices > 0 then " with " .. table.concat(devices, ", ") else ", no device approved yet")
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

-- Sharing and state, at the end of the head.
local function agent_marks(state: State, agent: Agent, online: boolean, badge: any): any
	local marks: { any } = {}
	local detail = if online then state.detail else nil
	if detail then
		-- Only on its own device, which is the one that decides it.
		if agent.device == "this device" and state.chat and #state.chat.turns > 0 then
			local shared = detail.sharedWith ~= nil
			table.insert(marks, ui.node("button", {
				key = "share-" .. control(detail), icon = "share", text = if shared then "Stop sharing" else "Share", size = "sm", variant = "quiet",
				actions = { click = if shared then "unshare" else "share" },
			}))
		end
	end
	table.insert(marks, badge)
	return ui.node("row", { key = "marks", align = "center", gap = "sm" }, marks)
end

local function pane(state: State, mesh: Mesh, narrow: boolean): any
	local session = session_of(state)
	local agent = agent_of(state)
	local online = agent ~= nil
	if not agent and not session and state.last and state.last.id == state.open then
		agent = state.last
	end
	local children: { any }
	if agent then
		local working = online and agent.state == "working"
		local task = agent.task or ""
		local draft = state.drafts[agent.id] or ""
		children = {
			head(state, if task ~= "" then task else agent.folder or "",
				(agent.kind or "") .. " in " .. place(agent.folder, agent.device) .. shared_with(state.detail, agent.device == "this device"),
				agent_marks(state, agent, online, if not online then ui.badge("Offline", "muted") elseif working then ui.badge("Working", "accent") elseif agent.state == "idle" then ui.badge("Ready", "success") else ui.badge("Online", "muted")),
				narrow),
			log(state, agent.kind or "Agent", working),
			ui.node("input", {
				key = "draft", text = draft, cursor = utf8.len(draft) or #draft, variant = "field",
				placeholder = if online then "Write to this agent" else "This agent is offline", readonly = not online,
				buttons = { { text = "Send", act = "send", variant = "primary", keys = { "enter" }, disabled = draft == "" or not online } },
			}),
		}
		local list = tasks(if online then state.detail else nil)
		if list then
			table.insert(children, 3, list)
		end
		table.insert(children, footer(state, agent.usage, working, if online then state.detail else nil))
	elseif session then
		children = {
			head(state, session.title, session.program .. " in " .. place(session.folder, session.device) .. " · updated " .. ago(session.at),
				ui.node("button", { text = "Continue elsewhere", icon = "copy", actions = { click = "continue" } }), narrow),
			log(state, session.program, false),
		}
	else
		children = { nothing("sparkle", "No agent is online", "Open omp or Claude Code on any of your devices. It shows up here by itself.") }
	end
	return ui.node("col", { key = "chat", grow = 1, gap = "md" }, children)
end

local function focus(state: State, cx: any)
	if agent_of(state) then
		cx:frame({ { "focus", if cx.cols < NARROW then "main.chat.draft" else "main.split.chat.draft" } })
	end
end

tern.block.define("panel", {
	font = "sans",
	init = function(cx, _args, _saved): State
		local state: State = { drafts = {}, away = true, chosen = false, opened = os.time() }
		connect(state, cx)
		-- "2 min" grows also when nothing else changes.
		local function tick()
			if running(cx.pane) then
				cx:render()
				tern.timer(30000, tick)
			end
		end
		tern.timer(30000, tick)
		return state
	end,
	title = function(state: State)
		local working = if state.mesh then groups(state.mesh) else {}
		return if #working > 0 then "Agents · " .. #working .. " working" else "Agents"
	end,
	key = function(state: State, key, cx: any): boolean
		if key.name == "up" or key.name == "down" then
			step(state, if key.name == "up" then -1 else 1)
			focus(state, cx)
			return true
		elseif key.name == "escape" then
			state.away = true
			return true
		end
		local agent = agent_of(state)
		if not agent then
			return false
		end
		local draft = state.drafts[agent.id] or ""
		if key.name == "enter" then
			send(state)
		elseif key.name == "backspace" then
			local from = utf8.offset(draft, -1)
			state.drafts[agent.id] = if from then string.sub(draft, 1, from - 1) else ""
		elseif key.text and not (key.ctrl or key.meta) then
			-- Typing goes to the open chat, wherever the focus is.
			state.drafts[agent.id] = draft .. string.gsub(key.text, "[\r\n]+", " ")
			state.note, state.away, state.chosen = nil, false, true
		else
			return false
		end
		focus(state, cx)
		return true
	end,
	event = function(state: State, ev: any, cx: any)
		if ev.ev == "select" or ev.ev == "activate" then
			-- Other nodes send these too, such as the tasks when they open.
			local id = id_of(ev.item)
			if state.mesh and table.find(row_ids(state.mesh), id) then
				choose(state, id)
				state.away, state.chosen = false, true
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
			cx:copy("Read the shared session " .. state.open .. " with mesh_sessions and continue its work.")
			cx:toast("success", "Prompt copied", "Paste it to any agent, on any of your devices")
		end
		focus(state, cx)
	end,
	view = function(state: State, cx: any)
		local mesh = state.mesh
		if not mesh then
			return { main = ui.col({ if state.problem
				then ui.node("empty", { icon = "warn", tone = "error", title = "Not connected", text = state.problem })
				else ui.node("spinner", { label = { span("Connecting to your agents", "muted") } }) }) }
		end
		if cx.cols < NARROW then
			return { main = ui.col({ if state.away then ui.node("split", { key = "split", grow = 1 }, { side(state, mesh) }) else pane(state, mesh, true) }) }
		end
		return { main = ui.col({ ui.node("split", { key = "split", grow = 1, sizes = { 0.36, 0.64 }, min = { "36ch", "40ch" } }, {
			side(state, mesh), pane(state, mesh, false),
		}) }) }
	end,
})
