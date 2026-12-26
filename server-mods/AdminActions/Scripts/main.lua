-- AdminActions v011
-- Hollow Valley live player actions: admin slay, player self-slay (v006) and
-- group teleport (v007).
-- Slay remains the proven zero-health admin action.
-- v005 adds SetSmited() before the proven zero-health Slay fallback.
-- v006 adds the self_slay verb: the same zero-health path, no smite effect.
-- v008 adds private_message: a private line in one player's chat box, or an
-- on-screen notification, sent by the game itself (no remote console). The text
-- arrives hex-encoded so quotes and commas survive the bridge. message_probe
-- logs the candidate functions and their parameters for an in-game test.
-- v009 adds Dino Care (roadmap #32): self_heal sets the player's own live
-- dinosaur to full health, and unstuck lifts it and nudges it to the nearest
-- clear spot. Price, cooldown and the recent-combat lockout are decided by the
-- automation service before the command is queued. Both need an in-game test.
-- v010 adds teleport_point X Y Z (Roadmap 2 #35 spawn choice, #46 Arena
-- Nights): move the player's own live dinosaur to an exact spot staff saved
-- by standing on it, so the height is real. Each try is lifted a little and
-- spread around the spot (a random start in the ring) so several players sent
-- to the same spot don't land on each other. Needs an in-game test.
-- v011 adds self_feed (food and water to full) and self_diet FULL (raise all
-- three nutrients to a full bar, sized to growth) for Dino Care. Both check that
-- the game kept the new values. Both need an in-game test.
-- v007 adds the teleport_to verb: move the player's live dinosaur next to
-- another connected player's live dinosaur. Eligibility (same website group,
-- Valley Coin cost) is decided by the automation service before queueing.

local MOD_NAME    = "AdminActions"
local MOD_VERSION = "v011"

local function resolveModRoot()
    local source = debug.getinfo(1, "S").source or ""
    if source:sub(1, 1) == "@" then source = source:sub(2) end
    source = source:gsub("\\", "/")
    return source:match("^(.*)/Scripts/[^/]+$")
end

local MOD_ROOT = assert(resolveModRoot(), "AdminActions cannot resolve its Scripts directory")
local MODS_ROOT = assert(MOD_ROOT:match("^(.*)/[^/]+$"), "AdminActions cannot resolve Mods directory")
local SAVED_DIR    = MOD_ROOT .. "/Saved"
local INBOX_PATH   = SAVED_DIR .. "/inbox.ndjson"
local RELOAD_FLAG  = SAVED_DIR .. "/reload.flag"
local LIGHTNING_PROBE_FLAG = SAVED_DIR .. "/lightning-probe.flag"
local RESULTS_FILE = MODS_ROOT .. "/CommandBridge/Saved/results.ndjson"
local REQUESTS_DIR = SAVED_DIR .. "/requests"

local POLL_INTERVAL_MS = 1000
local PROBE_MAX_LOG_MATCHES = 300
local PROBE_MAX_CLASS_FUNCTIONS = 80
local PROBE_KEYWORDS = {"lightning", "thunder", "storm", "weather", "strike", "smite"}
local SIGNATURE_TARGETS = {
    ["Smite"] = true,
    ["ServerSmite"] = true,
    ["SetSmited"] = true,
    ["IsThunderstorm"] = true,
    ["SetWeather"] = true,
}

local function log(msg)
    print(string.format("[%s] %s\n", MOD_NAME, tostring(msg)))
end

local function fileExists(path)
    local f = io.open(path, "rb")
    if f == nil then return false end
    f:close()
    return true
end

local function readAll(path)
    local f = io.open(path, "rb")
    if f == nil then return nil end
    local body = f:read("*a")
    f:close()
    return body
end

local function appendLine(path, line)
    local f = io.open(path, "ab")
    if f == nil then return false end
    local wrote = f:write((line or "") .. "\n")
    local closed = f:close()
    return wrote ~= nil and closed ~= nil
end

local function consumeFlag(path)
    local f = io.open(path, "rb")
    if f == nil then return nil end
    local body = f:read("*a") or ""
    f:close()
    os.remove(path)
    body = body:gsub("^%s+", ""):gsub("%s+$", "")
    return body ~= "" and body or nil
end

local function ensureDir(path)
    local winPath = tostring(path):gsub("/", "\\")
    os.execute('mkdir "' .. winPath .. '" 2>nul')
end

local function jsonEscape(s)
    s = tostring(s or "")
    return s:gsub("\\", "\\\\")
        :gsub('"', '\\"')
        :gsub("\n", "\\n")
        :gsub("\r", "\\r")
        :gsub("\t", "\\t")
end

local function jsonReadString(body, key)
    return string.match(body or "", '"' .. key .. '"%s*:%s*"([^"]*)"')
end

local function validSteamId(steam)
    return type(steam) == "string" and steam:match("^%d%d%d%d%d%d%d%d%d%d%d%d%d%d%d%d%d$") ~= nil
end

local function findGameMode()
    local candidates = {"BP_SurvivalGameMode_C","TISurvivalGameMode","TIGameModeBase","GameModeBase"}
    for _, name in ipairs(candidates) do
        local gm
        pcall(function() gm = FindFirstOf(name) end)
        if gm ~= nil then return gm end
    end
    return nil
end

