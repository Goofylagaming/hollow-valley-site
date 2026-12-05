-- DinoStorage v009 (v008 + SetEligiblePrimeElderData two-argument fix)
-- Store/retrieve dino state across respawns.
-- All commands are Discord-only via IPC (cmd.flag).
-- IPC verbs: store, retrieve, delete, list, grant, edit, prime
--
-- Website-backed multi-slot storage with exact state round-tripping.

local MOD_NAME    = "DinoStorage"
local MOD_VERSION = "v009"

local function resolveModRoot()
    local source = ""
    pcall(function()
        source = debug.getinfo(1, "S").source or ""
    end)
    if source:sub(1, 1) == "@" then
        source = source:sub(2)
    end
    source = source:gsub("\\", "/")
    return source:match("^(.*)/Scripts/[^/]+$")
end

local MOD_ROOT      = resolveModRoot()
local MODS_ROOT     = MOD_ROOT and MOD_ROOT:match("^(.*)/DinoStorage$") or nil
local SAVED_DIR     = MOD_ROOT and (MOD_ROOT .. "/Saved") or "Mods/DinoStorage/Saved"
local STORED_DIR    = SAVED_DIR .. "/stored"
local CMD_FLAG      = SAVED_DIR .. "/cmd.flag"
local CONFIG_FILE   = SAVED_DIR .. "/config.json"
local RELOAD_FLAG   = SAVED_DIR .. "/reload.flag"
local RESULTS_FILE  = (MODS_ROOT and (MODS_ROOT .. "/CommandBridge/Saved/results.ndjson"))
    or "Mods/CommandBridge/Saved/results.ndjson"

local POLL_INTERVAL_MS   = 3000
local STORE_DELAY_MS     = 3000
local STORE_CORPSE_LIFETIME_SEC = 3600
local RETRIEVE_DELAY_MS  = 3000
local DEFERRED_MS        = 500

local function log(msg)
    print(string.format("[%s] %s\n", MOD_NAME, tostring(msg)))
end

