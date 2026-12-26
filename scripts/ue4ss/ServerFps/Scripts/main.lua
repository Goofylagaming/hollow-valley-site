-- ServerFps: measures the dedicated server's frame rate and writes a small
-- JSON file that scripts/server-fps-feeder.js forwards to the website.
-- Read-only: it never changes the game. Install under TheIsle\Binaries\Win64\ue4ss\Mods\ServerFps
-- (or wherever the other UE4SS mods such as EventAI live) and add "ServerFps : 1" to mods.txt.

local SAMPLE_MS = 250        -- read the last frame time 4 times a second
local WINDOW_SECONDS = 10    -- write one summary every 10 seconds
local OUTPUT_DIR = "..\\..\\Saved\\ServerFps\\"   -- TheIsle\Saved\ServerFps; the game runs from TheIsle\Binaries\Win64
local OUTPUT = OUTPUT_DIR .. "fps.json"

local statics = nil
local context = nil
local deltas = {}
local windowStart = os.time()

local function worldContext()
    if context ~= nil and context:IsValid() then return context end
    context = FindFirstOf("GameStateBase")
    if context ~= nil and context:IsValid() then return context end
    context = nil
    return nil
end

local function gameplayStatics()
    if statics ~= nil and statics:IsValid() then return statics end
    statics = StaticFindObject("/Script/Engine.Default__GameplayStatics")
    return statics
end

local function utcIso(seconds)
    return os.date("!%Y-%m-%dT%H:%M:%SZ", seconds)
end

local function writeSummary()
    local count = #deltas
    if count == 0 then return end
    local total, longest, shortest = 0, 0, math.huge
    for _, d in ipairs(deltas) do
        total = total + d
        if d > longest then longest = d end
        if d < shortest then shortest = d end
    end
    deltas = {}
    local avgFps = count / total
    local minFps = 1 / longest
    local maxFps = 1 / shortest
    local json = string.format(
        '{"version":1,"sampledAt":"%s","windowSeconds":%d,"samples":%d,"avgFps":%.1f,"minFps":%.1f,"maxFps":%.1f}',
        utcIso(os.time()), WINDOW_SECONDS, count, avgFps, minFps, maxFps)
    local tmp = OUTPUT .. ".tmp"
    local file = io.open(tmp, "w")
    if not file then
        os.execute('mkdir "' .. OUTPUT_DIR .. '" 2>nul')
        file = io.open(tmp, "w")
        if not file then return end
    end
    file:write(json)
    file:close()
    os.remove(OUTPUT)
    os.rename(tmp, OUTPUT)
end

LoopAsync(SAMPLE_MS, function()
    ExecuteInGameThread(function()
        local ok, delta = pcall(function()
            local world = worldContext()
            local gs = gameplayStatics()
            if world == nil or gs == nil or not gs:IsValid() then return nil end
            return gs:GetWorldDeltaSeconds(world)
        end)
        if ok and type(delta) == "number" and delta > 0 and delta < 10 then
            deltas[#deltas + 1] = delta
        end
        if os.time() - windowStart >= WINDOW_SECONDS then
            windowStart = os.time()
            pcall(writeSummary)
        end
    end)
    return false -- keep looping
end)

print("[ServerFps] loaded; writing " .. OUTPUT .. " every " .. WINDOW_SECONDS .. " s\n")