local function livePawnFromCtrl(ctrl)
    if ctrl == nil then return nil end
    local pawn
    pcall(function() pawn = ctrl:K2_GetPawn() end)
    if pawn == nil then return nil end
    local addr
    pcall(function() addr = pawn:GetAddress() end)
    if addr == nil or addr == 0 then return nil end
    return pawn
end

local function describePawn(pawn)
    local species = "dinosaur"
    local growth = nil
    pcall(function()
        local full = pawn:GetClass():GetFullName()
        species = ((full and full:match("BP_(.-)%.")) or "dinosaur"):gsub("_C$", "")
    end)
    pcall(function() growth = pawn:GetGrowth() end)

    local growthText = ""
    if tonumber(growth) ~= nil then
        local pct = tonumber(growth)
        if pct <= 1.5 then pct = pct * 100 end
        growthText = string.format(" at %.0f%% growth", pct)
    end
    return species, growthText
end

local function probeNameMatches(name)
    local lower = string.lower(tostring(name or ""))
    for _, keyword in ipairs(PROBE_KEYWORDS) do
        if lower:find(keyword, 1, true) ~= nil then
            return true, keyword
        end
    end
    return false, nil
end

local function safeObjectName(obj)
    if obj == nil then return nil end
    local value = nil
    pcall(function()
        local fname = obj:GetFName()
        if fname ~= nil then value = fname:ToString() end
    end)
    return value
end

local function safeClassName(obj)
    if obj == nil then return nil end
    local value = nil
    pcall(function()
        local cls = obj:GetClass()
        if cls ~= nil then
            local fname = cls:GetFName()
            if fname ~= nil then value = fname:ToString() end
        end
    end)
    return value
end

local function safeFullName(obj)
    if obj == nil then return nil end
    local value = nil
    pcall(function() value = obj:GetFullName() end)
    return value
end

local function safePropertyTypeName(prop)
    if prop == nil then return "unknown" end
    local value = nil
    pcall(function()
        local cls = prop:GetClass()
        if cls ~= nil then
            local fname = cls:GetFName()
            if fname ~= nil then value = fname:ToString() end
        end
    end)
    return value or "unknown"
end

local function safePropertyObjectClass(prop)
    if prop == nil then return nil end
    local value = nil
    pcall(function()
        if prop.IsA ~= nil and PropertyTypes ~= nil and PropertyTypes.ObjectProperty ~= nil
            and prop:IsA(PropertyTypes.ObjectProperty) and prop.GetPropertyClass ~= nil then
            local cls = prop:GetPropertyClass()
            if cls ~= nil then value = cls:GetFullName() end
        end
    end)
    return value
end

local function logFunctionSignature(fn)
    if fn == nil then return end

    local fnName = safeObjectName(fn)
    if not SIGNATURE_TARGETS[tostring(fnName or "")] then return end

    local fnFull = safeFullName(fn) or tostring(fnName or "unknown")
    local flags = nil
    pcall(function() flags = fn:GetFunctionFlags() end)
    log(string.format(
        "LightningProbe SIGNATURE function=%s flags=%s",
        tostring(fnFull), tostring(flags)
    ))

    local index = 0
    local ok, err = pcall(function()
        fn:ForEachProperty(function(prop)
            index = index + 1
            local propName = safeObjectName(prop) or "unknown"
            local propType = safePropertyTypeName(prop)
            local propFull = nil
            pcall(function() propFull = prop:GetFullName() end)
            local objectClass = safePropertyObjectClass(prop)
            log(string.format(
                "LightningProbe PARAM function=%s index=%d name=%s type=%s objectClass=%s full=%s",
                tostring(fnName or "unknown"),
                index,
                tostring(propName),
                tostring(propType),
                tostring(objectClass or ""),
                tostring(propFull or "")
            ))
            return false
        end)
    end)

    if not ok then
        log(string.format(
            "LightningProbe SIGNATURE_ERROR function=%s error=%s",
            tostring(fnFull), tostring(err)
        ))
    elseif index == 0 then
        log(string.format(
            "LightningProbe PARAM function=%s count=0",
            tostring(fnName or "unknown")
        ))
    end
end

local function isStructLikeClassKind(kind)
    kind = tostring(kind or "")
    return kind == "Class" or kind == "BlueprintGeneratedClass" or kind == "DynamicClass"
end

