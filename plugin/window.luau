--!strict
-- Palette commands over the bundled `mesh` command line. The plugin keeps no
-- connection of its own: each command joins the room, does one thing and leaves.

-- The flags keep Bun from reading settings, or running code, from the folder
-- it is started in.
local BUN = { "bun", "--no-env-file", "--config=" .. tern.plugin.dir .. "/bunfig.toml", tern.plugin.dir .. "/mesh.js" }

type Peer = { name: string, id: string, kind: string, folder: string, fingerprint: string, approved: boolean }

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
		if #peers == 0 then
			cx:toast("info", "Mesh", "No agent is online")
			return
		end
		local items = {}
		for _, peer in peers do
			local detail = peer.kind .. " in " .. peer.folder
			if not peer.approved then
				detail ..= ", device not approved"
			end
			table.insert(items, { label = peer.name, detail = detail, peer = peer })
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

tern.command({
	id = "peers",
	title = "Who is online",
	description = "List the agents in the mesh and copy a name",
	icon = "sparkle",
	run = function(cx)
		choose(cx, "copy name", function(peer, cx)
			cx:copy(peer.name)
			cx:toast("info", "Copied " .. peer.name, "Device " .. peer.fingerprint)
		end)
	end,
})

tern.command({
	id = "trust",
	title = "Approve devices…",
	description = "Review devices whose messages are on hold",
	icon = "sparkle",
	run = function(cx)
		cx.layout:new_tab({ command = '"' .. table.concat(BUN, '" "') .. '" trust --pause' })
	end,
})
