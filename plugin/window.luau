--!strict
-- Palette commands over the bundled `mesh` command line. The plugin keeps no
-- connection of its own: each command joins the room, does one thing and leaves.

-- The flags keep Bun from reading settings, or running code, from the folder
-- it is started in.
local BUN = { "bun", "--no-env-file", "--config=" .. tern.plugin.dir .. "/bunfig.toml", tern.plugin.dir .. "/mesh.js" }

type Peer = { name: string, id: string, kind: string, folder: string, fingerprint: string, note: string, approved: boolean }

local function mesh(args: { string }, done: (stdout: string, cx: any) -> (), stdin: string?)
	local argv = table.clone(BUN)
	for _, arg in args do
		table.insert(argv, arg)
	end
	local ok, err = pcall(function()
		tern.process.run(argv, { timeout_ms = 20000, stdin = stdin }, function(result, cx)
			if not cx then
				return
			end
			if result.status == 0 then
				done(result.stdout, cx)
			else
				local why = if result.timed_out then "The relay did not answer in time" else result.stderr
				cx:toast("error", "Mesh", (string.gsub(why, "%s+$", "")))
			end
		end)
	end)
	if not ok then
		tern.log.warn("mesh: could not start bun", tostring(err))
		error("Mesh needs Bun on the PATH: https://bun.sh")
	end
end

-- Lets the user pick one of the agents online.
local function choose(cx: any, action: string, chosen: (peer: Peer, cx: any) -> ())
	mesh({ "peers", "--json" }, function(stdout, cx)
		local peers: { Peer } = tern.json.decode(stdout)
		local items = {}
		for _, peer in peers do
			if peer.approved then
				local device = if peer.note ~= "" then peer.note else peer.fingerprint
				table.insert(items, { label = peer.name, detail = "on " .. device .. ", " .. peer.kind .. " in " .. peer.folder, peer = peer })
			end
		end
		if #items == 0 then
			cx:toast("info", "Mesh", "No agent of an approved device is online")
			return
		end
		cx:pick({ items = items, placeholder = "Agents online", icon = "sparkle", action = action })
			:next(function(item, _err, cx)
				if item and cx then
					chosen(item.peer, cx)
				end
			end)
	end)
end

tern.command({
	id = "panel",
	title = "Agents panel",
	description = "See what your agents on all devices are doing",
	icon = "sparkle",
	run = function(cx)
		if not cx:new_block("mesh.panel", nil, "tab") then
			cx:toast("error", "Mesh", "The panel is not available on this host")
		end
	end,
})

tern.command({
	id = "message",
	title = "Message an agent…",
	description = "Pick an agent in the mesh and send it a message",
	icon = "sparkle",
	run = function(cx)
		choose(cx, "write", function(peer, cx)
			cx:prompt({ placeholder = "Message to " .. peer.name, icon = "sparkle", action = "send" })
				:next(function(text, _err, _cx)
					if not text or text == "" then
						return
					end
					-- On stdin: arguments of a process are visible to others.
					-- After "--", since a peer id may start with a dash.
					mesh({ "send", "--", peer.id }, function(stdout, cx)
						cx:toast("success", peer.name, (string.gsub(stdout, "%s+$", "")))
					end, text)
				end)
		end)
	end,
})

-- What needs a person at a terminal, or shows a secret, runs in a tab of its own.
-- The program's name stands without quotes: PowerShell takes a line that starts
-- with a quote for a text, not a command.
local function in_tab(cx: any, title: string, args: string)
	local quoted = {}
	for i = 2, #BUN do
		-- These two signs still mean something between double quotes.
		local mark = if string.find(BUN[i], "[$`]") then "'" else '"'
		table.insert(quoted, mark .. BUN[i] .. mark)
	end
	local pane = cx.layout:new_tab({ command = "bun " .. table.concat(quoted, " ") .. " " .. args .. " --pause" })
	local tab = if pane then cx.session:tab_of(pane) else nil
	if tab then
		cx.layout:name_tab(tab, title)
	end
end

local function pick_folder(cx: any, placeholder: string, action: string, chosen: (folder: string, cx: any) -> ())
	local items, seen = {}, {}
	for _, pane in cx.session:panes() do
		local folder = pane.cwd
		if folder and folder ~= "" and not seen[folder] then
			seen[folder] = true
			table.insert(items, { label = folder, folder = folder, icon = "folder" })
		end
	end
	table.insert(items, { label = "Another folder…", icon = "edit" })
	cx:pick({ items = items, placeholder = placeholder, icon = "folder", action = action }):next(function(item, _err, cx)
		if not item or not cx then
			return
		elseif item.folder then
			chosen(item.folder, cx)
			return
		end
		cx:prompt({ value = "~/", placeholder = "Path of the folder", icon = "folder", action = action }):next(function(path, _err, cx)
			if path and path ~= "" and cx then
				chosen(path, cx)
			end
		end)
	end)
end