local function runLightningProbe()
    if ForEachUObject == nil then
        log("Lightning probe unavailable: ForEachUObject is not exposed by this UE4SS build")
        return
    end

    local started = os.clock()
    local scanned = 0
    local matched = 0
    local logged = 0
    local classesExpanded = 0
    local functionsLogged = 0
    local seen = {}

    local function emit(kind, shortName, fullName, source)
        local key = tostring(fullName or shortName or "")
        if key == "" or seen[key] then return end
        seen[key] = true
        matched = matched + 1
        if logged >= PROBE_MAX_LOG_MATCHES then return end
        logged = logged + 1
        log(string.format(
            "LightningProbe match=%d kind=%s name=%s source=%s full=%s",
            logged,
            tostring(kind or "unknown"),
            tostring(shortName or "unknown"),
            tostring(source or "registry"),
            tostring(fullName or "unknown")
        ))
    end

    log("LightningProbe START keywords=lightning,thunder,storm,weather,strike,smite")

    local scanOk, scanErr = pcall(function()
        ForEachUObject(function(obj)
            scanned = scanned + 1

            local shortName = safeObjectName(obj)
            if shortName == nil then return end

            local nameMatch = probeNameMatches(shortName)
            if not nameMatch then return end

            local kind = safeClassName(obj)
            local fullName = safeFullName(obj)
            emit(kind, shortName, fullName, "registry")

            if kind == "Function" and SIGNATURE_TARGETS[tostring(shortName)] then
                logFunctionSignature(obj)
            end

            if isStructLikeClassKind(kind) and classesExpanded < 40 then
                classesExpanded = classesExpanded + 1
                local perClass = 0
                pcall(function()
                    obj:ForEachFunction(function(fn)
                        if perClass >= PROBE_MAX_CLASS_FUNCTIONS then return true end
                        perClass = perClass + 1

                        local fnName = safeObjectName(fn)
                        local fnFull = safeFullName(fn)
                        local fnKind = safeClassName(fn) or "Function"
                        emit(fnKind, fnName, fnFull, "class-function")
                        if SIGNATURE_TARGETS[tostring(fnName or "")] then
                            logFunctionSignature(fn)
                        end
                        functionsLogged = functionsLogged + 1
                        return false
                    end)
                end)
            end
        end)
    end)

    local elapsed = os.clock() - started
    if not scanOk then
        log("LightningProbe FAILED error=" .. tostring(scanErr))
        return
    end

    log(string.format(
        "LightningProbe DONE scanned=%d matched=%d logged=%d classesExpanded=%d functionsVisited=%d elapsedCpu=%.3fs",
        scanned, matched, logged, classesExpanded, functionsLogged, elapsed
    ))
    if matched > logged then
        log(string.format(
            "LightningProbe NOTE %d additional unique matches were suppressed by the log cap",
            matched - logged
        ))
    end
end

-- opts.playerInitiated: the player asked to slay their own dinosaur from the
-- website (self_slay). It skips the smite effect and labels the result so staff
-- records can tell it apart from an admin slay. Eligibility (cooldown, recent
-- combat) is decided by the automation service before the command is queued.
local function cmdSlay(steam, opts)
    opts = opts or {}
    local label = opts.playerInitiated and "Self-slay" or "Slay"
    if not validSteamId(steam) then return false, "invalid Steam ID" end

    local gm = findGameMode()
    if gm == nil then return false, "Server not ready." end

    local ctrl
    pcall(function() ctrl = gm:GetControllerBySteamId(steam) end)
    if ctrl == nil then return false, "Player is not connected to the server." end

    local pawn = livePawnFromCtrl(ctrl)
    if pawn == nil then return false, "Player does not have a live dinosaur." end

    local species, growthText = describePawn(pawn)
    local healthBefore = nil
    pcall(function() healthBefore = pawn:GetHealth() end)

    local smited, smiteErr = true, nil
    if not opts.playerInitiated then
        smited, smiteErr = pcall(function() pawn:SetSmited() end)
    end
    if opts.playerInitiated then
        log(string.format("Self-slay requested by player steam=%s species=%s", steam, species))
    elseif smited then
        log(string.format(
            "Slay smite fired steam=%s species=%s",
            steam, species
        ))
    else
        log(string.format(
            "Slay smite failed steam=%s species=%s error=%s; continuing with zero-health fallback",
            steam, species, tostring(smiteErr)
        ))
    end

    local applied, applyErr = pcall(function() pawn:SetHealth(0) end)
    if not applied then
        return false, label .. " write failed: " .. tostring(applyErr)
    end

    pcall(function() pawn:ForceNetUpdate() end)

    local healthAfter = nil
    pcall(function() healthAfter = pawn:GetHealth() end)
    log(string.format(
        "%s applied steam=%s species=%s healthBefore=%s healthAfter=%s",
        label, steam, species, tostring(healthBefore), tostring(healthAfter)
    ))

    return true, string.format("%s applied to %s%s.", label, species, growthText)
end

-- Offsets (Unreal units, 100 = 1 m) tried around the target, nearest first.
-- Z lifts the arrival point so the dinosaur settles onto the ground instead of
-- clipping into it. K2_TeleportTo also nudges out of collisions itself.
local TELEPORT_OFFSETS = {
    { 400, 0, 150 }, { -400, 0, 150 }, { 0, 400, 150 }, { 0, -400, 150 },
    { 800, 0, 250 }, { -800, 0, 250 }, { 0, 800, 250 }, { 0, -800, 250 },
}
local TELEPORT_ARRIVAL_TOLERANCE = 1500

local function actorLocation(pawn)
    local loc
    pcall(function() loc = pawn:K2_GetActorLocation() end)
    if loc == nil then return nil end
    local x, y, z = tonumber(loc.X), tonumber(loc.Y), tonumber(loc.Z)
    if x == nil or y == nil or z == nil then return nil end
    return { X = x, Y = y, Z = z }
end

local function distance(a, b)
    local dx, dy, dz = a.X - b.X, a.Y - b.Y, a.Z - b.Z
    return math.sqrt(dx * dx + dy * dy + dz * dz)
end

local function livePawnForSteam(gm, steam)
    local ctrl
    pcall(function() ctrl = gm:GetControllerBySteamId(steam) end)
    if ctrl == nil then return nil, "offline" end
    local pawn = livePawnFromCtrl(ctrl)
    if pawn == nil then return nil, "no_dino" end
    return pawn, nil
end

