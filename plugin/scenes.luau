--!strict
-- The backgrounds of agents: landscapes of 160 by 100 pixels. What moves is in a
-- group of its own, which panel.css moves by its class. A group that drifts is as
-- wide as two pictures, so that it starts over without a jump.
local WIDTH, HEIGHT = 160, 100

type Paint = (x: number, y: number, w: number, h: number, color: string) -> ()

local function picture(draw: (paint: Paint, group: (class: string, body: () -> ()) -> (), some: (from: number, to: number) -> number) -> ()): string
	local parts = { '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 100" width="1600" height="1000" preserveAspectRatio="xMidYMax slice" shape-rendering="crispEdges">' }
	local function paint(x: number, y: number, w: number, h: number, color: string)
		table.insert(parts, string.format('<rect x="%d" y="%d" width="%d" height="%d" fill="%s"/>', x, y, w, h, color))
	end
	local function group(class: string, body: () -> ())
		table.insert(parts, '<g class="mesh-' .. class .. '">')
		body()
		table.insert(parts, "</g>")
	end
	-- The same numbers every time, or each start would send new pictures.
	local seed = 7
	local function some(from: number, to: number): number
		seed = (seed * 16807) % 2147483647
		return from + seed % (to - from + 1)
	end
	draw(paint, group, some)
	table.insert(parts, "</svg>")
	return table.concat(parts)
end

local function bands(paint: Paint, from: number, to: number, colors: { string })
	local height = (to - from) / #colors
	for i, color in colors do
		local top = math.floor(from + (i - 1) * height)
		paint(0, top, WIDTH, math.ceil(from + i * height) - top, color)
	end
end

-- A ridge of columns two pixels wide, down to the bottom.
local function ridge(paint: Paint, base: number, height: number, length: number, shift: number, color: string, sharp: boolean?)
	for x = 0, WIDTH - 2, 2 do
		local wave = math.sin((x + shift) / length * math.pi * 2)
		local rise = if sharp then 1 - math.abs(((x + shift) / length) % 1 * 2 - 1) else (wave + 1) / 2
		local top = base - math.floor(rise * height + 0.5)
		paint(x, top, 2, HEIGHT - top, color)
	end
end

local function disc(paint: Paint, cx: number, cy: number, r: number, color: string, gaps: boolean?)
	for y = -r, r - 1 do
		local half = math.floor(math.sqrt(r * r - (y + 0.5) * (y + 0.5)) + 0.5)
		if half > 0 and not (gaps and y > 0 and y % 4 == 0) then
			paint(cx - half, cy + y, half * 2, 1, color)
		end
	end
end

local function cloud(paint: Paint, x: number, y: number, color: string)
	paint(x + 4, y, 8, 2, color)
	paint(x + 1, y + 2, 16, 2, color)
	paint(x, y + 4, 20, 2, color)
end

local function pine(paint: Paint, x: number, ground: number, size: number, color: string, trunk: string)
	paint(x - 1, ground - 2, 2, 4, trunk)
	for i = 0, size - 1 do
		local half = size - i - (if i % 3 == 2 then 1 else 0)
		paint(x - half, ground - 4 - i * 2, half * 2, 2, color)
	end
end

local function twice(body: (shift: number) -> ())
	body(0)
	body(WIDTH)
end