local function transitionParkedPawnToCorpse(pawn, growth, steam)
    if pawn == nil then return false, "nil pawn" end

    local failedSteps = {}
    local function corpseStep(label, fn)
        local ok, err = pcall(fn)
        if not ok then
            failedSteps[#failedSteps + 1] = label .. ": " .. tostring(err)
        end
    end

    -- Re-assert the captured growth before death so the carcass uses the
    -- dinosaur's real size instead of the tiny/stretched transitional scale.
    corpseStep("SetGrowth", function() pawn:SetGrowth(growth or 1.0) end)
    corpseStep("SetHealth(0)", function() pawn:SetHealth(0) end)
    corpseStep("bIsDead=true", function() pawn.bIsDead = true end)
    corpseStep("OnRep_IsNowDead", function() pawn:OnRep_IsNowDead() end)
    corpseStep("ToggleServerRagdoll", function() pawn:ToggleServerRagdoll(true) end)
    corpseStep("ActivateDeadbody", function() pawn:ActivateDeadbody(false, STORE_CORPSE_LIFETIME_SEC) end)
    corpseStep("ForceNetUpdate", function() pawn:ForceNetUpdate() end)

    if #failedSteps > 0 then
        return false, table.concat(failedSteps, "; ")
    end

    log(string.format(
        "Park corpse transition OK steam=%s growth=%.3f lifetime=%ds",
        tostring(steam or ""), tonumber(growth) or 0, STORE_CORPSE_LIFETIME_SEC
    ))
    return true, nil
end

-- ============================================================
-- File helpers
-- ============================================================

local function fileExists(path)
    local f = io.open(path, "rb"); if f == nil then return false end
    f:close(); return true
end

local function readAll(path)
    local f = io.open(path, "rb"); if f == nil then return nil end
    local body = f:read("*a"); f:close(); return body
end

local function writeAllAtomic(path, body)
    local tmp = path .. ".tmp"
    local f = io.open(tmp, "wb"); if f == nil then return false end
    f:write(body); f:close()
    os.remove(path)
    return os.rename(tmp, path)
end

local function appendLine(path, line)
    local f = io.open(path, "ab"); if f == nil then return false end
    f:write(line); f:write("\n"); f:close(); return true
end

local function consumeFlag(path)
    local f = io.open(path, "rb"); if f == nil then return nil end
    local body = f:read("*all") or ""; f:close()
    os.remove(path)
    body = body:gsub("^%s+", ""):gsub("%s+$", "")
    return body ~= "" and body or nil
end

local function ensureDir(path)
    local winPath = path:gsub("/", "\\")
    os.execute('mkdir "' .. winPath .. '" 2>nul')
end

-- ============================================================
-- JSON helpers
-- ============================================================

local function jsonEscape(s)
    if s == nil then return "" end
    s = tostring(s)
    s = s:gsub("\\","\\\\"):gsub('"','\\"'):gsub("\n","\\n"):gsub("\r","\\r"):gsub("\t","\\t")
    return s
end

local function jsonReadString(body, key)
    return string.match(body or "", '"'..key..'"%s*:%s*"([^"]*)"')
end

local function jsonReadNumber(body, key)
    return tonumber(string.match(body or "", '"'..key..'"%s*:%s*(-?%d+%.?%d*)'))
end

local function jsonReadBool(body, key)
    local v = string.match(body or "", '"'..key..'"%s*:%s*([%a]+)')
    if v == "true" then return true end
    if v == "false" then return false end
    return nil
end

-- ============================================================
-- Config
-- ============================================================

local ADMIN_STEAM_IDS = {}

local config = {
    maxSlotsPerPlayer = 1,
}

local function loadConfig()
    local body = readAll(CONFIG_FILE)
    if body == nil then return end
    local max = jsonReadNumber(body, "maxSlotsPerPlayer")
    if max ~= nil then config.maxSlotsPerPlayer = math.floor(max) end
    -- Admin IDs from JSON array
    local adminBlock = string.match(body or "", '"adminSteamIds"%s*:%s*%[(.-)%]')
    if adminBlock then
        for s in adminBlock:gmatch('"([^"]+)"') do
            ADMIN_STEAM_IDS[s] = true
        end
    end
    log("Config loaded")
end

local function isAdmin(steam)
    return steam ~= nil and ADMIN_STEAM_IDS[tostring(steam)] == true
end

-- ============================================================
-- Presence registry
-- ============================================================

local presenceRegistry = {}
local PRESENCE_EXPIRY_SEC = 180

local function presenceUpdate(steam)
    if steam == nil or steam == "" then return end
    local s = tostring(steam)
    if not presenceRegistry[s] then presenceRegistry[s] = { firstSeen = os.time() } end
    presenceRegistry[s].lastSeen = os.time()
end

local function findGameMode()
    local candidates = {"BP_SurvivalGameMode_C","TISurvivalGameMode","TIGameModeBase","GameModeBase"}
    for _, name in ipairs(candidates) do
        local gm; pcall(function() gm = FindFirstOf(name) end)
        if gm ~= nil then return gm end
    end
    return nil
end

-- v009: The Isle build 26990202 (server updated 28 Nov 2026) gave
-- SetEligiblePrimeElderData a second parameter, bLogChanges. Calling it with one
-- argument now throws "UFunction expected 2 parameters, received 1". This helper
-- tries the new two-argument shape first (bLogChanges=false, so no extra
-- "Prime Elder: [Condition met ...]" log lines for the prime tracker), then
-- bLogChanges=true, then the old one-argument shape for older builds. An
-- argument-count error is thrown before anything is written, so trying the
-- next shape is safe. When expectEligible is true/false it reads the data back
-- and only reports success if the game now shows that value.
local primeSetShape = nil
local PRIME_SET_SHAPES = {
    two_false = function(pawn, pe) pawn:SetEligiblePrimeElderData(pe, false) end,
    two_true  = function(pawn, pe) pawn:SetEligiblePrimeElderData(pe, true) end,
    one_arg   = function(pawn, pe) pawn:SetEligiblePrimeElderData(pe) end,
}
local PRIME_SET_ORDER = { "two_false", "two_true", "one_arg" }

local function setEligiblePrimeElderData(pawn, pe, expectEligible)
    local order = {}
    if primeSetShape ~= nil then order[#order + 1] = primeSetShape end
    for _, name in ipairs(PRIME_SET_ORDER) do
        if name ~= primeSetShape then order[#order + 1] = name end
    end

    local lastErr = "no call shape worked"
    for _, name in ipairs(order) do
        local ok, err = pcall(PRIME_SET_SHAPES[name], pawn, pe)
        if ok then
            if expectEligible == nil then
                primeSetShape = name
                return true, name
            end
            local live; pcall(function() live = pawn:GetEligiblePrimeElderData() end)
            local seen = nil
            if live ~= nil then pcall(function() seen = (live.bIsEligiblePrime == true) end) end
            if seen == expectEligible then
                primeSetShape = name
                return true, name
            end
            lastErr = string.format("write accepted (%s) but read-back shows bIsEligiblePrime=%s", name, tostring(seen))
        else
            lastErr = tostring(err)
        end
    end
    return false, lastErr
end

local function livePawnFromCtrl(ctrl)
    if ctrl == nil then return nil end
    local pawn; pcall(function() pawn = ctrl:K2_GetPawn() end)
    if pawn == nil then return nil end
    local addr; pcall(function() addr = pawn:GetAddress() end)
    if addr == nil or addr == 0 then return nil end
    return pawn
end

local function presenceRegisterHook()
    local ok, err = pcall(function()
        RegisterHook("/Script/TheIsle.TIPlayerController:SetAdminCred", function(ctrlParam, _)
            local self_; pcall(function() self_ = ctrlParam:get() end)
            if self_ == nil then return end
            local sId; pcall(function() sId = self_:GetSteamId() end)
            if sId == nil then return end
            local s; pcall(function() s = sId:ToString() end)
            if s ~= nil and tostring(s) ~= "" then presenceUpdate(s) end
        end)
    end)
    if ok then log("Presence hook registered") else log("Presence hook FAILED: "..tostring(err)) end
end

local function presenceStartRefreshTick()
    if LoopInGameThreadWithDelay == nil then return end
    LoopInGameThreadWithDelay(15000, function()
        local gm = findGameMode(); if gm == nil then return end
        local now = os.time()
        for steam, _ in pairs(presenceRegistry) do
            local ctrl; pcall(function() ctrl = gm:GetControllerBySteamId(steam) end)
            if ctrl == nil then presenceRegistry[steam] = nil
            else presenceRegistry[steam].lastSeen = now end
        end
    end)
    log("Presence refresh tick started")
end

local function safeNotify(steam, msg)
    if steam == nil or steam == "" then return false end
    local gm = findGameMode(); if gm == nil then return false end
    local ctrl; pcall(function() ctrl = gm:GetControllerBySteamId(steam) end)
    if ctrl == nil then return false end
    local text = msg
    if FText ~= nil then
        local ok, ft = pcall(function() return FText(msg) end)
        if ok and ft ~= nil then text = ft end
    end
    local ok = pcall(function() ctrl:ClientShowNotification(text) end)
    return ok
end

-- ============================================================
-- Pending notifies
-- ============================================================

local pendingNotifies = {}  -- { steam, msg }

local function queueNotify(steam, msg)
    pendingNotifies[#pendingNotifies+1] = { steam = steam, msg = msg }
end

local function drainNotifies()
    if #pendingNotifies == 0 then return end
    local drain = pendingNotifies
    pendingNotifies = {}
    for _, n in ipairs(drain) do
        pcall(function() safeNotify(n.steam, n.msg) end)
    end
end

-- ============================================================
-- State capture
-- ============================================================

local function captureState(pawn, steam)
    local state = {}

    -- Growth
    pcall(function() state.growth = pawn:GetGrowth() end)

    -- Vitals
    pcall(function() state.health    = pawn:GetHealth() end)
    pcall(function() state.stamina   = pawn:GetStamina() end)
    pcall(function() state.hunger    = pawn:GetHunger() end)
    pcall(function() state.thirst    = pawn:GetThirst() end)
    pcall(function() state.oxygen    = pawn:GetOxygen() end)
    pcall(function() state.blood     = pawn:GetBlood() end)
    pcall(function() state.lockedDamage = pawn:GetLockedDamage() end)
    pcall(function() state.food      = pawn:GetFoodValue() end)
    pcall(function() state.waterLevel = pawn:GetWaterLevel() end)
    pcall(function() state.rottenValue = pawn:GetRottenValue() end)

    -- Max vitals. Health/Blood/Oxygen maxima are capture-only and are used
    -- by the website for percentage displays; growth derives them on restore.
    pcall(function() state.maxHealth    = pawn:GetMaxHealth() end)
    pcall(function() state.maxBlood     = pawn:GetMaxBlood() end)
    pcall(function() state.maxOxygen    = pawn:GetMaxOxygen() end)
    pcall(function() state.maxHunger    = pawn:GetMaxHunger() end)
    pcall(function() state.maxThirst    = pawn:GetMaxThirst() end)
    pcall(function() state.maxStamina   = pawn:GetMaxStamina() end)
    pcall(function() state.maxFoodValue = pawn:GetMaxFoodValue() end)

    -- Gender
    pcall(function() state.isFemale = pawn:IsFemale() end)

    -- Class path
    local fullName
    pcall(function() fullName = pawn:GetClass():GetFullName() end)
    if fullName then
        -- Strip "BlueprintGeneratedClass /Game/..." prefix to just the path
        state.classPath = string.match(fullName, "^%S+%s+(.+)$") or fullName
    end

    -- Prime data
    local pe; pcall(function() pe = pawn:GetEligiblePrimeElderData() end)
    if pe ~= nil then
        state.isPrime = pe.bIsEligiblePrime
        state.primeData = {
            eligible = pe.bIsEligiblePrime,
            cond1=pe.bPrimeCondition1, cond2=pe.bPrimeCondition2,
            cond3=pe.bPrimeCondition3, cond4=pe.bPrimeCondition4,
            cond5=pe.bPrimeCondition5, cond6=pe.bPrimeCondition6,
            cond7=pe.bPrimeCondition7, cond8=pe.bPrimeCondition8,
            cond9=pe.bPrimeCondition9, cond10=pe.bPrimeCondition10,
        }
    end

    -- Elder stacks
    pcall(function() state.elderStacks = pawn:GetElderReplicationStacks() end)

    -- Mutations
    local rmData; pcall(function() rmData = pawn.ReplicatedMutationsData end)
    if rmData ~= nil then
        state.mutations = {}
        local slots = {
            "MutationSlot1","MutationSlot2","MutationSlot3","MutationSlot4",
            "ParentMutationSlot1","ParentMutationSlot2","ParentMutationSlot3","ParentMutationSlot4",
            "ElderMutationSlot1A","ElderMutationSlot1B",
            "ElderMutationSlot2A","ElderMutationSlot2B",
            "ElderMutationSlot3A","ElderMutationSlot3B",
            "ElderMutationSlot4A","ElderMutationSlot4B",
        }
        for _, slot in ipairs(slots) do
            local raw; pcall(function() raw = rmData[slot] end)
            local s = ""
            if raw ~= nil then pcall(function() s = raw:ToString() end) end
            state.mutations[slot] = (s == "None" or s == nil) and "" or s
        end
    end

    -- Quest unlock list
    state.unlockRequiredMutations = {}
    local mrData; pcall(function() mrData = pawn.MutationsRequirementsData end)
    if mrData ~= nil then
        local arr; pcall(function() arr = mrData.UnlockRequiredMutations end)
        if arr ~= nil then
            local n; pcall(function() n = #arr end)
            if type(n) == "number" then
                for i = 1, n do
                    local raw; pcall(function() raw = arr[i] end)
                    local s; if raw ~= nil then pcall(function() s = raw:ToString() end) end
                    if type(s) == "string" and s ~= "" and s ~= "None" then
                        state.unlockRequiredMutations[#state.unlockRequiredMutations+1] = s
                    end
                end
            end
        end
    end

    -- Nutrients
    local nutr; pcall(function() nutr = pawn.NutrientsStruct end)
    if nutr ~= nil then
        state.nutrients = {
            carbValue       = nutr.CarbValue,
            proteinValue    = nutr.ProteinValue,
            lipidValue      = nutr.LipidValue,
            bonesValue      = nutr.BonesValue,
            cannibalValue   = nutr.CannibalValue,
            magyValue       = nutr.MagyValue,
            rottenFleshValue = nutr.RottenFleshValue,
            mushroomsValue  = nutr.MushroomsValue,
            bMalnutrition   = nutr.bMalnutrition,
        }
    end

    -- Skin/customizer. On current EVRIMA builds use the live CustomizerData
    -- property directly; Get/SetCustomizerData crosses the enlarged struct by
    -- value and is unreliable after the skin overhaul. Only POD fields are read.
    local cdata; pcall(function() cdata = pawn.CustomizerData end)
    if cdata ~= nil then
        local function col(f)
            local c = cdata[f]
            if c == nil then return nil end
            return { r=c.R, g=c.G, b=c.B, a=c.A }
        end
        state.skin = {
            body        = col("BodyColor"),
            markings    = col("MarkingsColor"),
            flank       = col("FlankColor"),
            underbelly  = col("UnderbellyColor"),
            teeth       = col("TeethColor"),
            mouth       = col("MouthColor"),
            claws       = col("ClawsColor"),
            detail1     = col("Detail1Color"),
            eyes        = col("EyesColor"),
            maleDisplay = col("MaleDisplayColor"),
            skinVariation = cdata.SkinVariation,
            patternIndex  = cdata.PatternIndex,
            themeIndex    = cdata.ThemeIndex,
        }
    end

    -- Location
    local loc; pcall(function() loc = pawn:K2_GetActorLocation() end)
    if loc ~= nil then state.location = { x=loc.X, y=loc.Y, z=loc.Z } end
    local rot; pcall(function() rot = pawn:K2_GetActorRotation() end)
    if rot ~= nil then state.rotation = { pitch=rot.Pitch, yaw=rot.Yaw, roll=rot.Roll } end

    state.capturedAt = os.time()
    return state
end

-- ============================================================
-- JSON serializer
-- ============================================================

local function colorJson(c)
    if c == nil then return '{"r":0.01,"g":0.01,"b":0.01,"a":1.0}' end
    return string.format('{"r":%.6f,"g":%.6f,"b":%.6f,"a":%.6f}',
        c.r or 0, c.g or 0, c.b or 0, c.a or 1)
end

local function boolStr(v)
    return (v == true) and "true" or "false"
end

local function boolOrNull(v)
    if v == true then return "true" end
    if v == false then return "false" end
    return "null"
end

local function numStr(v, fmt)
    if v == nil then return "null" end
    return string.format(fmt or "%.6f", v)
end

local function writeStateJson(state, slot)
    local mut = state.mutations or {}
    local skin = state.skin or {}
    local pd = state.primeData or {}
    local nutr = state.nutrients or {}
    local loc = state.location or { x=0, y=0, z=0 }
    local rot = state.rotation or { pitch=0, yaw=0, roll=0 }

    local unlockParts = {}
    for _, name in ipairs(state.unlockRequiredMutations or {}) do
        unlockParts[#unlockParts+1] = '"'..jsonEscape(name)..'"'
    end

    local lines = {
        '{',
        string.format('  "version": 2,'),
        string.format('  "slot": "%s",', jsonEscape(slot or "default")),
        string.format('  "capturedAt": %d,', state.capturedAt or 0),
        string.format('  "classPath": "%s",', jsonEscape(state.classPath or "")),
        string.format('  "growth": %s,', numStr(state.growth)),
        string.format('  "health": %s,', numStr(state.health)),
        string.format('  "stamina": %s,', numStr(state.stamina)),
        string.format('  "hunger": %s,', numStr(state.hunger)),
        string.format('  "thirst": %s,', numStr(state.thirst)),
        string.format('  "oxygen": %s,', numStr(state.oxygen)),
        string.format('  "blood": %s,', numStr(state.blood)),
        string.format('  "lockedDamage": %s,', numStr(state.lockedDamage, "%.6f")),
        string.format('  "food": %s,', numStr(state.food)),
        string.format('  "waterLevel": %s,', numStr(state.waterLevel)),
        string.format('  "rottenValue": %s,', numStr(state.rottenValue)),
        string.format('  "maxHealth": %s,', numStr(state.maxHealth)),
        string.format('  "maxBlood": %s,', numStr(state.maxBlood)),
        string.format('  "maxOxygen": %s,', numStr(state.maxOxygen)),
        string.format('  "maxHunger": %s,', numStr(state.maxHunger)),
        string.format('  "maxFoodValue": %s,', numStr(state.maxFoodValue)),
        string.format('  "maxThirst": %s,', numStr(state.maxThirst)),
        string.format('  "maxStamina": %s,', numStr(state.maxStamina)),
        string.format('  "isFemale": %s,', boolStr(state.isFemale)),
        string.format('  "isPrime": %s,', boolStr(state.isPrime)),
        string.format('  "elderStacks": %d,', math.floor(state.elderStacks or 0)),
        string.format('  "unlockRequiredMutations": [%s],', table.concat(unlockParts, ",")),
        '  "nutrients": {',
        string.format('    "carbValue": %s, "proteinValue": %s, "lipidValue": %s,',
            numStr(nutr.carbValue), numStr(nutr.proteinValue), numStr(nutr.lipidValue)),
        string.format('    "bonesValue": %s, "cannibalValue": %s, "magyValue": %s,',
            numStr(nutr.bonesValue), numStr(nutr.cannibalValue), numStr(nutr.magyValue)),
        string.format('    "rottenFleshValue": %s, "mushroomsValue": %s,',
            numStr(nutr.rottenFleshValue), numStr(nutr.mushroomsValue)),
        string.format('    "bMalnutrition": %s', boolStr(nutr.bMalnutrition)),
        '  },',
        '  "primeData": {',
        string.format('    "eligible": %s,', boolStr(pd.eligible)),
        string.format('    "cond1": %s, "cond2": %s, "cond3": %s, "cond4": %s, "cond5": %s,',
            boolStr(pd.cond1), boolStr(pd.cond2), boolStr(pd.cond3), boolStr(pd.cond4), boolStr(pd.cond5)),
        string.format('    "cond6": %s, "cond7": %s, "cond8": %s, "cond9": %s, "cond10": %s',
            boolStr(pd.cond6), boolStr(pd.cond7), boolStr(pd.cond8), boolStr(pd.cond9), boolStr(pd.cond10)),
        '  },',
        '  "mutations": {',
        string.format('    "Slot1": "%s", "Slot2": "%s", "Slot3": "%s", "Slot4": "%s",',
            jsonEscape(mut.MutationSlot1 or ""), jsonEscape(mut.MutationSlot2 or ""),
            jsonEscape(mut.MutationSlot3 or ""), jsonEscape(mut.MutationSlot4 or "")),
        string.format('    "ParentSlot1": "%s", "ParentSlot2": "%s", "ParentSlot3": "%s", "ParentSlot4": "%s",',
            jsonEscape(mut.ParentMutationSlot1 or ""), jsonEscape(mut.ParentMutationSlot2 or ""),
            jsonEscape(mut.ParentMutationSlot3 or ""), jsonEscape(mut.ParentMutationSlot4 or "")),
        string.format('    "ElderSlot1A": "%s", "ElderSlot1B": "%s", "ElderSlot2A": "%s", "ElderSlot2B": "%s",',
            jsonEscape(mut.ElderMutationSlot1A or ""), jsonEscape(mut.ElderMutationSlot1B or ""),
            jsonEscape(mut.ElderMutationSlot2A or ""), jsonEscape(mut.ElderMutationSlot2B or "")),
        string.format('    "ElderSlot3A": "%s", "ElderSlot3B": "%s", "ElderSlot4A": "%s", "ElderSlot4B": "%s"',
            jsonEscape(mut.ElderMutationSlot3A or ""), jsonEscape(mut.ElderMutationSlot3B or ""),
            jsonEscape(mut.ElderMutationSlot4A or ""), jsonEscape(mut.ElderMutationSlot4B or "")),
        '  },',
        '  "skin": {',
        string.format('    "maleDisplay": %s,', colorJson(skin.maleDisplay)),
        string.format('    "markings": %s,', colorJson(skin.markings)),
        string.format('    "body": %s,', colorJson(skin.body)),
        string.format('    "flank": %s,', colorJson(skin.flank)),
        string.format('    "underbelly": %s,', colorJson(skin.underbelly)),
        string.format('    "teeth": %s,', colorJson(skin.teeth)),
        string.format('    "mouth": %s,', colorJson(skin.mouth)),
        string.format('    "claws": %s,', colorJson(skin.claws)),
        string.format('    "detail1": %s,', colorJson(skin.detail1)),
        string.format('    "eyes": %s,', colorJson(skin.eyes)),
        string.format('    "skinVariation": %s,', numStr(skin.skinVariation, "%.6f")),
        string.format('    "patternIndex": %d,', math.floor(skin.patternIndex or 0)),
        string.format('    "themeIndex": %d', math.floor(skin.themeIndex or 0)),
        '  },',
        string.format('  "location": {"x":%.4f,"y":%.4f,"z":%.4f},', loc.x, loc.y, loc.z),
        string.format('  "rotation": {"pitch":%.4f,"yaw":%.4f,"roll":%.4f}', rot.pitch, rot.yaw, rot.roll),
        '}',
    }
    return table.concat(lines, "\n")
end

-- ============================================================
-- JSON deserializer
-- ============================================================

local function readStateJson(body)
    if body == nil or body == "" then return nil end
    local state = {}

    state.classPath  = jsonReadString(body, "classPath")
    state.growth     = jsonReadNumber(body, "growth")
    state.health     = jsonReadNumber(body, "health")
    state.stamina    = jsonReadNumber(body, "stamina")
    state.hunger     = jsonReadNumber(body, "hunger")
    state.thirst     = jsonReadNumber(body, "thirst")
    state.oxygen     = jsonReadNumber(body, "oxygen")
    state.blood      = jsonReadNumber(body, "blood")
    state.lockedDamage = jsonReadNumber(body, "lockedDamage")
    state.food       = jsonReadNumber(body, "food")
    state.waterLevel = jsonReadNumber(body, "waterLevel")
    state.rottenValue = jsonReadNumber(body, "rottenValue")
    state.maxHealth  = jsonReadNumber(body, "maxHealth")
    state.maxBlood   = jsonReadNumber(body, "maxBlood")
    state.maxOxygen  = jsonReadNumber(body, "maxOxygen")
    state.maxHunger  = jsonReadNumber(body, "maxHunger")
    state.maxFoodValue = jsonReadNumber(body, "maxFoodValue")
    state.maxThirst  = jsonReadNumber(body, "maxThirst")
    state.maxStamina = jsonReadNumber(body, "maxStamina")
    state.isFemale   = jsonReadBool(body, "isFemale")
    state.isPrime    = jsonReadBool(body, "isPrime")
    state.elderStacks = math.floor(jsonReadNumber(body, "elderStacks") or 0)
    state.capturedAt = jsonReadNumber(body, "capturedAt")
    state.slot       = jsonReadString(body, "slot") or "default"
    -- Admin restore JSON convenience flag. Normal DinoStorage snapshots do not
    -- write this key, so their captured nutrient values continue to round-trip.
    state.fullNutrients = jsonReadBool(body, "fullNutrients") == true

    -- Unlock list
    state.unlockRequiredMutations = {}
    local unlockBlock = string.match(body, '"unlockRequiredMutations"%s*:%s*%[(.-)%]')
    if unlockBlock then
        for name in unlockBlock:gmatch('"([^"]+)"') do
            state.unlockRequiredMutations[#state.unlockRequiredMutations+1] = name
        end
    end

    -- Prime data
    local pdBlock = string.match(body, '"primeData"%s*:%s*(%b{})')
    if pdBlock then
        state.primeData = {
            eligible = jsonReadBool(pdBlock,"eligible"),
            cond1=jsonReadBool(pdBlock,"cond1"), cond2=jsonReadBool(pdBlock,"cond2"),
            cond3=jsonReadBool(pdBlock,"cond3"), cond4=jsonReadBool(pdBlock,"cond4"),
            cond5=jsonReadBool(pdBlock,"cond5"), cond6=jsonReadBool(pdBlock,"cond6"),
            cond7=jsonReadBool(pdBlock,"cond7"), cond8=jsonReadBool(pdBlock,"cond8"),
            cond9=jsonReadBool(pdBlock,"cond9"), cond10=jsonReadBool(pdBlock,"cond10"),
        }
    end

    -- Mutations
    local mutBlock = string.match(body, '"mutations"%s*:%s*(%b{})')
    if mutBlock then
        state.mutations = {
            MutationSlot1 = jsonReadString(mutBlock,"Slot1") or "",
            MutationSlot2 = jsonReadString(mutBlock,"Slot2") or "",
            MutationSlot3 = jsonReadString(mutBlock,"Slot3") or "",
            MutationSlot4 = jsonReadString(mutBlock,"Slot4") or "",
            ParentMutationSlot1 = jsonReadString(mutBlock,"ParentSlot1") or "",
            ParentMutationSlot2 = jsonReadString(mutBlock,"ParentSlot2") or "",
            ParentMutationSlot3 = jsonReadString(mutBlock,"ParentSlot3") or "",
            ParentMutationSlot4 = jsonReadString(mutBlock,"ParentSlot4") or "",
            ElderMutationSlot1A = jsonReadString(mutBlock,"ElderSlot1A") or "",
            ElderMutationSlot1B = jsonReadString(mutBlock,"ElderSlot1B") or "",
            ElderMutationSlot2A = jsonReadString(mutBlock,"ElderSlot2A") or "",
            ElderMutationSlot2B = jsonReadString(mutBlock,"ElderSlot2B") or "",
            ElderMutationSlot3A = jsonReadString(mutBlock,"ElderSlot3A") or "",
            ElderMutationSlot3B = jsonReadString(mutBlock,"ElderSlot3B") or "",
            ElderMutationSlot4A = jsonReadString(mutBlock,"ElderSlot4A") or "",
            ElderMutationSlot4B = jsonReadString(mutBlock,"ElderSlot4B") or "",
        }
    end

    -- Nutrients
    local nutrBlock = string.match(body, '"nutrients"%s*:%s*(%b{})')
    if nutrBlock then
        state.nutrients = {
            carbValue    = jsonReadNumber(nutrBlock,"carbValue") or 0,
            proteinValue = jsonReadNumber(nutrBlock,"proteinValue") or 0,
            lipidValue   = jsonReadNumber(nutrBlock,"lipidValue") or 0,
            bonesValue   = jsonReadNumber(nutrBlock,"bonesValue") or 0,
            cannibalValue = jsonReadNumber(nutrBlock,"cannibalValue") or 0,
            magyValue    = jsonReadNumber(nutrBlock,"magyValue") or 0,
            rottenFleshValue = jsonReadNumber(nutrBlock,"rottenFleshValue") or 0,
            mushroomsValue = jsonReadNumber(nutrBlock,"mushroomsValue") or 0,
            bMalnutrition = jsonReadBool(nutrBlock,"bMalnutrition"),
        }
    end

    -- Skin
    local skinBlock = string.match(body, '"skin"%s*:%s*(%b{})')
    if skinBlock then
        local function parseColor(key)
            local cb = string.match(skinBlock, '"'..key..'"%s*:%s*(%b{})')
            if cb == nil then return nil end
            return {
                r = tonumber(string.match(cb,'"r"%s*:%s*(-?%d+%.?%d*)')) or 0,
                g = tonumber(string.match(cb,'"g"%s*:%s*(-?%d+%.?%d*)')) or 0,
                b = tonumber(string.match(cb,'"b"%s*:%s*(-?%d+%.?%d*)')) or 0,
                a = tonumber(string.match(cb,'"a"%s*:%s*(-?%d+%.?%d*)')) or 1,
            }
        end
        state.skin = {
            body       = parseColor("body"),
            markings   = parseColor("markings"),
            flank      = parseColor("flank"),
            underbelly = parseColor("underbelly"),
            teeth      = parseColor("teeth"),
            mouth      = parseColor("mouth"),
            claws      = parseColor("claws"),
            detail1    = parseColor("detail1"),
            eyes       = parseColor("eyes"),
            maleDisplay = parseColor("maleDisplay"),
            skinVariation = jsonReadNumber(skinBlock,"skinVariation"),
            patternIndex  = math.floor(jsonReadNumber(skinBlock,"patternIndex") or 0),
            themeIndex    = math.floor(jsonReadNumber(skinBlock,"themeIndex") or 0),
        }
    end

    return state
end

-- ============================================================
-- Storage file operations
-- ============================================================

local function validSlotName(slot)
    if type(slot) ~= "string" or slot == "" or #slot > 80 then return false end
    return slot:match("^[%w_-]+$") ~= nil
end

local function playerDir(steam)
    return STORED_DIR .. "/" .. tostring(steam)
end

local function slotFile(steam, slot)
    return playerDir(steam) .. "/" .. (slot or "default") .. ".json"
end

local function saveState(steam, slot, state)
    local body = writeStateJson(state, slot)
    local path = slotFile(steam, slot)
    ensureDir(playerDir(steam))
    return writeAllAtomic(path, body)
end

local function loadState(steam, slot)
    local path = slotFile(steam, slot or "default")
    local body = readAll(path)
    if body == nil then return nil end
    return readStateJson(body)
end

local function deleteSlot(steam, slot)
    local path = slotFile(steam, slot or "default")
    return os.remove(path)
end

local function validSteamId(steam)
    return type(steam) == "string" and steam:match("^%d%d%d%d%d%d%d%d%d%d%d%d%d%d%d%d%d$") ~= nil
end

local function validClassPath(classPath)
    if type(classPath) ~= "string" then return false end
    return classPath:match("^/Game/TheIsle/Core/Characters/Dinosaurs/[%w_]+/BP_[%w_]+%.BP_[%w_]+_C$") ~= nil
end

local function marketplaceOrderIdFromBody(body)
    return jsonReadString(body or "", "orderId")
end

local function writeMarketplaceGrant(steam, slot, classPath, growth, isPrime, orderId, catalogId, speciesId)
    if not validSteamId(steam) then return false, "invalid Steam ID" end
    if not validSlotName(slot) then return false, "invalid slot name" end
    if not validClassPath(classPath) then return false, "invalid class path" end
    growth = tonumber(growth)
    if growth == nil or growth <= 0 or growth > 1 then return false, "invalid growth" end
    if type(orderId) ~= "string" or orderId == "" or #orderId > 80 then return false, "invalid marketplace order ID" end

    local path = slotFile(steam, slot)
    if fileExists(path) then
        local existing = readAll(path) or ""
        if marketplaceOrderIdFromBody(existing) == orderId then
            return true, "marketplace slot already exists for this order"
        end
        return false, "target slot contains another dinosaur"
    end

    ensureDir(playerDir(steam))
    local prime = tostring(isPrime or "") == "1"
    local parts = {
        "{",
        '  "version": 2,',
        string.format('  "slot": "%s",', jsonEscape(slot)),
        string.format('  "capturedAt": %d,', os.time()),
        string.format('  "classPath": "%s",', jsonEscape(classPath)),
        string.format('  "growth": %.6f,', growth),
    }

    if prime then
        parts[#parts+1] = '  "isPrime": true,'
        parts[#parts+1] = '  "primeData": {"eligible":true,"cond1":true,"cond2":true},'
    end

    parts[#parts+1] = '  "marketplacePurchase": {'
    parts[#parts+1] = string.format('    "orderId": "%s",', jsonEscape(orderId))
    parts[#parts+1] = string.format('    "catalogId": "%s",', jsonEscape(catalogId or ""))
    parts[#parts+1] = string.format('    "speciesId": "%s"', jsonEscape(speciesId or ""))
    parts[#parts+1] = "  }"
    parts[#parts+1] = "}"

    if not writeAllAtomic(path, table.concat(parts, "\n")) then
        return false, "marketplace slot write failed"
    end
    return true, "marketplace slot created: " .. slot
end

-- Lists the .json slot filenames in a player's stored directory by shelling
-- out to `dir /b`. There is no native directory-listing API in this Lua
-- environment, but os.execute (used by ensureDir for mkdir) proves shelling
-- out works, so we reuse that mechanism instead of maintaining a separate
-- index file that can desync from the on-disk state.
local function listStoredSlotNames(steam)
    local names = {}
    local dirPath  = playerDir(steam):gsub("/", "\\")
    local tmpPath  = SAVED_DIR .. "/_listtmp_" .. tostring(steam) .. ".txt"
    os.execute('dir /b "' .. dirPath .. '" > "' .. tmpPath:gsub("/", "\\") .. '" 2>nul')
    local body = readAll(tmpPath)
    os.remove(tmpPath)
    if body == nil then return names end
    for line in body:gmatch("[^\r\n]+") do
        local name = line:match("^(.-)%.json$")
        if name ~= nil then names[#names+1] = name end
    end
    return names
end

-- Source of truth is the filesystem: scan the player's stored/<steam>/ dir
-- and read each slot file directly. No separate index to go stale or
-- desync from the actual per-slot files.
local function listSlots(steam)
    local slots = {}
    for _, slotName in ipairs(listStoredSlotNames(steam)) do
        local state = loadState(steam, slotName)
        if state ~= nil then
            slots[#slots+1] = {
                slot       = slotName,
                classPath  = state.classPath or "",
                growth     = state.growth or 0,
                capturedAt = state.capturedAt or 0,
            }
        end
    end
    table.sort(slots, function(a, b) return a.capturedAt < b.capturedAt end)
    return slots
end

-- ============================================================
-- State restoration
-- ============================================================

local function pcallLog(label, fn)
    local ok, err = pcall(fn)
    if not ok then
        log(string.format("Retrieve fill FAILED (%s): %s", label, tostring(err)))
    end
    return ok
end

local function applyColor(cdata, field, c)
    if c == nil then return end
    local r, g, b = c.r or 0, c.g or 0, c.b or 0
    pcall(function()
        cdata[field].R = r
        cdata[field].G = g
        cdata[field].B = b
        cdata[field].A = c.a or 1.0
    end)
end

local FULL_NUTRIENT_VALUE = 9999.0

-- Apply saved nutrient state exactly unless an admin restore JSON explicitly
-- asks for full normal diet nutrients. fullNutrients only overrides Carb,
-- Protein and Lipid; all other explicitly supplied nutrient fields still use
-- their existing values. If no nutrients object is supplied, unrelated live
-- nutrient fields are left alone.
local function applyNutrientState(nutrStruct, state)
    if nutrStruct == nil or state == nil then return false end
    local nutr = state.nutrients
    if nutr == nil and state.fullNutrients ~= true then return false end

    if nutr ~= nil then
        nutrStruct.CarbValue         = nutr.carbValue or 0
        nutrStruct.ProteinValue      = nutr.proteinValue or 0
        nutrStruct.LipidValue        = nutr.lipidValue or 0
        nutrStruct.BonesValue        = nutr.bonesValue or 0
        nutrStruct.CannibalValue     = nutr.cannibalValue or 0
        nutrStruct.MagyValue         = nutr.magyValue or 0
        nutrStruct.RottenFleshValue  = nutr.rottenFleshValue or 0
        nutrStruct.MushroomsValue    = nutr.mushroomsValue or 0
        nutrStruct.bMalnutrition     = nutr.bMalnutrition == true
    end

    if state.fullNutrients == true then
        nutrStruct.CarbValue     = FULL_NUTRIENT_VALUE
        nutrStruct.ProteinValue  = FULL_NUTRIENT_VALUE
        nutrStruct.LipidValue    = FULL_NUTRIENT_VALUE
        nutrStruct.bMalnutrition = false
    end

    return true
end

local function applyState(pawn, steam, state, slot)
    if pawn == nil or state == nil then return false, "nil pawn or state" end

    -- 1. Growth (first pass) — will wipe vitals but we re-apply later
    if state.growth ~= nil then
        pcall(function() pawn:SetGrowth(state.growth) end)
    end
    -- Max vitals must be restored explicitly. SetGrowth only recomputes the
    -- growth-derived default max; any max-stat bonus from mutations normally
    -- applied via the equip-time hook never fires here because active mutation
    -- slots are written directly to the struct (bypassing SetSlotNEquippedMutation
    -- for reliability — see the quest-mutation fix). Without this, later fills to
    -- 9999 clamp against a too-low max and the dino ends up under-fed/under-hydrated.
    pcall(function() if state.maxHunger    ~= nil then pawn:SetMaxHunger(state.maxHunger) end end)
    pcall(function() if state.maxThirst    ~= nil then pawn:SetMaxThirst(state.maxThirst) end end)
    pcall(function() if state.maxStamina   ~= nil then pawn:SetMaxStamina(state.maxStamina) end end)
    pcall(function() if state.maxFoodValue ~= nil then pawn:SetMaxFoodValue(state.maxFoodValue) end end)

    -- 2. Staged mutation apply (parent + elder slots, no UFunction per-slot)
    local mut = state.mutations or {}
    local rmData; pcall(function() rmData = pawn.ReplicatedMutationsData end)
    if rmData ~= nil then
        local parentSlots = {"ParentMutationSlot1","ParentMutationSlot2","ParentMutationSlot3","ParentMutationSlot4"}
        local elderSlots  = {"ElderMutationSlot1A","ElderMutationSlot1B",
                              "ElderMutationSlot2A","ElderMutationSlot2B",
                              "ElderMutationSlot3A","ElderMutationSlot3B",
                              "ElderMutationSlot4A","ElderMutationSlot4B"}
        for _, slot in ipairs(parentSlots) do
            local s = mut[slot]
            if s and s ~= "" then
                local okF, fn = pcall(function() return FName(s) end)
                if okF and fn ~= nil then
                    pcall(function() rmData[slot] = fn end)
                end
            end
        end
        for _, slot in ipairs(elderSlots) do
            local s = mut[slot]
            if s and s ~= "" then
                local okF, fn = pcall(function() return FName(s) end)
                if okF and fn ~= nil then
                    pcall(function() rmData[slot] = fn end)
                end
            end
        end
        pcall(function() pawn:SetReplicatedMutationsData(rmData, true) end)
    end

    -- 3. Nutrients. Normal storage restores the captured diet exactly. Admin
    -- restore JSON may opt into full Carb/Protein/Lipid with fullNutrients=true.
    local nutrStruct; pcall(function() nutrStruct = pawn.NutrientsStruct end)
    if nutrStruct ~= nil then
        pcall(function()
            if applyNutrientState(nutrStruct, state) then
                pawn:SetNutrientsStruct(nutrStruct, true)
            end
        end)
    end

    -- 4. Prime data
    if state.isPrime then
        local pe; pcall(function() pe = pawn:GetEligiblePrimeElderData() end)
        if pe ~= nil then
            for i = 1, 10 do pe["bPrimeCondition"..i] = true end
            pe.bIsEligiblePrime = true
            local primeOk, primeInfo = setEligiblePrimeElderData(pawn, pe, true)
            if not primeOk then log("Retrieve fill FAILED (prime data): " .. tostring(primeInfo)) end
        end
    elseif state.primeData ~= nil then
        local pd = state.primeData
        local pe; pcall(function() pe = pawn:GetEligiblePrimeElderData() end)
        if pe ~= nil then
            for i = 1, 10 do pe["bPrimeCondition"..i] = pd["cond"..i] == true end
            pe.bIsEligiblePrime = pd.eligible == true
            local primeOk, primeInfo = setEligiblePrimeElderData(pawn, pe, nil)
            if not primeOk then log("Retrieve fill FAILED (prime progress): " .. tostring(primeInfo)) end
        end
    end

    -- 5. Unlock required mutations (write BEFORE deferred slot apply)
    if state.unlockRequiredMutations and #state.unlockRequiredMutations > 0 then
        local liveMR; pcall(function() liveMR = pawn.MutationsRequirementsData end)
        if liveMR ~= nil then
            local arr; pcall(function() arr = liveMR.UnlockRequiredMutations end)
            if arr ~= nil then
                local currentN = 0; pcall(function() currentN = #arr end)
                currentN = type(currentN)=="number" and currentN or 0
                local existing = {}
                for i = 1, currentN do
                    local raw; pcall(function() raw = arr[i] end)
                    if raw ~= nil then
                        local s; pcall(function() s = raw:ToString() end)
                        if type(s)=="string" then existing[s]=true end
                    end
                end
                local added = 0
                for _, name in ipairs(state.unlockRequiredMutations) do
                    if not existing[name] then
                        local okW = pcall(function() arr[currentN+1+added] = FName(name) end)
                        if okW then added = added + 1 end
                    end
                end
                if added > 0 then
                    pcall(function() pawn:SetMutationRequirementsData(liveMR) end)
                end
            end
        end
    end

    -- 6. Elder replication stacks
    if state.elderStacks and state.elderStacks > 0 then
        pcall(function() pawn:SetElderReplicationStacks(state.elderStacks) end)
    end

    -- 7. Re-apply vitals (after any growth changes wiped them)
    local function setVital(fn, val)
        if val ~= nil then pcall(function() pawn[fn](pawn, val) end) end
    end
    setVital("SetHealth",  state.health)
    setVital("SetStamina", state.stamina)
    setVital("SetOxygen",  state.oxygen)
    -- Re-apply max vitals too — mutation field-writes above don't trigger the
    -- equip-time max-stat recalculation, so the max must be set explicitly before
    -- the current-value fill below or the fill clamps against a stale max.
    setVital("SetMaxHunger",    state.maxHunger)
    setVital("SetMaxThirst",    state.maxThirst)
    setVital("SetMaxStamina",   state.maxStamina)
    setVital("SetMaxFoodValue", state.maxFoodValue)
    -- Restore the captured current values. Storage must preserve state rather
    -- than refilling the dino. WaterLevel is capture-only (no setter).
    setVital("SetHunger",       state.hunger)
    setVital("SetThirst",       state.thirst)
    setVital("SetFoodValue",    state.food)
    setVital("SetBlood",        state.blood)
    setVital("SetLockedDamage", state.lockedDamage)
    setVital("SetRottenValue",  state.rottenValue)

    -- 8. Skin/customizer. Write POD fields directly on the live property; do
    -- not pass FCustomizerDataBase through SetCustomizerData on current builds.
    if state.skin ~= nil then
        local cdata; pcall(function() cdata = pawn.CustomizerData end)
        if cdata ~= nil then
            local sk = state.skin
            applyColor(cdata,"BodyColor",        sk.body)
            applyColor(cdata,"MarkingsColor",    sk.markings)
            applyColor(cdata,"FlankColor",       sk.flank)
            applyColor(cdata,"UnderbellyColor",  sk.underbelly)
            applyColor(cdata,"TeethColor",       sk.teeth)
            applyColor(cdata,"MouthColor",       sk.mouth)
            applyColor(cdata,"ClawsColor",       sk.claws)
            applyColor(cdata,"Detail1Color",     sk.detail1)
            applyColor(cdata,"EyesColor",        sk.eyes)
            applyColor(cdata,"MaleDisplayColor", sk.maleDisplay)
            if sk.skinVariation ~= nil then pcall(function() cdata.SkinVariation = math.floor(tonumber(sk.skinVariation) or 0) end) end
            -- The stored PatternIndex came from this same species, so it should
            -- already be inside that species' pattern table. Reject obviously
            -- invalid legacy values rather than letting one bad index suppress
            -- the entire client-side skin rebuild.
            local patternIndex = tonumber(sk.patternIndex)
            if patternIndex ~= nil then
                patternIndex = math.floor(patternIndex)
                if patternIndex >= 0 then pcall(function() cdata.PatternIndex = patternIndex end) end
            end
            if sk.themeIndex ~= nil then pcall(function() cdata.ThemeIndex = math.floor(tonumber(sk.themeIndex) or 0) end) end
            pcall(function() pawn:ForceNetUpdate() end)
        end
    end

    -- 9. Deferred: write active mutation slots 1-4 via field-write (500ms)
    local steamSnap = tostring(steam)
    local slotsSnap = {
        { num=1, str=mut.MutationSlot1 },
        { num=2, str=mut.MutationSlot2 },
        { num=3, str=mut.MutationSlot3 },
        { num=4, str=mut.MutationSlot4 },
    }

    if LoopInGameThreadWithDelay ~= nil then
        local handle
        handle = LoopInGameThreadWithDelay(DEFERRED_MS, function()
            if handle ~= nil and CancelDelayedAction ~= nil then
                pcall(function() CancelDelayedAction(handle) end)
            end

            local gm2 = findGameMode(); if gm2 == nil then return end
            local ctrl2; pcall(function() ctrl2 = gm2:GetControllerBySteamId(steamSnap) end)
            if ctrl2 == nil then return end
            local pawn2 = livePawnFromCtrl(ctrl2)
            if pawn2 == nil then return end

            -- Re-write unlock list as defensive second pass
            if state.unlockRequiredMutations and #state.unlockRequiredMutations > 0 then
                local liveMR2; pcall(function() liveMR2 = pawn2.MutationsRequirementsData end)
                if liveMR2 ~= nil then
                    local arr2; pcall(function() arr2 = liveMR2.UnlockRequiredMutations end)
                    if arr2 ~= nil then
                        local n2 = 0; pcall(function() n2 = #arr2 end)
                        n2 = type(n2)=="number" and n2 or 0
                        local ex2 = {}
                        for i = 1, n2 do
                            local raw2; pcall(function() raw2 = arr2[i] end)
                            if raw2 then
                                local s2; pcall(function() s2 = raw2:ToString() end)
                                if type(s2)=="string" then ex2[s2]=true end
                            end
                        end
                        local added2 = 0
                        for _, name in ipairs(state.unlockRequiredMutations) do
                            if not ex2[name] then
                                local okW2 = pcall(function() arr2[n2+1+added2] = FName(name) end)
                                if okW2 then added2=added2+1 end
                            end
                        end
                        if added2 > 0 then
                            pcall(function() pawn2:SetMutationRequirementsData(liveMR2) end)
                        end
                    end
                end
            end

            -- Active slots via field-write
            local liveMut2; pcall(function() liveMut2 = pawn2.ReplicatedMutationsData end)
            if liveMut2 == nil then return end
            local written = 0
            for _, slot in ipairs(slotsSnap) do
                local s = slot.str
                if s ~= nil and s ~= "" and s ~= "None"
                    and not s:find('["\\]') and not s:find("FNameUserdata") then
                    local okF, fn = pcall(function() return FName(s) end)
                    if okF and fn ~= nil and type(fn) ~= "string" then
                        local fieldName = "MutationSlot" .. slot.num
                        local okW = pcall(function() liveMut2[fieldName] = fn end)
                        if okW then written = written + 1 end
                    end
                end
            end
            if written > 0 then
                pcall(function() pawn2:SetReplicatedMutationsData(liveMut2, true) end)
            end

            -- Growth and health/stamina re-apply
            if state.growth ~= nil then
                pcall(function() pawn2:SetGrowth(state.growth) end)
            end
            if state.health   ~= nil then pcall(function() pawn2:SetHealth(state.health) end) end
            if state.stamina  ~= nil then pcall(function() pawn2:SetStamina(state.stamina) end) end
            -- Active mutation slots were just field-written above, bypassing the normal
            -- equip hook — so any max-stat bonus a mutation grants never applied. Restore
            -- the captured max explicitly before the current-value fill below, or the
            -- fill clamps against a too-low max (the actual cause of the malnutrition/
            -- dehydration debuffs after a grow+mutate retrieve).
            if state.maxHunger    ~= nil then pcall(function() pawn2:SetMaxHunger(state.maxHunger) end) end
            if state.maxThirst    ~= nil then pcall(function() pawn2:SetMaxThirst(state.maxThirst) end) end
            if state.maxStamina   ~= nil then pcall(function() pawn2:SetMaxStamina(state.maxStamina) end) end
            if state.maxFoodValue ~= nil then pcall(function() pawn2:SetMaxFoodValue(state.maxFoodValue) end) end

            -- One more short settle window before the final current-value fill, matching
            -- the general post-bulk-write settle guidance for field-written struct changes.
            local fillHandle
            fillHandle = LoopInGameThreadWithDelay(DEFERRED_MS, function()
                if fillHandle ~= nil and CancelDelayedAction ~= nil then
                    pcall(function() CancelDelayedAction(fillHandle) end)
                end

                local gm3 = findGameMode(); if gm3 == nil then return end
                local ctrl3; pcall(function() ctrl3 = gm3:GetControllerBySteamId(steamSnap) end)
                if ctrl3 == nil then return end
                local pawn3 = livePawnFromCtrl(ctrl3)
                if pawn3 == nil then return end

                -- Re-apply max vitals once more here in case anything since the last tick
                -- (e.g. a late growth/mutation replication) reset them.
                if state.maxHunger    ~= nil then pcallLog("SetMaxHunger",    function() pawn3:SetMaxHunger(state.maxHunger) end) end
                if state.maxThirst    ~= nil then pcallLog("SetMaxThirst",    function() pawn3:SetMaxThirst(state.maxThirst) end) end
                if state.maxStamina   ~= nil then pcallLog("SetMaxStamina",   function() pawn3:SetMaxStamina(state.maxStamina) end) end
                if state.maxFoodValue ~= nil then pcallLog("SetMaxFoodValue",function() pawn3:SetMaxFoodValue(state.maxFoodValue) end) end

                -- Final exact current-value pass after all growth/mutation writes.
                if state.hunger       ~= nil then pcallLog("SetHunger",       function() pawn3:SetHunger(state.hunger) end) end
                if state.thirst       ~= nil then pcallLog("SetThirst",       function() pawn3:SetThirst(state.thirst) end) end
                if state.food         ~= nil then pcallLog("SetFoodValue",    function() pawn3:SetFoodValue(state.food) end) end
                if state.blood        ~= nil then pcallLog("SetBlood",        function() pawn3:SetBlood(state.blood) end) end
                if state.lockedDamage ~= nil then pcallLog("SetLockedDamage", function() pawn3:SetLockedDamage(state.lockedDamage) end) end
                if state.rottenValue  ~= nil then pcallLog("SetRottenValue",  function() pawn3:SetRottenValue(state.rottenValue) end) end

                local liveNutrients; pcall(function() liveNutrients = pawn3.NutrientsStruct end)
                if liveNutrients ~= nil then
                    pcallLog("SetNutrientsStruct", function()
                        if applyNutrientState(liveNutrients, state) then
                            pawn3:SetNutrientsStruct(liveNutrients, true)
                        end
                    end)
                end

                -- Log actual post-fill values so a clamp-against-stale-max (or a wrong
                -- UFunction name swallowed by pcall) is visible in the mod log instead of
                -- silently failing.
                local h,t,f,w,mh,mt
                pcall(function() h  = pawn3:GetHunger() end)
                pcall(function() t  = pawn3:GetThirst() end)
                pcall(function() f  = pawn3:GetFoodValue() end)
                pcall(function() w  = pawn3:GetWaterLevel() end)
                pcall(function() mh = pawn3:GetMaxHunger() end)
                pcall(function() mt = pawn3:GetMaxThirst() end)
                log(string.format(
                    "Post-restore check for %s: hunger=%s/%s thirst=%s/%s food=%s water=%s",
                    steamSnap, tostring(h), tostring(mh), tostring(t), tostring(mt), tostring(f), tostring(w)))

                if slot ~= nil and validSlotName(slot) then
                    deleteSlot(steamSnap, slot)
                end
                queueNotify(steamSnap, "Dino restored with its stored growth, stats, mutations, prime state, skin and diet.")
            end)
        end)
    end

    return true, "restore initiated"
end

-- ============================================================
-- Command handlers
-- ============================================================

-- Returns (ok, msg) so IPC callers get a real status.
local function cmdStore(steam, slot)
    slot = slot or "default"
    if not validSlotName(slot) then return false, "Invalid storage slot name." end
    local gm = findGameMode()
    if gm == nil then return false, "Server not ready." end
    local ctrl; pcall(function() ctrl = gm:GetControllerBySteamId(steam) end)
    if ctrl == nil then return false, "You must be logged into the server." end
    local pawn = livePawnFromCtrl(ctrl)
    if pawn == nil then return false, "You need a live dino to park." end

    -- Any growth may be stored. Growth is part of the snapshot and is restored
    -- exactly; storage is not restricted to adults.
    local growth = 0
    pcall(function() growth = pawn:GetGrowth() end)

    local state = captureState(pawn, steam)
    if state.classPath == nil then
        return false, "Could not read dino state."
    end

    if saveState(steam, slot, state) then
        queueNotify(steam, string.format("Dino parked in slot '%s'. Returning to spawn in 3 seconds...", slot))
        -- Deferred kill
        if LoopInGameThreadWithDelay ~= nil then
            local killHandle
            local steamSnap = tostring(steam)
            killHandle = LoopInGameThreadWithDelay(STORE_DELAY_MS, function()
                if killHandle ~= nil and CancelDelayedAction ~= nil then
                    pcall(function() CancelDelayedAction(killHandle) end)
                end
                local gm2 = findGameMode(); if gm2 == nil then return end
                local ctrl2; pcall(function() ctrl2 = gm2:GetControllerBySteamId(steamSnap) end)
                if ctrl2 == nil then return end
                local pawn2 = livePawnFromCtrl(ctrl2); if pawn2 == nil then return end
                -- Convert the exact live dinosaur into a normal replicated corpse.
                -- This preserves the real species/skin/growth and uses the same
                -- corpse transition sequence already proven by BodyDrop.
                local corpseOk, corpseErr = transitionParkedPawnToCorpse(pawn2, growth, steamSnap)
                if not corpseOk then
                    log(string.format(
                        "Park corpse transition PARTIAL steam=%s growth=%.3f errors=%s",
                        steamSnap, tonumber(growth) or 0, tostring(corpseErr)
                    ))
                end
            end)
        end
        local species = (state.classPath:match("BP_(.-)%.") or "dino"):gsub("_C$","")
        return true, string.format("**%s** parked in slot '%s' (%.0f%% growth). Returning to spawn shortly.", species, slot, growth * 100)
    else
        return false, "Failed to save dino state to disk."
    end
end

-- Returns (ok, msg) so IPC callers get a real status.
local function cmdRetrieve(steam, slot)
    slot = slot or "default"
    if not validSlotName(slot) then return false, "Invalid storage slot name." end

    -- Check player is online before queuing
    local gm = findGameMode()
    if gm == nil then return false, "Server not ready." end
    local ctrl; pcall(function() ctrl = gm:GetControllerBySteamId(steam) end)
    if ctrl == nil then return false, "You must be logged into the server." end

    local state = loadState(steam, slot)
    if state == nil then
        return false, string.format("No parked dino found in slot '%s'.", slot)
    end

    -- Species match: player must already be playing the correct species
    local pawn = livePawnFromCtrl(ctrl)
    if pawn == nil then
        local storedSpecies = (state.classPath and state.classPath:match("BP_(.-)%.") or "dino"):gsub("_C$","")
        return false, string.format("You need a live dino to retrieve into. Spawn as %s first.", storedSpecies)
    end
    local liveFull; pcall(function() liveFull = pawn:GetClass():GetFullName() end)
    local liveClass = liveFull and (string.match(liveFull, "^%S+%s+(.+)$") or liveFull) or ""
    local storedClass = state.classPath or ""
    if liveClass ~= storedClass then
        local liveSpecies = (liveClass:match("BP_(.-)%.") or "unknown"):gsub("_C$","")
        local storedSpecies = (storedClass:match("BP_(.-)%.") or "dino"):gsub("_C$","")
        return false, string.format("Species mismatch: you are playing as %s but this slot contains %s.", liveSpecies, storedSpecies)
    end

    -- Gender has no safe setter. Preserve it by requiring the player to spawn
    -- the same sex before redeeming the stored dino.
    local liveFemale; pcall(function() liveFemale = pawn:IsFemale() end)
    if state.isFemale ~= nil and liveFemale ~= nil and state.isFemale ~= liveFemale then
        return false, string.format("Gender mismatch: spawn a %s %s before redeeming this dino.",
            state.isFemale and "female" or "male",
            (storedClass:match("BP_(.-)%.") or "dino"):gsub("_C$",""))
    end

    local species = (state.classPath and state.classPath:match("BP_(.-)%.") or "dino"):gsub("_C$","")
    queueNotify(steam, string.format("Retrieving %s from slot '%s'. Spawn the same species now!", species, slot))

    -- Deferred apply
    if LoopInGameThreadWithDelay ~= nil then
        local steamSnap = tostring(steam)
        local slotSnap = tostring(slot)
        local retrieveHandle
        retrieveHandle = LoopInGameThreadWithDelay(RETRIEVE_DELAY_MS, function()
            if retrieveHandle ~= nil and CancelDelayedAction ~= nil then
                pcall(function() CancelDelayedAction(retrieveHandle) end)
            end
            local gm2 = findGameMode(); if gm2 == nil then return end
            local ctrl2; pcall(function() ctrl2 = gm2:GetControllerBySteamId(steamSnap) end)
            if ctrl2 == nil then return end
            local pawn2 = livePawnFromCtrl(ctrl2)
            if pawn2 == nil then
                queueNotify(steamSnap, "No live dino found — spawn your " .. species .. " first.")
                return
            end
            applyState(pawn2, steamSnap, state, slotSnap)
        end)
    end

    return true, string.format("Retrieving **%s** from slot '%s'. Spawn the same species now!", species, slot)
end

local function cmdGrantPrime(steam)
    if not validSteamId(steam) then return false, "invalid Steam ID" end

    local gm = findGameMode()
    if gm == nil then return false, "Server not ready." end

    local ctrl
    pcall(function() ctrl = gm:GetControllerBySteamId(steam) end)
    if ctrl == nil then return false, "Player is not connected to the server." end

    local pawn = livePawnFromCtrl(ctrl)
    if pawn == nil then return false, "Player does not have a live dinosaur." end

    local growth = nil
    pcall(function() growth = pawn:GetGrowth() end)

    local pe
    pcall(function() pe = pawn:GetEligiblePrimeElderData() end)
    if pe == nil then return false, "Prime Elder data is unavailable for this dinosaur." end

    local alreadyPrime = pe.bIsEligiblePrime == true
    for i = 1, 10 do
        pe["bPrimeCondition" .. tostring(i)] = true
    end
    pe.bIsEligiblePrime = true

    local applied, applyInfo = setEligiblePrimeElderData(pawn, pe, true)
    if not applied then
        return false, "Prime Elder write failed: " .. tostring(applyInfo)
    end

    pcall(function() pawn:ForceNetUpdate() end)

    local className = "dinosaur"
    pcall(function()
        local full = pawn:GetClass():GetFullName()
        className = ((full and full:match("BP_(.-)%.")) or "dinosaur"):gsub("_C$", "")
    end)

    local growthText = ""
    if tonumber(growth) ~= nil then
        local pct = tonumber(growth)
        if pct <= 1.5 then pct = pct * 100 end
        growthText = string.format(" at %.0f%% growth", pct)
    end

    local message
    if alreadyPrime then
        message = string.format("%s is already Prime Elder%s.", className, growthText)
    else
        message = string.format("Prime Elder granted to %s%s. Growth was not changed.", className, growthText)
        queueNotify(steam, "An admin granted Prime Elder to your current dinosaur.")
    end
    return true, message
end

local function cmdStoreInfo(steam)
    local slots = listSlots(steam)
    if #slots == 0 then
        queueNotify(steam, "You have no stored dinos.")
        return
    end
    local parts = {}
    for _, s in ipairs(slots) do
        local species = (s.classPath:match("BP_(.-)%.") or "unknown"):gsub("_C$","")
        parts[#parts+1] = string.format("%s: %s (%.0f%%)", s.slot, species, (s.growth or 0)*100)
    end
    queueNotify(steam, "Stored: " .. table.concat(parts, " | "))
end

-- ============================================================
-- IPC: cmd.flag polling (DinoStorage legacy format)
-- ============================================================

local function percentDecode(value)
    return (tostring(value or ""):gsub("%%(%x%x)", function(hex)
        return string.char(tonumber(hex, 16))
    end))
end

local function keyValueTokens(tokens, startIndex)
    local out = {}
    for i = startIndex or 1, #(tokens or {}) do
        local key, value = tostring(tokens[i] or ""):match("^([A-Za-z0-9_]+)=(.*)$")
        if key then out[key] = value end
    end
    return out
end

local function parseEditColor(raw)
    local r, g, b, a = tostring(raw or ""):match("^([%d%.%-]+),([%d%.%-]+),([%d%.%-]+),([%d%.%-]+)$")
    r, g, b, a = tonumber(r), tonumber(g), tonumber(b), tonumber(a)
    if r == nil or g == nil or b == nil or a == nil then return nil end
    if r < 0 or r > 1 or g < 0 or g > 1 or b < 0 or b > 1 or a < 0 or a > 1 then return nil end
    return { r=r, g=g, b=b, a=a }
end

local function applyParkedEdit(steam, extraArgs)
    local slot = extraArgs[1] or ""
    local mode = extraArgs[2] or ""
    if not validSteamId(steam) then return false, "invalid Steam ID" end
    if not validSlotName(slot) then return false, "invalid slot name" end

    local state = loadState(steam, slot)
    if state == nil then return false, "slot not found: " .. tostring(slot) end
    local values = keyValueTokens(extraArgs, 3)

    if mode == "mutations" then
        state.mutations = state.mutations or {}
        for i = 1, 4 do
            local key = "Slot" .. tostring(i)
            local encoded = values[key]
            if encoded == nil then return false, "missing " .. key end
            state.mutations["MutationSlot" .. tostring(i)] = percentDecode(encoded)
        end
    elseif mode == "skin" then
        local keys = {
            "maleDisplay", "markings", "body", "flank", "underbelly",
            "teeth", "mouth", "claws", "detail1", "eyes",
        }
        local skin = {}
        for _, key in ipairs(keys) do
            local color = parseEditColor(values[key])
            if color == nil then return false, "invalid skin colour: " .. key end
            skin[key] = color
        end
        local variation = tonumber(values.skinVariation)
        local pattern = tonumber(values.patternIndex)
        local theme = tonumber(values.themeIndex)
        if variation == nil or pattern == nil or theme == nil then
            return false, "missing skin pattern data"
        end
        if pattern < 0 or pattern > 65535 or theme < 0 or theme > 65535 then
            return false, "invalid skin pattern data"
        end
        skin.skinVariation = variation
        skin.patternIndex = math.floor(pattern)
        skin.themeIndex = math.floor(theme)
        state.skin = skin
    else
        return false, "unknown edit mode"
    end

    if not saveState(steam, slot, state) then
        return false, "could not write parked dino slot"
    end
    return true, mode == "skin" and "parked skin updated" or "parked mutations updated"
end

local function emitResult(id, steam, tokens, ok, msg)
    local tokensJson = "["
    for i, t in ipairs(tokens) do
        if i > 1 then tokensJson = tokensJson .. "," end
        tokensJson = tokensJson .. '"' .. jsonEscape(t) .. '"'
    end
    tokensJson = tokensJson .. "]"
    local line = string.format(
        '{"id":"%s","ts":%d,"source":"DinoStorage","steam":"%s","args":%s,"ok":%s,"msg":"%s"}',
        jsonEscape(tostring(id or "")), os.time(),
        jsonEscape(tostring(steam)), tokensJson,
        tostring(ok == true), jsonEscape(tostring(msg or ""))
    )
    appendLine(RESULTS_FILE, line)
end

local function pollCmdFlag()
    if not fileExists(CMD_FLAG) then return end
    local stash = CMD_FLAG .. ".processing"
    os.remove(stash)
    os.rename(CMD_FLAG, stash)
    local body = readAll(stash)
    if body == nil or body == "" then os.remove(stash); return end

    for line in body:gmatch("[^\n]+") do
        -- Format: [id] verb steam [extra...]
        local cmdId, verb, rest = line:match("^%[([^%]]*)%]%s+(%S+)%s*(.*)")
        if cmdId == nil then
            verb, rest = line:match("^(%S+)%s*(.*)")
            cmdId = ""
        end

        if verb ~= nil then
            local tokens = {}
            for tok in (rest or ""):gmatch("%S+") do tokens[#tokens+1] = tok end
            local steam = tokens[1] or ""
            local extraArgs = {}
            for i = 2, #tokens do extraArgs[#extraArgs+1] = tokens[i] end

            local ok = false; local msg = "unknown verb"

            if verb == "store" then
                local slot = extraArgs[1] or "default"
                ok, msg = cmdStore(steam, slot)
                ok = ok == true
            elseif verb == "retrieve" then
                local slot = extraArgs[1] or "default"
                ok, msg = cmdRetrieve(steam, slot)
                ok = ok == true
            elseif verb == "delete" then
                local slot = extraArgs[1] or "default"
                if not validSlotName(slot) then
                    ok = false; msg = "invalid slot name"
                else
                    local path = slotFile(steam, slot)
                    if not fileExists(path) then
                        ok = false; msg = "slot not found: " .. tostring(slot)
                    else
                        local removed = deleteSlot(steam, slot)
                        if removed and not fileExists(path) then
                            ok = true; msg = "slot deleted"
                        else
                            ok = false; msg = "slot delete failed"
                        end
                    end
                end
            elseif verb == "edit" then
                ok, msg = applyParkedEdit(steam, extraArgs)
                ok = ok == true
            elseif verb == "prime" then
                ok, msg = cmdGrantPrime(steam)
                ok = ok == true
            elseif verb == "grant" then
                local slot = extraArgs[1]
                local classPath = extraArgs[2]
                local growth = extraArgs[3]
                local isPrime = extraArgs[4]
                local orderId = extraArgs[5]
                local catalogId = extraArgs[6]
                local speciesId = extraArgs[7]
                ok, msg = writeMarketplaceGrant(
                    steam, slot, classPath, growth, isPrime,
                    orderId, catalogId, speciesId
                )
                ok = ok == true
            elseif verb == "rename" then
                local oldSlot = extraArgs[1] or "default"
                local newSlot = extraArgs[2]
                if not validSlotName(oldSlot) or newSlot == nil or newSlot == "" or not validSlotName(newSlot) then
                    ok = false; msg = "invalid or missing slot name"
                else
                    local oldPath = slotFile(steam, oldSlot)
                    if not fileExists(oldPath) then
                        ok = false; msg = "slot not found: " .. oldSlot
                    else
                        local newPath = slotFile(steam, newSlot)
                        if fileExists(newPath) then
                            ok = false; msg = "a slot named '" .. newSlot .. "' already exists"
                        else
                            local renameOk = os.rename(oldPath, newPath)
                            if renameOk then
                                ok = true; msg = string.format("renamed '%s' to '%s'", oldSlot, newSlot)
                            else
                                ok = false; msg = "rename failed"
                            end
                        end
                    end
                end
            elseif verb == "connected" then
                local gm = findGameMode()
                if gm == nil then
                    ok = false; msg = "Server not ready."
                else
                    local ctrl; pcall(function() ctrl = gm:GetControllerBySteamId(steam) end)
                    if ctrl ~= nil then
                        ok = true; msg = "online"
                    else
                        ok = false; msg = "You are not connected to the server."
                    end
                end
            elseif verb == "list" then
                local slots = listSlots(steam)
                local listJson = "["
                for i, s in ipairs(slots) do
                    if i > 1 then listJson = listJson .. "," end
                    local state = loadState(steam, s.slot)
                    local mut = (state and state.mutations) or {}
                    local mutJson = string.format(
                        '{"Slot1":"%s","Slot2":"%s","Slot3":"%s","Slot4":"%s",' ..
                        '"ParentSlot1":"%s","ParentSlot2":"%s","ParentSlot3":"%s","ParentSlot4":"%s",' ..
                        '"ElderSlot1A":"%s","ElderSlot1B":"%s","ElderSlot2A":"%s","ElderSlot2B":"%s",' ..
                        '"ElderSlot3A":"%s","ElderSlot3B":"%s","ElderSlot4A":"%s","ElderSlot4B":"%s"}',
                        jsonEscape(mut.MutationSlot1 or ""), jsonEscape(mut.MutationSlot2 or ""),
                        jsonEscape(mut.MutationSlot3 or ""), jsonEscape(mut.MutationSlot4 or ""),
                        jsonEscape(mut.ParentMutationSlot1 or ""), jsonEscape(mut.ParentMutationSlot2 or ""),
                        jsonEscape(mut.ParentMutationSlot3 or ""), jsonEscape(mut.ParentMutationSlot4 or ""),
                        jsonEscape(mut.ElderMutationSlot1A or ""), jsonEscape(mut.ElderMutationSlot1B or ""),
                        jsonEscape(mut.ElderMutationSlot2A or ""), jsonEscape(mut.ElderMutationSlot2B or ""),
                        jsonEscape(mut.ElderMutationSlot3A or ""), jsonEscape(mut.ElderMutationSlot3B or ""),
                        jsonEscape(mut.ElderMutationSlot4A or ""), jsonEscape(mut.ElderMutationSlot4B or "")
                    )
                    local skin = (state and state.skin) or {}
                    local skinJson = string.format(
                        '{"maleDisplay":%s,"markings":%s,"body":%s,"flank":%s,"underbelly":%s,' ..
                        '"teeth":%s,"mouth":%s,"claws":%s,"detail1":%s,"eyes":%s,' ..
                        '"skinVariation":%.6f,"patternIndex":%d,"themeIndex":%d}',
                        colorJson(skin.maleDisplay), colorJson(skin.markings), colorJson(skin.body),
                        colorJson(skin.flank), colorJson(skin.underbelly), colorJson(skin.teeth),
                        colorJson(skin.mouth), colorJson(skin.claws), colorJson(skin.detail1),
                        colorJson(skin.eyes), tonumber(skin.skinVariation) or 0,
                        math.floor(tonumber(skin.patternIndex) or 0), math.floor(tonumber(skin.themeIndex) or 0)
                    )
                    listJson = listJson .. string.format(
                        '{"slot":"%s","classPath":"%s","growth":%.6f,"capturedAt":%d,' ..
                        '"isFemale":%s,"isPrime":%s,"skin":%s,"mutations":%s}',
                        jsonEscape(s.slot), jsonEscape(s.classPath), s.growth, s.capturedAt,
                        boolOrNull(state and state.isFemale), boolOrNull(state and state.isPrime),
                        skinJson, mutJson
                    )
                end
                listJson = listJson .. "]"
                ok = true; msg = listJson
            end

            emitResult(cmdId, steam, tokens, ok, msg)
        end
    end

    os.remove(stash)
end

-- ============================================================
-- Boot
-- ============================================================

local function safeCall(label, fn)
    local ok, err = pcall(fn)
    if not ok then log(string.format("safeCall(%s) failed: %s", label, tostring(err))) end
    return ok, err
end

log(string.format("Loading; version=%s", MOD_VERSION))

presenceRegisterHook()
presenceStartRefreshTick()

if LoopInGameThreadWithDelay ~= nil then
    local bootHandle
    bootHandle = LoopInGameThreadWithDelay(5000, function()
        log(string.format("Boot; version=%s", MOD_VERSION))
        -- Create Saved/ and stored/ subdirectory if they don't exist
        ensureDir(SAVED_DIR)
        ensureDir(STORED_DIR)
        local testPath = SAVED_DIR .. "/.keep"
        local tf = io.open(testPath, "wb")
        if tf then tf:write(""); tf:close()
        else log("WARNING: cannot write to " .. SAVED_DIR .. " — directory creation may have failed!") end
        safeCall("loadConfig", loadConfig)
        if bootHandle ~= nil and CancelDelayedAction ~= nil then
            pcall(function() CancelDelayedAction(bootHandle) end)
        end
    end)

    LoopInGameThreadWithDelay(POLL_INTERVAL_MS, function()
        safeCall("drainNotifies", drainNotifies)
        safeCall("pollCmdFlag",   pollCmdFlag)

        local reload = consumeFlag(RELOAD_FLAG)
        if reload ~= nil and RestartCurrentMod ~= nil then
            log("RELOAD")
            RestartCurrentMod()
        end
    end)
end

log(string.format("Loaded; version=%s", MOD_VERSION))