local function cmdTeleportTo(steam, targetSteam)
    if not validSteamId(steam) then return false, "invalid Steam ID" end
    if not validSteamId(targetSteam) then return false, "invalid target Steam ID" end
    if steam == targetSteam then return false, "You cannot teleport to yourself." end

    local gm = findGameMode()
    if gm == nil then return false, "Server not ready." end

    local pawn, pawnErr = livePawnForSteam(gm, steam)
    if pawn == nil then
        return false, pawnErr == "offline" and "You are not connected to the server."
            or "You do not have a live dinosaur."
    end
    local target, targetErr = livePawnForSteam(gm, targetSteam)
    if target == nil then
        return false, targetErr == "offline" and "Your group member is not connected to the server."
            or "Your group member does not have a live dinosaur."
    end

    local from = actorLocation(pawn)
    local anchor = actorLocation(target)
    if from == nil or anchor == nil then return false, "Could not read dinosaur positions." end

    local rotation
    pcall(function() rotation = pawn:K2_GetActorRotation() end)
    rotation = rotation or { Pitch = 0, Yaw = 0, Roll = 0 }

    local species = describePawn(pawn)
    for index, offset in ipairs(TELEPORT_OFFSETS) do
        local dest = { X = anchor.X + offset[1], Y = anchor.Y + offset[2], Z = anchor.Z + offset[3] }
        local moved = false
        local callOk, callErr = pcall(function() moved = pawn:K2_TeleportTo(dest, rotation) end)
        if not callOk then
            log(string.format("Teleport K2_TeleportTo error steam=%s attempt=%d error=%s", steam, index, tostring(callErr)))
        end
        pcall(function() pawn:ForceNetUpdate() end)
        local arrived = actorLocation(pawn)
        if arrived ~= nil and distance(arrived, anchor) <= TELEPORT_ARRIVAL_TOLERANCE then
            log(string.format(
                "Teleport applied steam=%s target=%s species=%s attempt=%d travelled=%.0f returned=%s",
                steam, targetSteam, species, index, distance(from, arrived), tostring(moved)
            ))
            return true, string.format("Teleported your %s to your group member.", species)
        end
    end

    log(string.format("Teleport failed steam=%s target=%s species=%s: no attempt arrived", steam, targetSteam, species))
    return false, "Teleport failed: no clear spot near your group member. You were not moved."
end

-- ---------- teleport to a saved point (v010) ----------

local POINT_OFFSETS = {
    { 0, 0, 150 }, { 700, 0, 200 }, { 0, 700, 200 }, { -700, 0, 200 }, { 0, -700, 200 },
    { 500, 500, 200 }, { -500, 500, 200 }, { 500, -500, 200 }, { -500, -500, 200 },
    { 1400, 0, 300 }, { 0, 1400, 300 }, { -1400, 0, 300 }, { 0, -1400, 300 },
}
local POINT_ARRIVAL_TOLERANCE = 2500
local POINT_LIMIT = 10000000
pcall(function() math.randomseed(os.time()) end)

