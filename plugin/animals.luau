--!strict
-- The faces of agents: twenty animals of 12 by 12 pixels. Each row is the left
-- half, which the right one mirrors. "." is nothing, "k" and "w" are black
-- and white, "e" is a black eye and "g" a white one, which blink. The other letters are
-- colors of that animal.
type Animal = { colors: { [string]: string }, rows: { string } }

-- The order is that of ANIMALS in src/look.ts.
local ORDER = { "cat", "dog", "fox", "bunny", "bear", "panda", "frog", "penguin", "owl", "pig", "koala", "chick",
	"tiger", "lion", "monkey", "raccoon", "mouse", "cow", "wolf", "octopus" }

local ART: { [string]: Animal } = {
	cat = { colors = { a = "#f39a3d", b = "#d4761f", p = "#f58fa0" }, rows = {
		"......", ".a....", ".aa...", ".apaaa", ".aaabb", ".aaaaa", ".aaeaa", ".aaeaa", "waaawp", ".aaaww", "..aaaa", "......" } },
	dog = { colors = { a = "#d9a066", b = "#8a5a33", p = "#f58fa0" }, rows = {
		"......", "......", "..aaaa", ".baaaa", "bbaaaw", "bbaaaw", "bbaeaw", "bbaaww", ".baawk", "..awww", "..aawp", "....ap" } },
	fox = { colors = { a = "#ea6a2a", p = "#5b2a16" }, rows = {
		"p.....", "aa....", "apa...", "aaaaaa", "aaaaaa", "aaaeaa", "waaeaa", "wwaaaa", ".wwwaa", "..wwwk", "...www", "......" } },
	bunny = { colors = { a = "#fbf7f4", b = "#e6dcd6", p = "#f79ab0" }, rows = {
		"...aa.", "...ap.", "...ap.", "...ap.", "..aaaa", ".aaaaa", ".aaeaa", ".aaeaa", ".paaap", ".aaaab", "..aaaa", "......" } },
	bear = { colors = { a = "#8d5a35", b = "#dcb084" }, rows = {
		"......", ".aa...", "abba..", "aaaaaa", ".aaaaa", ".aaaaa", ".aaeaa", ".aaabb", ".aabbk", ".aabbb", "..aaab", "......" } },
	panda = { colors = { a = "#fafafa", b = "#2b2b33" }, rows = {
		"......", ".bb...", "bbb...", "bbaaaa", ".aaaaa", ".abbaa", ".abgba", ".abbba", ".aaaaa", ".aaaab", "..aaaa", "......" } },
	frog = { colors = { a = "#5dba4a", b = "#2f7a2b", p = "#f39bb0" }, rows = {
		"......", "..aaa.", ".awwa.", ".awea.", ".aaaaa", "aaaaaa", "aaaaaa", "apaaaa", "aabbbb", "aaaaaa", ".aaaaa", "......" } },
	penguin = { colors = { a = "#2f3b57", o = "#f6a21e", p = "#f7a8b8" }, rows = {
		"......", "...aaa", "..aaaa", ".aawwa", ".awwww", ".aweww", ".awwwo", ".apwwo", ".awwww", ".aawww", "..aaww", "...oo." } },
	owl = { colors = { a = "#8b6a4f", b = "#c9a682", o = "#f2a127" }, rows = {
		"......", "a.....", "aa.aaa", "aaaaaa", "awwwaa", "wweewa", "wweewo", "awwwao", "aaaaaa", "ababab", ".babab", "......" } },
	pig = { colors = { a = "#f7a9b8", b = "#e57d93" }, rows = {
		"......", ".b....", "bba...", ".aaaaa", "aaaaaa", "aaeaaa", "aaaaaa", "aaabbb", "aaabkb", "aaabbb", ".aaaaa", "......" } },
	koala = { colors = { a = "#8f9bab", b = "#3a404b", p = "#f0b6c0" }, rows = {
		"......", "aaa...", "apaa..", "apaaaa", "aaaaaa", ".aaaaa", ".aaeaa", ".aaaab", ".aaaab", ".aaaab", "..aaaa", "......" } },
	chick = { colors = { a = "#ffd447", b = "#e9b021", o = "#f28a1b", p = "#f9a58c" }, rows = {
		"......", ".....b", "....aa", "..aaaa", ".aaaaa", ".aaaaa", ".aaeaa", ".paaoo", ".aaaao", ".aaaaa", "..aaaa", "......" } },
	tiger = { colors = { a = "#f08c2e", b = "#2b2b33", p = "#f58fa0" }, rows = {
		"......", ".aa...", ".apaab", ".aaaab", ".aaaaa", "bbaaab", ".aaeaa", "bbaeaa", ".wwwwp", ".wwwww", "..awww", "......" } },
	lion = { colors = { a = "#f2b84b", b = "#b5651d", p = "#7a3b1d" }, rows = {
		"..bbbb", ".bbbbb", "bbbaaa", "bbaaaa", "bbaaaa", "bbaeaa", "bbaeaa", "bbaaap", "bbawww", "bbbaww", ".bbbbb", "..bbbb" } },
	monkey = { colors = { a = "#8a5a3a", b = "#e8c39e" }, rows = {
		"......", "..aaaa", ".aaaaa", ".aabba", "baabbb", "baabeb", "baabeb", ".aabbb", ".abbbk", ".abbbb", "..abbb", "...aaa" } },
	raccoon = { colors = { a = "#8d939c", b = "#33363d" }, rows = {
		"......", ".bb...", ".baa..", ".aaaab", ".aaaab", ".wwwab", ".bbgba", ".bbgba", "wwwwww", ".wwwwk", "..wwww", "......" } },
	mouse = { colors = { a = "#b9bec7", p = "#f4a9b8" }, rows = {
		"......", ".aaa..", "aappa.", "appaaa", "aappaa", ".aaaaa", "..aeaa", "..aeaa", "..aaaa", "...aap", "....aa", "......" } },
	cow = { colors = { a = "#fafafa", b = "#2b2b33", h = "#d9c7a3", p = "#f3a9b5" }, rows = {
		"......", ".h....", ".hbbaa", "bbbbaa", ".bbbaa", "..bbaa", "..bgaa", "..bgaa", "..pppp", "..pkpp", "..pppp", "...ppp" } },
	wolf = { colors = { a = "#6f7a8a", b = "#4a5362" }, rows = {
		"a.....", "aa....", "aba...", "aaaaab", "aaaaab", "aaaaaa", "waaeaa", "wwaeaa", ".wwwaa", "..wwww", "...wwk", "....ww" } },
	octopus = { colors = { a = "#b07be0", b = "#8e58c2", p = "#f3a9d0" }, rows = {
		"......", "...aaa", "..aaaa", ".aaaaa", ".aaaaa", ".aaeaa", ".aaeaa", ".paaab", ".aaaaa", "aa.aa.", "a.aa.a", "..a..a" } },
}