local SCENES: { [string]: string } = {
	ocean = picture(function(paint, group, some)
		bands(paint, 0, 56, { "#4aa8e8", "#66b8ee", "#86c9f3", "#a9dbf7", "#cdeafa" })
		disc(paint, 118, 20, 9, "#fff2b0")
		disc(paint, 118, 20, 7, "#ffe27a")
		group("clouds", function()
			twice(function(shift)
				cloud(paint, shift + 14, 14, "#ffffff")
				cloud(paint, shift + 70, 26, "#eef8ff")
				cloud(paint, shift + 128, 36, "#ffffff")
			end)
		end)
		bands(paint, 56, HEIGHT, { "#2f86cf", "#2878c0", "#216aae", "#1a5c9b", "#144e87" })
		group("bob", function()
			paint(48, 58, 22, 2, "#8a4b2a")
			paint(50, 60, 18, 2, "#6f3a20")
			paint(58, 42, 1, 16, "#5b2f1a")
			for i = 0, 6 do
				paint(60, 43 + i * 2, 2 + i, 2, "#ffffff")
				paint(57 - i // 2, 45 + i * 2, 1 + i // 2, 2, "#ffd9c2")
			end
		end)
		for row = 0, 5 do
			group(if row % 2 == 0 then "waves" else "waves-back", function()
				for _ = 1, 9 do
					local x, w = some(0, WIDTH - 14), some(5, 12)
					twice(function(shift)
						paint(shift + x, 61 + row * 7, w, 1, if row < 3 then "#9fd4f5" else "#4f9fdc")
						paint(shift + x + 2, 60 + row * 7, w - 4, 1, "#d8f0ff")
					end)
				end
			end)
		end
	end),
	forest = picture(function(paint, group, some)
		bands(paint, 0, 84, { "#8fd3c0", "#a6dec3", "#bfe8c6", "#d8f1cd" })
		disc(paint, 36, 22, 8, "#fff6c2")
		ridge(paint, 62, 16, 90, 10, "#86bf95")
		ridge(paint, 70, 14, 64, 40, "#5fa276")
		for x = 4, WIDTH, 11 do
			pine(paint, x + some(0, 4), 76 + some(0, 3), some(6, 9), "#3f8259", "#4c3a28")
		end
		ridge(paint, 86, 6, 120, 0, "#2f6b45")
		group("sway", function()
			for x = 0, WIDTH, 19 do
				pine(paint, x + some(0, 6), 92 + some(0, 4), some(10, 14), "#1f5435", "#3a2b1d")
			end
		end)
		paint(0, 95, WIDTH, 5, "#173f28")
		group("fall", function()
			for i = 1, 18 do
				local x, y = some(0, WIDTH), some(0, HEIGHT - 1)
				for _, shift in { 0, -HEIGHT } do
					paint(x, y + shift, 2, 1, if i % 3 == 0 then "#e8a63c" else "#b8dc6a")
				end
			end
		end)
	end),
	sunset = picture(function(paint, group, some)
		bands(paint, 0, 64, { "#3b2160", "#6a2c70", "#a03a6f", "#d9535f", "#f27a4d", "#f9a852", "#fccb6b" })
		disc(paint, 80, 50, 20, "#ffe08a", true)
		group("birds", function()
			for _, at in { { 30, 22 }, { 38, 18 }, { 46, 23 }, { 112, 14 }, { 120, 18 } } do
				paint(at[1], at[2], 2, 1, "#2a1540")
				paint(at[1] + 2, at[2] + 1, 1, 1, "#2a1540")
				paint(at[1] + 3, at[2], 2, 1, "#2a1540")
			end
		end)
		ridge(paint, 66, 22, 74, 30, "#7a2f63", true)
		ridge(paint, 68, 14, 46, 8, "#55224f", true)
		bands(paint, 68, HEIGHT, { "#b5476a", "#8d3a69", "#672e62", "#482456" })
		for row = 0, 6 do
			group(if row % 2 == 0 then "shimmer" else "shimmer-late", function()
				local half = 18 - row * 2
				paint(80 - half + some(-2, 2), 70 + row * 4, half * 2, 1, "#ffd07a")
				paint(some(4, 50), 71 + row * 4, some(6, 14), 1, "#e0708a")
				paint(some(104, 140), 71 + row * 4, some(6, 14), 1, "#e0708a")
			end)
		end
	end),
	berry = picture(function(paint, group, some)
		bands(paint, 0, 90, { "#f7a8cf", "#f9b9d6", "#fbcadf", "#fddbe8", "#feeaf1" })
		-- A mountain with snow on it.
		for y = 0, 41 do
			local half = 5 + y
			paint(104 - half, 32 + y, half * 2, 1, if y < 10 + (y * 7) % 5 then "#ffffff" else "#b58ac0")
		end
		ridge(paint, 78, 8, 100, 20, "#c77fa8")
		ridge(paint, 88, 8, 130, 70, "#8d5a94")
		-- The tree.
		paint(34, 58, 5, 32, "#5a3340")
		paint(26, 62, 9, 2, "#5a3340")
		paint(38, 56, 12, 2, "#5a3340")
		group("sway", function()
			for _, at in { { 36, 40, 15 }, { 22, 50, 10 }, { 52, 48, 11 }, { 38, 54, 9 } } do
				disc(paint, at[1], at[2], at[3], "#f07fb4")
				disc(paint, at[1] - 2, at[2] - 3, at[3] - 4, "#f9a5cc")
			end
			for _ = 1, 26 do
				paint(some(16, 58), some(28, 58), 2, 1, "#ffe1ee")
			end
		end)
		paint(0, 92, WIDTH, 8, "#6d4479")
		group("fall", function()
			for i = 1, 24 do
				local x, y = some(0, WIDTH), some(0, HEIGHT - 1)
				for _, shift in { 0, -HEIGHT } do
					paint(x, y + shift, 2, 1, if i % 2 == 0 then "#ffffff" else "#f07fb4")
				end
			end
		end)
	end),
	sand = picture(function(paint, group, some)
		bands(paint, 0, 84, { "#7cc4d8", "#a5d3cf", "#cfe0bf", "#f1e2ae", "#f8d592" })
		disc(paint, 44, 24, 9, "#fff3c4")
		group("clouds", function()
			twice(function(shift)
				cloud(paint, shift + 70, 14, "#f8f4e0")
				cloud(paint, shift + 132, 26, "#f8f4e0")
			end)
		end)
		for y = 0, 27 do
			paint(112 - y, 40 + y, y, 1, "#e0aa5c")
			paint(112, 40 + y, y, 1, "#b87f3e")
			if y < 16 then
				paint(142 - y, 52 + y, y, 1, "#d79f52")
				paint(142, 52 + y, y, 1, "#ad7437")
			end
		end
		ridge(paint, 74, 9, 110, 0, "#e8b765")
		ridge(paint, 84, 10, 84, 50, "#d59c4c")
		for _, at in { { 28, 84, 14 }, { 62, 88, 9 } } do
			local x, ground, tall = at[1], at[2], at[3]
			paint(x, ground - tall, 3, tall + 2, "#3f8a55")
			paint(x - 4, ground - tall + 4, 2, 5, "#3f8a55")
			paint(x - 2, ground - tall + 7, 2, 2, "#3f8a55")
			paint(x + 5, ground - tall + 2, 2, 5, "#3f8a55")
			paint(x + 3, ground - tall + 5, 2, 2, "#3f8a55")
		end
		ridge(paint, 96, 7, 140, 90, "#b97e39")
		group("waves", function()
			for _ = 1, 16 do
				local x, y, w = some(0, WIDTH - 8), some(66, 98), some(3, 7)
				twice(function(shift)
					paint(shift + x, y, w, 1, "#f9dfa0")
				end)
			end
		end)
	end),
	night = picture(function(paint, group, some)
		bands(paint, 0, HEIGHT, { "#0c0f2e", "#12163d", "#1a1d4e", "#26255f", "#352d70", "#473782" })
		for i, class in { "shimmer", "shimmer-late" } do
			group(class, function()
				for n = 1, 26 do
					local size = if n % 9 == 0 then 2 else 1
					paint(some(0, WIDTH - 2), some(0, 58), size, size, if i == 1 then "#ffffff" else "#b9c4ff")
				end
			end)
		end
		disc(paint, 122, 20, 10, "#f5f0d0")
		paint(116, 15, 3, 3, "#ddd6ae")
		paint(124, 22, 4, 3, "#ddd6ae")
		paint(121, 12, 2, 2, "#ddd6ae")
		group("comet", function()
			paint(20, 10, 2, 1, "#ffffff")
			paint(14, 9, 6, 1, "#a9b4ff")
		end)
		local windows: { { number } } = {}
		for _, row in { { 60, 14, "#1c1b45" }, { 74, 18, "#100f2b" } } do
			local x = 0
			while x < WIDTH do
				local w = some(9, 16)
				local top = row[1] :: number + some(0, row[2] :: number)
				paint(x, top, w, HEIGHT - top, row[3] :: string)
				if some(0, 3) == 0 then
					paint(x + w // 2, top - 5, 1, 5, row[3] :: string)
				end
				for wy = top + 3, HEIGHT - 4, 5 do
					for wx = x + 2, x + w - 3, 4 do
						if some(0, 2) == 0 then
							table.insert(windows, { wx, wy })
						end
					end
				end
				x += w + 1
			end
		end
		for n, at in windows do
			if n % 5 ~= 0 then
				paint(at[1], at[2], 2, 2, "#ffcf6b")
			end
		end
		group("shimmer-late", function()
			for n, at in windows do
				if n % 5 == 0 then
					paint(at[1], at[2], 2, 2, "#ffe7ae")
				end
			end
		end)
	end),
}

return SCENES