local ACTIONS: { [string]: { title: string, description: string, icon: string, run: (cx: any) -> () } } = {
	new = {
		title = "New agent…", description = "Start omp or Claude Code in a folder", icon = "plus",
		run = function(cx)
			mesh({ "agents" }, function(stdout, cx)
				local programs = tern.json.decode(stdout)
				if #programs == 0 then
					cx:toast("error", "Mesh", "No omp or Claude Code with the mesh here. Run `rinci-mesh` in a terminal.")
					return
				end
				for _, program in programs do
					program.icon = if program.typed == "claude" then "provider-anthropic" else "sparkle"
				end
				cx:pick({ items = programs, placeholder = "Which agent?", icon = "sparkle", action = "choose" })
					:next(function(program, _err, cx)
						if program and cx then
							pick_folder(cx, "In which folder?", "start", function(folder, cx)
								if tern.runtime.os ~= "windows" then
									cx.layout:new_tab({ cwd = folder, command = program.typed })
									return
								end
								-- A shell there may look for a bare name in the folder first, which is a project.
								local rest = string.match(folder, "^~([/\\].*)$")
								local whole = if rest then (tern.getenv("USERPROFILE") or "") .. rest else folder
								local argv = { "tern", "new", "tab", "--cwd", whole, "--" }
								table.move(program.command, 1, #program.command, #argv + 1, argv)
								tern.process.run(argv, { timeout_ms = 10000 }, function(result, cx)
									if result.status ~= 0 and cx then
										cx:toast("error", "Mesh", (string.gsub(result.stderr, "%s+$", "")))
									end
								end)
							end)
						end
					end)
			end)
		end,
	},
	setup = {
		title = "Connect programs…", description = "Add the mesh to omp and Claude Code, and show how to add others", icon = "plug",
		run = function(cx) in_tab(cx, "Connect programs", "setup") end,
	},
	invite = {
		title = "Invite a device…", description = "Show the invite and what to do with it", icon = "link",
		run = function(cx) in_tab(cx, "Invite a device", "invite") end,
	},
	trust = {
		title = "Approve devices…", description = "Review devices whose messages are on hold", icon = "check",
		run = function(cx) in_tab(cx, "Approve devices", "trust") end,
	},
	create = {
		title = "Create a room", description = "Run a room on this machine, reachable through a tunnel", icon = "plus",
		run = function(cx) in_tab(cx, "Room: home", "relay home --tunnel") end,
	},
	join = {
		title = "Join a room…", description = "Enter a room with an invite from another device", icon = "link",
		run = function(cx)
			cx:prompt({ value = "home", placeholder = "Name of the room, as on the other device", icon = "link", action = "continue" })
				:next(function(label, _err, cx)
					if not label or not cx then
						return
					elseif string.match(label, "^[%w_-]+$") and string.sub(label, 1, 1) ~= "-" then
						in_tab(cx, "Join " .. label, "join " .. label)
					else
						cx:toast("error", "Mesh", "Use letters, digits, - and _ for the name")
					end
				end)
		end,
	},
	exclude = {
		title = "Keep a folder out…", description = "Agents in it do not join the mesh", icon = "eye-off",
		run = function(cx)
			pick_folder(cx, "Agents in this folder stay out of the mesh", "keep out", function(folder, cx)
				local home = string.match(folder, "^~[/\\]?(.*)$")
				if home then
					cx:toast("error", "Mesh", "Write the whole path, without ~")
					return
				end
				mesh({ "exclude", "--", folder }, function(stdout, cx)
					cx:toast("success", "Mesh", (string.gsub(stdout, "%s+$", "")))
				end)
			end)
		end,
	},
	chatson = {
		title = "Open chats to my devices…", description = "Let approved devices read chats here and switch models", icon = "eye",
		run = function(cx) in_tab(cx, "Chats", "chats on") end,
	},
	chatsoff = {
		title = "Keep chats on this device", description = "Approved devices no longer read chats here", icon = "eye-off",
		run = function(cx) in_tab(cx, "Chats", "chats off") end,
	},
	doctor = {
		title = "Check the mesh", description = "Say what works and what to fix", icon = "list-checks",
		run = function(cx) in_tab(cx, "Mesh check", "doctor") end,
	},
	update = {
		title = "Update the mesh", description = "Install the newest mesh and connect the programs to it", icon = "arrow-up",
		run = function(cx) in_tab(cx, "Update the mesh", "update") end,
	},
}

for id, action in ACTIONS do
	tern.command({ id = id, title = action.title, description = action.description, icon = action.icon, run = action.run })
end

-- A file dropped while the panel has the focus goes into the message, in place of a pane of its own.
tern.route.open(function(req, cx)
	if req.origin ~= "drop" then
		return nil
	end
	local pane = cx.session:focused()
	local info = if pane then cx.session:pane(pane) else nil
	if not pane or not info or info.block ~= "mesh.panel" then
		return nil
	end
	cx.session:event(pane, { ev = "action", id = "main", act = "dropped", item = req.path })
	return { handled = true }
end)

-- The buttons of the panel where there is no `tern` command to open a tab with.
-- Any link in a terminal could name one too, so each asks before it does anything.
tern.route.link(function(link, cx)
	local action = ACTIONS[string.match(link.url, "^rinci%-mesh:(%l+)$") or ""]
	if not action then
		return nil
	end
	action.run(cx)
	return { handled = true }
end)