local WHITE, BLACK = "#ffffff", "#1f2024"

-- One rectangle for neighbors of one color, with one pixel of space around it all.
local function draw(parts: { string }, half: string, y: number, colors: { [string]: string })
	local row = half .. string.reverse(half)
	local x = 1
	while x <= #row do
		local letter = string.sub(row, x, x)
		local to = x
		while string.sub(row, to + 1, to + 1) == letter do
			to += 1
		end
		if colors[letter] then
			table.insert(parts, string.format('<rect x="%d" y="%d" width="%d" height="1" fill="%s"/>', x, y, to - x + 1, colors[letter]))
		end
		x = to + 1
	end
end

-- A faint edge around it all, so that a white animal shows on white and a black one on black.
local function edge(parts: { string }, rows: { string })
	local function filled(x: number, y: number): boolean
		local half = rows[y]
		if not half or x < 1 or x > 12 then
			return false
		end
		local at = if x <= 6 then x else 13 - x
		return string.sub(half, at, at) ~= "."
	end
	for y = 0, 13 do
		for x = 0, 13 do
			if not filled(x, y) and (filled(x - 1, y) or filled(x + 1, y) or filled(x, y - 1) or filled(x, y + 1)) then
				table.insert(parts, string.format('<rect x="%d" y="%d" width="1" height="1" fill="#808692" fill-opacity="0.28"/>', x, y))
			end
		end
	end
end

-- The eyes are a group of their own on top, which panel.css hides for a blink. What
-- is left of an eye is also under it.
local function svg(name: string): string
	local animal = ART[name]
	local colors = table.clone(animal.colors)
	colors.k, colors.w = BLACK, WHITE
	local parts = { '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 14 14" width="112" height="112" shape-rendering="crispEdges">' }
	edge(parts, animal.rows)
	for y, half in animal.rows do
		draw(parts, (string.gsub(half, "(%a)([eg]+)", function(left, eye)
			return string.rep(left, 1 + #eye)
		end)), y, colors)
	end
	table.insert(parts, '<g class="mesh-eyes">')
	for y, half in animal.rows do
		draw(parts, half, y, { e = BLACK, g = WHITE })
	end
	table.insert(parts, "</g></svg>")
	return table.concat(parts)
end

return { order = ORDER, svg = svg }