local function cmdTeleportPoint(steam, xs, ys, zs)
    if not validSteamId(steam) then return false, "invalid Steam ID" end
    local x, y, z = tonumber(xs), tonumber(ys), tonumber(zs)
    if x == nil or y == nil or z == nil or math.abs(x) > POINT_LIMIT or math.abs(y) > POINT_LIMIT or math.abs(z) > 1000000 then
        return false, "invalid position"
    end
    local gm = findGameMode()
    if gm == nil then return false, "Server not ready." end
    local pawn, pawnErr = livePawnForSteam(gm, steam)
    if pawn == nil then
        return false, pawnErr == "offline" and "You are not connected to the server." or "You do not have a live dinosaur."
    end
    local from = actorLocation(pawn)
    local anchor = { X = x, Y = y, Z = z }
    local rotation
    pcall(function() rotation = pawn:K2_GetActorRotation() end)
    rotation = rotation or { Pitch = 0, Yaw = 0, Roll = 0 }
    local species = describePawn(pawn)
    local first = math.random(1, #POINT_OFFSETS)
    for n = 0, #POINT_OFFSETS - 1 do
        local index = ((first - 1 + n) % #POINT_OFFSETS) + 1
        local offset = POINT_OFFSETS[index]
        local dest = { X = x + offset[1], Y = y + offset[2], Z = z + offset[3] }
        local callOk, callErr = pcall(function() pawn:K2_TeleportTo(dest, rotation) end)
        if not callOk then
            log(string.format("TeleportPoint K2_TeleportTo error steam=%s attempt=%d error=%s", steam, n + 1, tostring(callErr)))
        end
        pcall(function() pawn:ForceNetUpdate() end)
        local arrived = actorLocation(pawn)
        if arrived ~= nil and distance(arrived, anchor) <= POINT_ARRIVAL_TOLERANCE then
            log(string.format("TeleportPoint applied steam=%s species=%s attempt=%d travelled=%.0f",
                steam, species, n + 1, from and distance(from, arrived) or -1))
            return true, string.format("Moved your %s.", species)
        end
    end
    log(string.format("TeleportPoint failed steam=%s species=%s: no attempt arrived", steam, species))
    return false, "Move failed: no clear spot at the destination. You were not moved."
end

-- ---------- Dino Care (v009) ----------

local function maxHealthOf(pawn)
    local value
    for _, fn in ipairs({ "GetMaxHealth", "GetHealthMax" }) do
        pcall(function() value = pawn[fn](pawn) end)
        value = tonumber(value)
        if value ~= nil and value > 0 then return value end
    end
    return nil
end

local function cmdSelfHeal(steam)
    if not validSteamId(steam) then return false, "invalid Steam ID" end
    local gm = findGameMode()
    if gm == nil then return false, "Server not ready." end
    local pawn, pawnErr = livePawnForSteam(gm, steam)
    if pawn == nil then
        return false, pawnErr == "offline" and "You are not connected to the server." or "You do not have a live dinosaur."
    end
    local maxHealth = maxHealthOf(pawn)
    if maxHealth == nil then return false, "Could not read your dinosaur's maximum health; nothing changed." end
    local before
    pcall(function() before = tonumber(pawn:GetHealth()) end)
    if before ~= nil and before >= maxHealth then return false, "Your dinosaur is already at full health." end
    local applied, applyErr = pcall(function() pawn:SetHealth(maxHealth) end)
    if not applied then return false, "Heal write failed: " .. tostring(applyErr) end
    pcall(function() pawn:ForceNetUpdate() end)
    local after
    pcall(function() after = tonumber(pawn:GetHealth()) end)
    local species = describePawn(pawn)
    log(string.format("Self-heal applied steam=%s species=%s before=%s after=%s max=%s",
        steam, species, tostring(before), tostring(after), tostring(maxHealth)))
    if after == nil or after < maxHealth * 0.99 then return false, "The game did not keep the new health value." end
    return true, string.format("Healed your %s to full health.", species)
end

-- Straight up first, then a ring around the dinosaur, each lifted so it can
-- settle onto the ground. A move counts only when the dinosaur really moved.
local UNSTUCK_OFFSETS = {
    { 0, 0, 300 }, { 600, 0, 300 }, { -600, 0, 300 }, { 0, 600, 300 }, { 0, -600, 300 },
    { 1200, 0, 500 }, { -1200, 0, 500 }, { 0, 1200, 500 }, { 0, -1200, 500 },
}
local UNSTUCK_MIN_MOVE = 100
local UNSTUCK_MAX_MOVE = 2500

local function cmdUnstuck(steam)
    if not validSteamId(steam) then return false, "invalid Steam ID" end
    local gm = findGameMode()
    if gm == nil then return false, "Server not ready." end
    local pawn, pawnErr = livePawnForSteam(gm, steam)
    if pawn == nil then
        return false, pawnErr == "offline" and "You are not connected to the server." or "You do not have a live dinosaur."
    end
    local from = actorLocation(pawn)
    if from == nil then return false, "Could not read your dinosaur's position." end
    local rotation
    pcall(function() rotation = pawn:K2_GetActorRotation() end)
    rotation = rotation or { Pitch = 0, Yaw = 0, Roll = 0 }
    local species = describePawn(pawn)
    for index, offset in ipairs(UNSTUCK_OFFSETS) do
        local dest = { X = from.X + offset[1], Y = from.Y + offset[2], Z = from.Z + offset[3] }
        local callOk, callErr = pcall(function() pawn:K2_TeleportTo(dest, rotation) end)
        if not callOk then
            log(string.format("Unstuck K2_TeleportTo error steam=%s attempt=%d error=%s", steam, index, tostring(callErr)))
        end
        pcall(function() pawn:ForceNetUpdate() end)
        local arrived = actorLocation(pawn)
        if arrived ~= nil then
            local moved = distance(from, arrived)
            if moved >= UNSTUCK_MIN_MOVE and moved <= UNSTUCK_MAX_MOVE then
                log(string.format("Unstuck applied steam=%s species=%s attempt=%d moved=%.0f", steam, species, index, moved))
                return true, string.format("Moved your %s %.0f m to a clear spot.", species, moved / 100)
            end
        end
    end
    log(string.format("Unstuck failed steam=%s species=%s: no attempt moved the dinosaur", steam, species))
    return false, "No clear spot was found nearby. You were not moved."
end

-- ---------- food, water and diet (v011) ----------

local function pawnNumber(pawn, fn)
    local value
    pcall(function() value = tonumber(pawn[fn](pawn)) end)
    return value
end

-- Fills one vital to its own maximum. Returns "full" when it was already
-- there, "filled" when the game kept the new value, or "failed".
local function fillVital(pawn, name)
    local max = pawnNumber(pawn, "GetMax" .. name)
    local before = pawnNumber(pawn, "Get" .. name)
    if max == nil or max <= 0 or before == nil then return "failed", before, before, max end
    if before >= max * 0.98 then return "full", before, before, max end
    pcall(function() pawn["Set" .. name](pawn, max) end)
    local after = pawnNumber(pawn, "Get" .. name)
    if after == nil or after < max * 0.95 then return "failed", before, after, max end
    return "filled", before, after, max
end

local function cmdSelfFeed(steam)
    if not validSteamId(steam) then return false, "invalid Steam ID" end
    local gm = findGameMode()
    if gm == nil then return false, "Server not ready." end
    local pawn, pawnErr = livePawnForSteam(gm, steam)
    if pawn == nil then
        return false, pawnErr == "offline" and "You are not connected to the server." or "You do not have a live dinosaur."
    end
    local species = describePawn(pawn)
    local food, foodBefore, foodAfter, foodMax = fillVital(pawn, "Hunger")
    local water, waterBefore, waterAfter, waterMax = fillVital(pawn, "Thirst")
    pcall(function() pawn:ForceNetUpdate() end)
    log(string.format("Self-feed steam=%s species=%s food=%s %s->%s/%s water=%s %s->%s/%s", steam, species,
        food, tostring(foodBefore), tostring(foodAfter), tostring(foodMax),
        water, tostring(waterBefore), tostring(waterAfter), tostring(waterMax)))
    if food == "full" and water == "full" then return false, "Your dinosaur is already full and hydrated." end
    if food == "failed" or water == "failed" then
        return false, "The game did not keep the new food and water levels."
    end
    return true, string.format("Your %s is full and hydrated.", species)
end

local DIET_FIELDS = { "CarbValue", "ProteinValue", "LipidValue" }
local DIET_MAX_FULL = 9999

local function dietValues(pawn)
    local struct
    pcall(function() struct = pawn.NutrientsStruct end)
    if struct == nil then return nil end
    local values = {}
    for _, field in ipairs(DIET_FIELDS) do
        local value
        pcall(function() value = tonumber(struct[field]) end)
        if value == nil then return nil end
        values[field] = value
    end
    return values, struct
end

-- Raises each nutrient to a full bar and never lowers one. A bar grows with the
-- dinosaur, so fullAtAdult is scaled by growth.
local function cmdSelfDiet(steam, fullAtAdult)
    if not validSteamId(steam) then return false, "invalid Steam ID" end
    local full = tonumber(fullAtAdult)
    if full == nil or full < 1 or full > DIET_MAX_FULL then return false, "invalid diet amount" end
    local gm = findGameMode()
    if gm == nil then return false, "Server not ready." end
    local pawn, pawnErr = livePawnForSteam(gm, steam)
    if pawn == nil then
        return false, pawnErr == "offline" and "You are not connected to the server." or "You do not have a live dinosaur."
    end
    local growth = pawnNumber(pawn, "GetGrowth")
    if growth == nil or growth <= 0 then return false, "Could not read your dinosaur's growth; nothing changed." end
    if growth > 1.5 then growth = growth / 100 end
    full = full * math.max(0.05, math.min(1, growth))
    local before, struct = dietValues(pawn)
    if before == nil then return false, "Could not read your dinosaur's diet; nothing changed." end
    local species = describePawn(pawn)
    local needed = false
    for _, field in ipairs(DIET_FIELDS) do
        if before[field] < full * 0.95 then needed = true end
    end
    if not needed then return false, "Your dinosaur's diet is already full." end
    for _, field in ipairs(DIET_FIELDS) do
        if before[field] < full then pcall(function() struct[field] = full end) end
    end
    -- Same call DinoStorage uses when it restores a stored diet.
    pcall(function() pawn:SetNutrientsStruct(struct, true) end)
    pcall(function() pawn:ForceNetUpdate() end)
    local after = dietValues(pawn)
    local kept = after ~= nil
    for _, field in ipairs(DIET_FIELDS) do
        if after == nil or after[field] < full * 0.95 then kept = false end
        log(string.format("Self-diet steam=%s species=%s growth=%.3f %s %s->%s full=%.0f", steam, species, growth, field,
            tostring(before[field]), tostring(after and after[field]), full))
    end
    if not kept then return false, "The game did not keep the new diet." end
    return true, string.format("Topped up all three nutrients for your %s.", species)
end

-- ---------- private messages (v008) ----------

local MESSAGE_SENDER = "Hollow Valley"
local CHAT_MODE_ADMIN = 2 -- EChatMode: Spatial=0, Global=1, Admin=2, Logging=3
local MESSAGE_MAX_BYTES = 240
local MESSAGE_ROUTES = {
    chat = {"SendNewChatMessage"},
    notify = {"ClientShowNotification"},
    auto = {"SendNewChatMessage", "ClientShowNotification"},
}
local MESSAGE_PROBE_WORDS = {"chat", "message", "notif", "announce"}

local function hexDecode(hex)
    if type(hex) ~= "string" or #hex == 0 or #hex % 2 ~= 0 or #hex > MESSAGE_MAX_BYTES * 2 then return nil end
    if not hex:match("^[0-9a-fA-F]+$") then return nil end
    local text = hex:gsub("..", function(pair) return string.char(tonumber(pair, 16)) end)
    text = text:gsub("[%z\1-\31\127]", " ")
    return text
end

local function findClassFunction(obj, name)
    local cls
    pcall(function() cls = obj:GetClass() end)
    local depth = 0
    while cls ~= nil and depth < 16 do
        local found
        pcall(function()
            cls:ForEachFunction(function(fn)
                if safeObjectName(fn) == name then found = fn; return true end
                return false
            end)
        end)
        if found ~= nil then return found end
        local super
        pcall(function() super = cls:GetSuperStruct() end)
        local addr
        pcall(function() addr = super and super:GetAddress() end)
        if super == nil or addr == nil or addr == 0 then return nil end
        cls = super
        depth = depth + 1
    end
    return nil
end

local function functionParams(fn)
    local params = {}
    pcall(function()
        fn:ForEachProperty(function(prop)
            local name = safeObjectName(prop) or ""
            if name ~= "ReturnValue" then
                params[#params + 1] = { name = name, kind = safePropertyTypeName(prop) }
            end
            return false
        end)
    end)
    return params
end

local function describeParams(params)
    local parts = {}
    for _, p in ipairs(params) do parts[#parts + 1] = p.name .. ":" .. p.kind end
    return table.concat(parts, ",")
end

-- The value for one parameter, judged by its name and type. Returns nil for
-- anything unfamiliar so the caller refuses instead of guessing.
local function messageParamValue(p, text)
    local n = string.lower(p.name)
    local k = p.kind
    local isSender = n:find("sender", 1, true) ~= nil or n:find("name", 1, true) ~= nil
    if k == "TextProperty" then
        return FText(isSender and MESSAGE_SENDER or text)
    elseif k == "StrProperty" then
        if n:find("steam", 1, true) then return "0" end
        return isSender and MESSAGE_SENDER or text
    elseif k == "NameProperty" then
        return FName(isSender and MESSAGE_SENDER or text)
    elseif k == "BoolProperty" then
        return n:find("admin", 1, true) ~= nil
    elseif k == "ByteProperty" or k == "EnumProperty" then
        if n:find("mode", 1, true) or n:find("chat", 1, true) then return CHAT_MODE_ADMIN end
        return 0
    elseif k == "FloatProperty" or k == "DoubleProperty" then
        if n:find("dur", 1, true) or n:find("time", 1, true) then return 8.0 end
        return 0.0
    elseif k == "IntProperty" then
        return 0
    end
    return nil
end

local function controllerForSteam(steam)
    local gm = findGameMode()
    if gm == nil then return nil, "Server not ready." end
    local ctrl
    pcall(function() ctrl = gm:GetControllerBySteamId(steam) end)
    if ctrl == nil then return nil, "Player is not connected to the server." end
    return ctrl, nil
end

local function tryMessageRoute(ctrl, fnName, text)
    local fn = findClassFunction(ctrl, fnName)
    if fn == nil then return false, fnName .. " not found" end
    local params = functionParams(fn)
    local args = {}
    for i, p in ipairs(params) do
        local value = messageParamValue(p, text)
        if value == nil then
            log(string.format("PrivateMessage refused %s: unfamiliar parameter %s (%s)", fnName, p.name, describeParams(params)))
            return false, fnName .. " has an unfamiliar parameter"
        end
        args[i] = value
    end
    local unpackArgs = table.unpack or unpack
    local ok, err = pcall(function() ctrl[fnName](ctrl, unpackArgs(args, 1, #params)) end)
    if not ok then
        log(string.format("PrivateMessage %s error=%s params=%s", fnName, tostring(err), describeParams(params)))
        return false, fnName .. " call failed"
    end
    return true, fnName
end

local function cmdPrivateMessage(steam, hex, style)
    if not validSteamId(steam) then return false, "invalid Steam ID" end
    local text = hexDecode(hex)
    if text == nil or not text:match("%S") then return false, "invalid message text" end
    local routes = MESSAGE_ROUTES[style or "auto"]
    if routes == nil then return false, "invalid message style" end
    local ctrl, err = controllerForSteam(steam)
    if ctrl == nil then return false, err end

    local reasons = {}
    for _, fnName in ipairs(routes) do
        local ok, detail = tryMessageRoute(ctrl, fnName, text)
        if ok then
            log(string.format("PrivateMessage sent steam=%s route=%s bytes=%d", steam, detail, #text))
            return true, "sent via " .. detail
        end
        reasons[#reasons + 1] = detail
    end
    return false, "Message not sent: " .. table.concat(reasons, "; ")
end

-- Logs every chat/message/notification function on the player's controller
-- class chain with its parameters, and returns a short summary.
local function cmdMessageProbe(steam)
    if not validSteamId(steam) then return false, "invalid Steam ID" end
    local ctrl, err = controllerForSteam(steam)
    if ctrl == nil then return false, err end
    local cls
    pcall(function() cls = ctrl:GetClass() end)
    local found, depth = {}, 0
    while cls ~= nil and depth < 16 do
        local className = safeObjectName(cls) or "?"
        pcall(function()
            cls:ForEachFunction(function(fn)
                local name = safeObjectName(fn) or ""
                local lower = string.lower(name)
                for _, word in ipairs(MESSAGE_PROBE_WORDS) do
                    if lower:find(word, 1, true) then
                        local params = describeParams(functionParams(fn))
                        local flags
                        pcall(function() flags = fn:GetFunctionFlags() end)
                        log(string.format("MessageProbe class=%s function=%s flags=%s params=%s", className, name, tostring(flags), params))
                        found[#found + 1] = name .. "(" .. params .. ")"
                        break
                    end
                end
                return false
            end)
        end)
        local super, addr
        pcall(function() super = cls:GetSuperStruct() end)
        pcall(function() addr = super and super:GetAddress() end)
        if super == nil or addr == nil or addr == 0 then break end
        cls = super
        depth = depth + 1
    end
    local summary = table.concat(found, " | ")
    if #summary > 900 then summary = summary:sub(1, 900) .. "..." end
    return true, string.format("%d functions: %s", #found, summary)
end

local function handleCommand(steam, tokens)
    local verb = tokens[1] or ""
    if verb == "slay" then
        return cmdSlay(steam)
    elseif verb == "self_slay" then
        return cmdSlay(steam, { playerInitiated = true })
    elseif verb == "teleport_to" then
        return cmdTeleportTo(steam, tokens[2])
    elseif verb == "teleport_point" then
        return cmdTeleportPoint(steam, tokens[2], tokens[3], tokens[4])
    elseif verb == "self_heal" then
        return cmdSelfHeal(steam)
    elseif verb == "unstuck" then
        return cmdUnstuck(steam)
    elseif verb == "self_feed" then
        return cmdSelfFeed(steam)
    elseif verb == "self_diet" then
        return cmdSelfDiet(steam, tokens[2])
    elseif verb == "private_message" then
        return cmdPrivateMessage(steam, tokens[2], tokens[3])
    elseif verb == "message_probe" then
        return cmdMessageProbe(steam)
    elseif verb == "status" then
        return true, string.format("AdminActions %s | ready", MOD_VERSION)
    end
    return false, "unknown verb: " .. tostring(verb)
end

local function buildResult(id, steam, tokens, ok, msg)
    local argsJson = "["
    for i, token in ipairs(tokens or {}) do
        if i > 1 then argsJson = argsJson .. "," end
        argsJson = argsJson .. '"' .. jsonEscape(token) .. '"'
    end
    argsJson = argsJson .. "]"

    return string.format(
        '{"id":"%s","ts":%d,"source":"AdminActions","steam":"%s","args":%s,"ok":%s,"msg":"%s"}',
        jsonEscape(id), os.time(), jsonEscape(steam), argsJson,
        tostring(ok == true), jsonEscape(msg)
    )
end

local delivered = {}

local function processRecord(line)
    local id = jsonReadString(line, "id")
    if not id or #id > 100 or not id:match("^[%w_-]+$") then
        log("Invalid request ID; retaining processing file")
        return false
    end

    local steam = jsonReadString(line, "steam") or ""
    local statePath = REQUESTS_DIR .. "/" .. id
    if delivered[id] == steam then return true end

    local cached = readAll(statePath .. ".result")
    if cached then
        if cached:sub(-1) ~= "\n" or jsonReadString(cached, "id") ~= id or
            jsonReadString(cached, "steam") ~= steam then
            log("Request ID/Steam conflict id=" .. id)
            return false
        end
        if not appendLine(RESULTS_FILE, cached:gsub("[\r\n]+$", "")) then return false end
        delivered[id] = steam
        return true
    end

    if fileExists(statePath .. ".started") then
        log("Outcome unknown; refusing repeat execution id=" .. id)
        return false
    end

    local previous = readAll(RESULTS_FILE) or ""
    for result in previous:gmatch("([^\n]+)\n") do
        if jsonReadString(result, "id") == id and jsonReadString(result, "source") == "AdminActions" then
            if jsonReadString(result, "steam") ~= steam then return false end
            delivered[id] = steam
            return true
        end
    end

    local argsBlock = line:match('"args"%s*:%s*%[([^%]]*)%]')
    local tokens = {}
    if argsBlock then
        for value in argsBlock:gmatch('"([^"]*)"') do
            tokens[#tokens + 1] = value
        end
    end

    if not appendLine(statePath .. ".started", line) then return false end
    log("Processing id=" .. id .. " verb=" .. tostring(tokens[1]) .. " steam=" .. steam)

    local callOk, ok, msg = pcall(handleCommand, steam, tokens)
    if not callOk then
        log("Outcome unknown after handler error id=" .. id .. " error=" .. tostring(ok))
        return false
    end

    local result = buildResult(id, steam, tokens, ok == true, tostring(msg or ""))
    if not appendLine(statePath .. ".result", result) then return false end
    if not appendLine(RESULTS_FILE, result) then return false end

    delivered[id] = steam
    log("Result recorded id=" .. id .. " ok=" .. tostring(ok == true))
    return true
end

local function pollInbox()
    local stash = INBOX_PATH .. ".processing"

    if not fileExists(stash) then
        if not fileExists(INBOX_PATH) then return end
        if not os.rename(INBOX_PATH, stash) then return end
    end

    local body = readAll(stash)
    if body == nil then return end
    if body == "" then
        os.remove(stash)
        return
    end

    local complete = body:sub(-1) == "\n"
    for line in body:gmatch("([^\n]+)\n") do
        if line:match("%S") and not processRecord(line) then complete = false end
    end

    if complete then os.remove(stash) end
end

local function safeCall(label, fn)
    local ok, err = pcall(fn)
    if not ok then log(string.format("safeCall(%s) failed: %s", tostring(label), tostring(err))) end
end

log(string.format("Loading; version=%s", MOD_VERSION))

if LoopInGameThreadWithDelay ~= nil then
    local bootHandle
    bootHandle = LoopInGameThreadWithDelay(5000, function()
        ensureDir(SAVED_DIR)
        ensureDir(REQUESTS_DIR)
        log(string.format("Boot; version=%s inbox=%s", MOD_VERSION, INBOX_PATH))
        if bootHandle ~= nil and CancelDelayedAction ~= nil then
            pcall(function() CancelDelayedAction(bootHandle) end)
        end
    end)

    LoopInGameThreadWithDelay(POLL_INTERVAL_MS, function()
        safeCall("pollInbox", pollInbox)

        local probe = consumeFlag(LIGHTNING_PROBE_FLAG)
        if probe ~= nil then
            log("LightningProbe requested token=" .. tostring(probe))
            safeCall("lightningProbe", runLightningProbe)
        end

        local reload = consumeFlag(RELOAD_FLAG)
        if reload ~= nil and RestartCurrentMod ~= nil then
            log("RELOAD")
            RestartCurrentMod()
        end
    end)
end

log(string.format("Loaded; version=%s", MOD_VERSION))
