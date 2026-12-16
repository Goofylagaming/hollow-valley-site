-- HerbiCare v002.5
-- Herbivore quality-of-life for Hollow Valley (The Isle: Evrima, UE4SS 3.x Lua).
--
-- Three parts, all controlled from Saved/config.txt:
--   1. Probe (read-only): logs plant / fruit / migration-zone values and which
--      nutrient functions fire, so the boost can be tuned from real numbers.
--   2. Plant boost (OFF by default): multiplies ATIEdiblePlant.NutrientMultiplier
--      (and optionally the plant food values) on every plant on the map.
--   3. Fruit drops (experimental): spawns a bigger fruit next to a player,
--      the herbivore version of a body drop.
--
-- Commands: one per line in Saved/commands.txt (consumed every 2 s), or the
-- usual Saved/inbox.ndjson records ({"id":..,"steam":..,"args":[...]}).
--   probe                         run the probe now
--   status                        log current settings and counters
--   reload                        re-read config.txt (boost applies/restores)
--   boost on|off                  switch the plant boost (not saved to config)
--   fruitdrop <steam64> [kind] [scale] [count]
--   fruitkinds                    log the fruit classes seen on the map
--   nutrients <steam64>           log the player's nutrient fields (alpha/beta/gamma)
--
-- v002: players type !fruitdrop (or !fruit) in game chat. The mod reads chat
-- from TheIsle.log, gives a big fruit plus a share of all three nutrients, and
-- puts that player on a cooldown (15 min default, kept across restarts).
--
-- v002.5: the nutrient bonus comes from eating the dropped plant (bite mode):
-- each bite near the drop gives fruitdrop_bite_bonus of each nutrient, up to
-- fruitdrop_nutrient_bonus per drop. "A full bar" is sized to each dino's
-- growth (nutrient_full_value at nutrient_ref_growth). Owners listed in
-- fruitdrop_admins can type !fruitreset [steam64] to clear a cooldown.
-- reload.flag is ignored: RestartCurrentMod hung the server on 7 Dec.
--
-- v002.6 out-of-zone eating (outzone_enabled, OFF by default): when a herbivore
-- bites a plant that is NOT in its active migration zone, the game gives no
-- nutrients, so the mod adds them: plant FoodValueCarb/Protein/Lipid x
-- NutrientMultiplier x outzone_k x outzone_share. outzone_learn logs what an
-- in-zone bite really gives, to set outzone_k (command: outzone).
--
-- v002.7: out-of-zone eating is ON by default. outzone_k=auto uses the ratio
-- measured from real in-zone bites once outzone_min_samples are seen (kept in
-- Saved/outzone-k.txt across restarts), and outzone_k_fallback until then.
-- Loose fruit (TIFruitBase) is covered as well as ground plants.
--
-- v002.7.1 (from the first live day, 16 Dec): a plant's FoodValue* is what is
-- LEFT on it, so the bite size is the drop in that value between ticks, not
-- the value itself. The eaten plant = the nearby plant whose value dropped.
-- Loose fruit has no readable values: it pays outzone_fruit_share of a full
-- bar per bite (nuts lipid, other fruit carb). Carnivores are skipped, our own
-- fruit-drop bonus no longer pollutes learning, cached objects are checked by
-- class (one bite resolved to TIWorldSettings), and learning restarts in
-- Saved/outzone-k2.txt.

local MOD_NAME    = "HerbiCare"
local MOD_VERSION = "v002.7.1"

local function resolveModRoot()
    local source = debug.getinfo(1, "S").source or ""
    if source:sub(1, 1) == "@" then source = source:sub(2) end
    source = source:gsub("\\", "/")
    return source:match("^(.*)/Scripts/[^/]+$")
end

local MOD_ROOT     = assert(resolveModRoot(), "HerbiCare cannot resolve its Scripts directory")
local MODS_ROOT    = MOD_ROOT:match("^(.*)/[^/]+$")
local SAVED_DIR    = MOD_ROOT .. "/Saved"
local CONFIG_PATH  = SAVED_DIR .. "/config.txt"
local COMMANDS     = SAVED_DIR .. "/commands.txt"
local INBOX_PATH   = SAVED_DIR .. "/inbox.ndjson"
local PROBE_DIR    = SAVED_DIR .. "/probes"
local RESULTS_FILE = MODS_ROOT and (MODS_ROOT .. "/CommandBridge/Saved/results.ndjson") or nil
local RELOAD_FLAG  = SAVED_DIR .. "/reload.flag"

local function log(msg)
    print(string.format("[%s] %s\n", MOD_NAME, tostring(msg)))
end

---------------------------------------------------------------------------
-- small file helpers
---------------------------------------------------------------------------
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
    f:write(line .. "\n")
    f:close()
    return true
end

local function ensureDir(path)
    os.execute('mkdir "' .. path:gsub("/", "\\") .. '" 2>nul')
end

local function takeFile(path)
    -- rename first so a writer appending at the same moment is not lost
    if not fileExists(path) then return nil end
    local stash = path .. ".processing"
    if not fileExists(stash) then
        if not os.rename(path, stash) then return nil end
    end
    local body = readAll(stash)
    os.remove(stash)
    return body
end

local function jsonEscape(s)
    s = tostring(s or "")
    return (s:gsub("\\", "\\\\"):gsub('"', '\\"'):gsub("\n", "\\n"):gsub("\r", "\\r"):gsub("\t", "\\t"))
end

local function jsonReadString(body, key)
    return string.match(body or "", '"' .. key .. '"%s*:%s*"([^"]*)"')
end

---------------------------------------------------------------------------
-- config
---------------------------------------------------------------------------
local DEFAULTS = {
    probe_on_boot                 = "false", -- run one probe ~2 min after boot
    probe_hooks                   = "false", -- log nutrient function calls (read-only)
    probe_hook_minutes            = "30",    -- hooks stop logging after this
    probe_hook_log_limit          = "400",   -- max hook lines per boot
    boost_enabled                 = "false", -- plant boost master switch
    plant_nutrient_multiplier     = "1.5",   -- x NutrientMultiplier on every plant
    plant_food_value_multiplier   = "1.0",   -- x FoodValueCarb/Protein/Lipid on every plant
    plant_force_can_give_nutrients= "false", -- set bCanGiveNutrients=true on every plant
    zone_spawn_multiplier         = "1.0",   -- x MigrationSpawnMultiplier on migration zones
    zone_respawn_time_multiplier  = "1.0",   -- x FoodRespawnTimeMultiplier (lower = faster)
    boost_batch_size              = "400",   -- plants touched per 2 s tick
    fruitdrop_enabled             = "true",
    fruitdrop_default_scale       = "2.5",
    fruitdrop_max_scale           = "4.0",
    fruitdrop_food_multiplier     = "3.0",   -- x food values on dropped fruit
    fruitdrop_max_count           = "5",
    chat_commands_enabled         = "true",  -- !fruitdrop / !fruit in game chat
    fruitdrop_mode                = "plant", -- plant = an edible ground plant (melon/pumpkin); fruit = a loose fruit actor
    fruitdrop_plant_kinds         = "melon,pumpkin",
    fruitdrop_lifetime_minutes    = "10",    -- dropped plants/fruit disappear after this
    fruitdrop_link_zone           = "true",  -- tie the dropped plant to the player's migration zone
    nutrient_full_value           = "1800",  -- raw value of a full nutrient bar at nutrient_ref_growth (7 Dec calibration)
    nutrient_scale_by             = "growth",-- growth = bar size follows the dino's growth; none = fixed
    nutrient_ref_growth           = "1.0",   -- growth at which a full bar is nutrient_full_value
    nutrient_growth_exponent      = "1.0",   -- full = value * (growth / ref) ^ exponent
    fruitdrop_cooldown_minutes    = "15",
    fruitdrop_nutrient_bonus      = "0.30",  -- share of a full bar per drop, each nutrient (0-0.5)
    fruitdrop_bonus_mode          = "bite",  -- bite = given as the drop is eaten; instant = all at !fruitdrop
    fruitdrop_bite_bonus          = "0.10",  -- share given per bite (bite mode)
    fruitdrop_bite_radius_m       = "8",     -- a bite counts when the eater is this close to the drop
    fruitdrop_admins              = "76561198038977506", -- may use !fruitreset
    outzone_enabled               = "true",  -- give nutrients for plants eaten outside the player's zone
    outzone_learn                 = "true",  -- log in-zone bites to measure outzone_k
    outzone_share                 = "1.0",   -- 1.0 = same as eating in zone
    outzone_k                     = "auto",  -- raw nutrient per (plant food value x NutrientMultiplier); auto = learned
    outzone_k_fallback            = "1.0",   -- used by auto until enough in-zone bites are measured
    outzone_min_samples           = "3",     -- in-zone bites needed before the learned value is used
    outzone_include_fruit         = "true",  -- also cover loose fruit (TIFruitBase)
    outzone_fruit_share           = "0.03",  -- loose fruit: share of a full bar per bite (fruit values are unreadable)
    outzone_exclude               = "Tyrannosaurus,Allosaurus,Carnotaurus,Ceratosaurus,Deinosuchus,Herrerasaurus,Dilophosaurus,Troodon,Pteranodon",
    outzone_radius_m              = "6",     -- the plant being eaten is the nearest one within this
    outzone_max_raw_per_bite      = "600",   -- safety cap per nutrient per bite
    fruitdrop_kinds               = "orange,mango,melon,papaya,banana,jackfruit,coconut,pumpkin,cashew,brazilnut",
    chat_log_path                 = "",      -- blank = TheIsle\Saved\Logs\TheIsle.log
}

local cfg = {}

local function cfgBool(k) return tostring(cfg[k]):lower() == "true" end
local function cfgNum(k)  return tonumber(cfg[k]) or tonumber(DEFAULTS[k]) or 0 end

local function writeDefaultConfig()
    local keys = {}
    for k in pairs(DEFAULTS) do keys[#keys + 1] = k end
    table.sort(keys)
    local f = io.open(CONFIG_PATH, "wb")
    if f == nil then return end
    f:write("# HerbiCare settings. Edit, then put the word reload in commands.txt.\n")
    for _, k in ipairs(keys) do f:write(k .. "=" .. DEFAULTS[k] .. "\n") end
    f:close()
end

local function loadConfig()
    for k, v in pairs(DEFAULTS) do cfg[k] = v end
    if not fileExists(CONFIG_PATH) then writeDefaultConfig() end
    local body = readAll(CONFIG_PATH) or ""
    for line in body:gmatch("[^\r\n]+") do
        local k, v = line:match("^%s*([%w_]+)%s*=%s*(.-)%s*$")
        if k and v and not line:match("^%s*#") then cfg[k] = v end
    end
    -- safety clamps
    cfg.plant_nutrient_multiplier   = tostring(math.max(0.1, math.min(5, cfgNum("plant_nutrient_multiplier"))))
    cfg.plant_food_value_multiplier = tostring(math.max(0.1, math.min(5, cfgNum("plant_food_value_multiplier"))))
    cfg.zone_spawn_multiplier       = tostring(math.max(0.1, math.min(5, cfgNum("zone_spawn_multiplier"))))
    cfg.zone_respawn_time_multiplier= tostring(math.max(0.1, math.min(5, cfgNum("zone_respawn_time_multiplier"))))
end

---------------------------------------------------------------------------
-- UE helpers
---------------------------------------------------------------------------
local function valid(obj)
    if obj == nil then return false end
    local ok, v = pcall(function() return obj:IsValid() end)
    return ok and v == true
end

local function findAll(name)
    local ok, list = pcall(function() return FindAllOf(name) end)
    if ok and type(list) == "table" then return list end
    return {}
end

local function prop(obj, name)
    local ok, v = pcall(function() return obj[name] end)
    if not ok then return nil end
    return v
end

local function setProp(obj, name, value)
    return pcall(function() obj[name] = value end)
end

local function fmt(v)
    if v == nil then return "nil" end
    local t = type(v)
    if t == "number" then return string.format("%.4g", v) end
    if t == "boolean" or t == "string" then return tostring(v) end
    local ok, s = pcall(function() return v:GetFullName() end)
    if ok and s then return s end
    ok, s = pcall(function() return v:ToString() end)
    if ok and s then return s end
    return tostring(v)
end

local function className(obj)
    local ok, n = pcall(function() return obj:GetClass():GetFName():ToString() end)
    if ok and n then return n end
    return "?"
end

local function classFullName(obj)
    local ok, n = pcall(function() return obj:GetClass():GetFullName() end)
    if ok and n then return n end
    return "?"
end

local function addrOf(obj)
    local ok, a = pcall(function() return obj:GetAddress() end)
    if ok then return a end
    return nil
end

local function location(actor)
    local ok, loc = pcall(function() return actor:K2_GetActorLocation() end)
    if ok and loc then return { X = loc.X, Y = loc.Y, Z = loc.Z } end
    return nil
end

local function dist2(a, b)
    local dx, dy, dz = a.X - b.X, a.Y - b.Y, a.Z - b.Z
    return dx * dx + dy * dy + dz * dz
end

local function findGameMode()
    for _, name in ipairs({ "BP_SurvivalGameMode_C", "TISurvivalGameMode", "TIGameModeBase", "GameModeBase" }) do
        local gm
        pcall(function() gm = FindFirstOf(name) end)
        if valid(gm) then return gm end
    end
    return nil
end

local function playerPawns()
    local out = {}
    for _, d in ipairs(findAll("TIDinosaurBase")) do
        if valid(d) then
            local ctrl = prop(d, "Controller")
            if valid(ctrl) and className(ctrl):find("PlayerController") then
                out[#out + 1] = d
            end
        end
    end
    return out
end

local function pawnForSteam(steam)
    local gm = findGameMode()
    if gm == nil then return nil, "no game mode" end
    local ctrl
    pcall(function() ctrl = gm:GetControllerBySteamId(steam) end)
    if not valid(ctrl) then return nil, "player not found or not online" end
    local pawn
    pcall(function() pawn = ctrl:K2_GetPawn() end)
    if not valid(pawn) then return nil, "player has no pawn" end
    return pawn, nil
end

---------------------------------------------------------------------------
-- 1. Probe
---------------------------------------------------------------------------
local PLANT_PROPS = {
    "NutrientMultiplier", "bCanGiveNutrients", "bCanBeEaten", "bIsJuvenileOnly", "MigrationPlant",
    "FoodValueCarb", "FoodValueProtein", "FoodValueLipid",
    "CarbProportion", "ProteinProportion", "LipidProportion",
    "RootsCarbProportion", "RootsProteinProportion", "RootsLipidProportion",
    "bHasRoots", "bWasConsumed", "bIsTreeType", "bIsStaticSpawner",
    "MinAmountOfFruits", "MaxAmountOfFruits", "FruitBaseToSpawn", "Spawner",
}
local FRUIT_PROPS = {
    "FoodIntakeMultiplier", "FoodValue", "MaxFoodValue", "NutrientMultiplier",
    "FoodValueCarb", "FoodValueProtein", "FoodValueLipid",
    "CarbProportion", "ProteinProportion", "LipidProportion", "bRemovedHusk", "bOpened",
}
local ZONE_PROPS = {
    "ZoneDebugLabel", "bShouldUseMigration", "bShouldZoneSpawnPlants", "bEligibleForSpeciesMigration",
    "bEligibleForPlayerMigration", "bJuvenilesZone", "AssignedHerbivore", "MigrationSpawnMultiplier",
    "FoodRespawnTimeMultiplier", "AmountToBeSpawned", "BaseAmountToBeSpawned", "MinimumZoneAmountToBeSpawned",
    "bBecameMassMigration", "bStayActive", "bMigrateHere", "NumberOfActivations", "EdiblePlantClassToSpawn",
}
local MANAGER_PROPS = {
    "TimeBetweenMigrationChecks", "SpeciesMigrationDefaultDuration", "SpeciesMigrationDefaultRestDuration",
    "SpeciesMigrationMaxDuration", "TimeToCheckForMassMigration", "TimeToWaitToDisableMassMigration",
    "TimeToWaitWithNoMigrations", "bMigrationSystemEnabled", "bMigrationsEnabled", "bShouldHaveMassMigration",
    "MasterMigrationZone", "LastSetMassMigrationZone",
}
local DINO_PROPS = {
    "PlayerMigrationZone", "PreviousPlayerMigrationZone", "LastNutrientEaten", "bMalnutrition",
    "NutrientsStruct", "FoodValue", "MaxFoodValue", "bGroupMigrationQualified", "bGroupMigrationOnCooldown",
}

local function dumpProps(lines, prefix, obj, props)
    local parts = {}
    for _, p in ipairs(props) do
        local v = prop(obj, p)
        if v ~= nil then parts[#parts + 1] = p .. "=" .. fmt(v) end
    end
    lines[#lines + 1] = prefix .. table.concat(parts, " ")
end

local hookLog
local runProbeInner
local function runProbe(reason)
    if hookLog then hookLog.paused = true end
    local ok, a, b = pcall(function() return runProbeInner(reason) end)
    if hookLog then hookLog.paused = false end
    if not ok then return false, "probe error: " .. tostring(a) end
    return a, b
end

runProbeInner = function(reason)
    ensureDir(PROBE_DIR)
    local lines = {}
    local function add(s) lines[#lines + 1] = s end
    add(string.format("HerbiCare %s probe | %s | reason=%s | boost=%s", MOD_VERSION, os.date("!%Y-%m-%dT%H:%M:%SZ"),
        tostring(reason), tostring(cfgBool("boost_enabled"))))

    -- plants: counts per class, NutrientMultiplier histogram, 3 samples per class
    local plants = findAll("TIEdiblePlant")
    add(string.format("PLANTS total=%d", #plants))
    local perClass, samples, hist, migr = {}, {}, {}, { yes = 0, no = 0 }
    for _, p in ipairs(plants) do
        if valid(p) then
            local cn = className(p)
            perClass[cn] = (perClass[cn] or 0) + 1
            local nm = prop(p, "NutrientMultiplier")
            local key = cn .. " NM=" .. fmt(nm)
            hist[key] = (hist[key] or 0) + 1
            if prop(p, "MigrationPlant") == true then migr.yes = migr.yes + 1 else migr.no = migr.no + 1 end
            samples[cn] = samples[cn] or {}
            if #samples[cn] < 3 then samples[cn][#samples[cn] + 1] = p end
        end
    end
    add(string.format("PLANTS MigrationPlant=true:%d false:%d", migr.yes, migr.no))
    for cn, n in pairs(perClass) do add(string.format("PLANT CLASS %s count=%d", cn, n)) end
    for k, n in pairs(hist) do add(string.format("PLANT HIST %s count=%d", k, n)) end
    for cn, list in pairs(samples) do
        for i, p in ipairs(list) do
            add(string.format("PLANT SAMPLE %s #%d class=%s", cn, i, classFullName(p)))
            dumpProps(lines, "   ", p, PLANT_PROPS)
            local ok, fv = pcall(function() return p:GetFoodValue() end)
            add("   GetFoodValue()=" .. (ok and fmt(fv) or ("ERR " .. tostring(fv))))
        end
    end

    -- fruit
    local fruit = findAll("TIFruitBase")
    add(string.format("FRUIT total=%d", #fruit))
    local fSeen = {}
    for _, f in ipairs(fruit) do
        if valid(f) then
            local cn = className(f)
            fSeen[cn] = (fSeen[cn] or 0) + 1
            if fSeen[cn] <= 2 then
                add(string.format("FRUIT SAMPLE %s class=%s", cn, classFullName(f)))
                dumpProps(lines, "   ", f, FRUIT_PROPS)
            end
        end
    end
    for cn, n in pairs(fSeen) do add(string.format("FRUIT CLASS %s count=%d", cn, n)) end

    -- migration zones / spawners
    local zones = findAll("TIEdibleSpawner")
    add(string.format("ZONES total=%d", #zones))
    for i, z in ipairs(zones) do
        if valid(z) and i <= 60 then
            dumpProps(lines, string.format("ZONE #%d %s ", i, className(z)), z, ZONE_PROPS)
            local ok, act = pcall(function() return z:GetIsMigrationActive() end)
            if ok then add("   GetIsMigrationActive()=" .. fmt(act)) end
        end
    end
    for _, m in ipairs(findAll("TIMigrationManager")) do
        if valid(m) then dumpProps(lines, "MANAGER " .. className(m) .. " ", m, MANAGER_PROPS) end
    end

    -- online players: zone + is nearest plant "in my migration"
    local pawns = playerPawns()
    add(string.format("PLAYERS online pawns=%d", #pawns))
    for _, d in ipairs(pawns) do
        local loc = location(d)
        dumpProps(lines, "PLAYER " .. className(d) .. " ", d, DINO_PROPS)
        if loc then
            local best, bestD
            for _, p in ipairs(plants) do
                local pl = valid(p) and location(p)
                if pl then
                    local dd = dist2(loc, pl)
                    if bestD == nil or dd < bestD then best, bestD = p, dd end
                end
            end
            if best then
                add(string.format("   nearest plant %s at %.0f m, NM=%s MigrationPlant=%s", className(best),
                    math.sqrt(bestD) / 100, fmt(prop(best, "NutrientMultiplier")), fmt(prop(best, "MigrationPlant"))))
                local ok, r = pcall(function() return d:IsPlantInMyActiveMigration(best) end)
                add("   IsPlantInMyActiveMigration(nearest)=" .. (ok and fmt(r) or ("ERR " .. tostring(r))))
                local ok2, r2 = pcall(function() return d:IsMyActiveMigrationZone(prop(best, "Spawner")) end)
                add("   IsMyActiveMigrationZone(plant.Spawner)=" .. (ok2 and fmt(r2) or ("ERR " .. tostring(r2))))
            end
        end
    end

    local path = string.format("%s/probe-%s.txt", PROBE_DIR, os.date("!%Y%m%d-%H%M%S"))
    local f = io.open(path, "wb")
    if f then f:write(table.concat(lines, "\n") .. "\n"); f:close() end
    log(string.format("probe done: plants=%d fruit=%d zones=%d players=%d -> %s", #plants, #fruit, #zones, #pawns, path))
    return true, "probe written to " .. path
end

-- hooks: read-only, rate-limited logging of who calls the nutrient functions
hookLog = { count = 0, stopAt = 0, ids = {}, paused = false }
local HOOK_TARGETS = {
    "/Script/TheIsle.TIDinosaurBase:IsPlantInMyActiveMigration",
    "/Script/TheIsle.TIDinosaurBase:IsMyActiveMigrationZone",
    "/Script/TheIsle.TIDinosaurBase:SetServerLastNutrientEaten",
    "/Script/TheIsle.TIDinosaurBase:AddNutrient",
    "/Script/TheIsle.TICharacterBase:AddNutrient",
    "/Script/TheIsle.TIDinosaurBase:SetNutrientValue",
    "/Script/TheIsle.TIDinosaurBase:CheckAndApplyNutrientBoost",
    "/Script/TheIsle.TIDinosaurBase:OnEnteredPlayerMigrationZone",
    "/Script/TheIsle.TIEdiblePlant:SetFoodValue",
    "/Script/TheIsle.TIEdiblePlant:SetNutrientFoodValue",
    "/Script/TheIsle.TIFruitBase:CalculateAndSetFoodWeightValues",
}

local function installHooks()
    if RegisterHook == nil then log("RegisterHook missing; hooks skipped"); return end
    hookLog.stopAt = os.time() + cfgNum("probe_hook_minutes") * 60
    local limit = cfgNum("probe_hook_log_limit")
    for _, fn in ipairs(HOOK_TARGETS) do
        local short = fn:match(":(.+)$")
        local ok, pre, post = pcall(function()
            return RegisterHook(fn, function(ctx, ...)
                if hookLog.paused or hookLog.count >= limit or os.time() > hookLog.stopAt then return end
                hookLog.count = hookLog.count + 1
                local args = {}
                for i, a in ipairs({ ... }) do
                    local v
                    pcall(function() v = a:get() end)
                    args[i] = fmt(v)
                end
                local self
                pcall(function() self = ctx:get() end)
                log(string.format("HOOK %s self=%s args=[%s]", short, self and className(self) or "?",
                    table.concat(args, ", ")))
            end)
        end)
        if ok then
            hookLog.ids[#hookLog.ids + 1] = { fn, pre, post }
            log("hook ok: " .. fn)
        else
            log("hook skipped: " .. fn .. " (" .. tostring(pre) .. ")")
        end
    end
end

local function removeHooksIfExpired()
    if #hookLog.ids == 0 then return end
    if os.time() <= hookLog.stopAt and hookLog.count < cfgNum("probe_hook_log_limit") then return end
    if UnregisterHook ~= nil then
        for _, h in ipairs(hookLog.ids) do pcall(function() UnregisterHook(h[1], h[2], h[3]) end) end
    end
    log(string.format("hooks finished after %d lines", hookLog.count))
    hookLog.ids = {}
end

---------------------------------------------------------------------------
-- 2. Plant boost
---------------------------------------------------------------------------
-- original values per actor address, so values never compound and can be restored
local plantOrig, zoneOrig = {}, {}
local boostCursor, boostList, boostStats = 1, nil, { touched = 0, restored = 0, passes = 0 }

local function nearlyEq(a, b) return a ~= nil and b ~= nil and math.abs(a - b) < 1e-4 end

local function applyToPlant(p, on)
    local a = addrOf(p)
    if a == nil then return end
    local nm = prop(p, "NutrientMultiplier")
    if type(nm) ~= "number" then return end
    local rec = plantOrig[a]
    local mult = cfgNum("plant_nutrient_multiplier")
    local fmult = cfgNum("plant_food_value_multiplier")
    -- new actor at a reused address: current value is not what we set
    if rec and not nearlyEq(nm, rec.setNM) then rec = nil end
    if rec == nil then
        rec = { NM = nm, C = prop(p, "FoodValueCarb"), P = prop(p, "FoodValueProtein"), L = prop(p, "FoodValueLipid"),
                CG = prop(p, "bCanGiveNutrients") }
        plantOrig[a] = rec
    end
    if on then
        rec.setNM = rec.NM * mult
        setProp(p, "NutrientMultiplier", rec.setNM)
        if type(rec.C) == "number" then setProp(p, "FoodValueCarb", rec.C * fmult) end
        if type(rec.P) == "number" then setProp(p, "FoodValueProtein", rec.P * fmult) end
        if type(rec.L) == "number" then setProp(p, "FoodValueLipid", rec.L * fmult) end
        if cfgBool("plant_force_can_give_nutrients") then
            pcall(function() p:SetCanGiveNutrients(true) end)
            setProp(p, "bCanGiveNutrients", true)
        end
        boostStats.touched = boostStats.touched + 1
    else
        setProp(p, "NutrientMultiplier", rec.NM)
        if type(rec.C) == "number" then setProp(p, "FoodValueCarb", rec.C) end
        if type(rec.P) == "number" then setProp(p, "FoodValueProtein", rec.P) end
        if type(rec.L) == "number" then setProp(p, "FoodValueLipid", rec.L) end
        if type(rec.CG) == "boolean" then setProp(p, "bCanGiveNutrients", rec.CG) end
        plantOrig[a] = nil
        boostStats.restored = boostStats.restored + 1
    end
end

local function applyZones(on)
    for _, z in ipairs(findAll("TIEdibleSpawner")) do
        if valid(z) then
            local a = addrOf(z)
            local rec = zoneOrig[a]
            if rec == nil then
                rec = { S = prop(z, "MigrationSpawnMultiplier"), R = prop(z, "FoodRespawnTimeMultiplier") }
                zoneOrig[a] = rec
            end
            if type(rec.S) == "number" then
                setProp(z, "MigrationSpawnMultiplier", on and rec.S * cfgNum("zone_spawn_multiplier") or rec.S)
            end
            if type(rec.R) == "number" then
                setProp(z, "FoodRespawnTimeMultiplier", on and rec.R * cfgNum("zone_respawn_time_multiplier") or rec.R)
            end
        end
    end
end

-- walks the plant list in batches so a 10x plant map does not hitch the server
local function boostTick()
    local on = cfgBool("boost_enabled")
    if not on and next(plantOrig) == nil then return end
    if boostList == nil or boostCursor > #boostList then
        boostList = findAll("TIEdiblePlant")
        boostCursor = 1
        boostStats.passes = boostStats.passes + 1
        applyZones(on)
        if not on then
            -- restore pass: only actors we changed
            for _, p in ipairs(boostList) do
                if valid(p) and plantOrig[addrOf(p)] then applyToPlant(p, false) end
            end
            plantOrig = {}
            boostList = nil
            return
        end
    end
    local last = math.min(#boostList, boostCursor + cfgNum("boost_batch_size") - 1)
    for i = boostCursor, last do
        local p = boostList[i]
        if valid(p) then pcall(applyToPlant, p, true) end
    end
    boostCursor = last + 1
end

---------------------------------------------------------------------------
-- 3. Fruit drops
---------------------------------------------------------------------------
local FRUIT_KINDS = { orange = "Orange", melon = "Melon", coconut = "Coconut", jackfruit = "Jackfruit", mango = "Mango",
    papaya = "Papaya", banana = "Banana", pumpkin = "Pumpkin", cashew = "Cashew", brazilnut = "Brazilnut" }

local function fruitClassFor(kind)
    if kind == nil or kind == "" or kind == "random" then
        local list = {}
        for k in tostring(cfg.fruitdrop_kinds or ""):gmatch("[%w]+") do list[#list + 1] = k end
        kind = #list > 0 and list[math.random(#list)] or "orange"
    end
    local want = FRUIT_KINDS[kind:lower()] or kind
    for _, f in ipairs(findAll("TIFruitBase")) do
        if valid(f) and className(f):lower():find(want:lower(), 1, true) then
            local ok, cls = pcall(function() return f:GetClass() end)
            if ok and cls then return cls, className(f) end
        end
    end
    return nil
end

local function fruitKinds()
    local seen = {}
    for _, f in ipairs(findAll("TIFruitBase")) do
        if valid(f) then seen[classFullName(f)] = (seen[classFullName(f)] or 0) + 1 end
    end
    local out = {}
    for k, n in pairs(seen) do out[#out + 1] = k .. " x" .. n end
    local msg = #out > 0 and table.concat(out, "; ") or "no fruit actors on the map"
    log("fruit kinds: " .. msg)
    return true, msg
end

-- ground height under (x, y) near the player, same trace BodyDrop uses
local function groundZ(worldContext, x, y, nearZ, ignore)
    local lib
    pcall(function() lib = StaticFindObject("/Script/Engine.Default__KismetSystemLibrary") end)
    if lib == nil then return nil end
    local hit, out = false, {}
    local ok = pcall(function()
        hit = lib:LineTraceSingle(worldContext, { X = x, Y = y, Z = nearZ + 300 }, { X = x, Y = y, Z = nearZ - 800 },
            0, false, ignore and { ignore } or {}, 0, out, true, { R = 0, G = 0, B = 0, A = 0 }, { R = 0, G = 0, B = 0, A = 0 }, 0.0)
    end)
    if not ok or not hit then return nil end
    local l = out.Location or out.ImpactPoint
    return l and tonumber(l.Z) or nil
end

local PLANT_KINDS = { melon = "HornedMelonStaticSpawner", pumpkin = "PumpkinStaticSpawner", cashew = "CashewStaticSpawner",
    orange = "VariegatedOrangeStaticSpawner", mango = "MangoTreeStaticSpawner", papaya = "PapayaTreeStaticSpawner",
    banana = "BananaTreeStaticSpawner", coconut = "CoconutTreeStaticSpawner", jackfruit = "JackfruitTreeStaticSpawner" }

local function plantClassFor(kind)
    if kind == nil or kind == "" or kind == "random" or PLANT_KINDS[kind:lower()] == nil then
        local list = {}
        for k in tostring(cfg.fruitdrop_plant_kinds or ""):gmatch("[%w]+") do
            if PLANT_KINDS[k:lower()] then list[#list + 1] = k:lower() end
        end
        kind = #list > 0 and list[math.random(#list)] or "melon"
    end
    local want = PLANT_KINDS[kind:lower()]:lower()
    for _, p in ipairs(findAll("TIEdiblePlant")) do
        if valid(p) and className(p):lower():find(want, 1, true) then
            local ok, cls = pcall(function() return p:GetClass() end)
            if ok and cls then return cls, className(p) end
        end
    end
    return nil
end

local function fruitDrop(steam, kind, scale, count)
    if not cfgBool("fruitdrop_enabled") then return false, "fruit drops are switched off" end
    if type(steam) ~= "string" or not steam:match("^%d+$") then return false, "need a Steam64 id" end
    local pawn, err = pawnForSteam(steam)
    if pawn == nil then return false, err end
    local plantMode = tostring(cfg.fruitdrop_mode):lower() == "plant"
    local cls, cname
    if plantMode then
        cls, cname = plantClassFor(kind)
        if cls == nil then cls, cname = plantClassFor("melon") end
    end
    if cls == nil then
        plantMode = false
        cls, cname = fruitClassFor(kind)
        if cls == nil then cls, cname = fruitClassFor("orange") end
    end
    if cls == nil then return false, "no " .. tostring(kind or "fruit") .. " on the map to copy" end
    scale = math.max(0.5, math.min(cfgNum("fruitdrop_max_scale"), tonumber(scale) or cfgNum("fruitdrop_default_scale")))
    count = math.max(1, math.min(cfgNum("fruitdrop_max_count"), math.floor(tonumber(count) or 1)))
    local gm = findGameMode()
    local world
    pcall(function() world = gm:GetWorld() end)
    if world == nil then return false, "no world" end
    local loc = location(pawn)
    local fwd = { X = 1, Y = 0 }
    pcall(function() local v = pawn:GetActorForwardVector(); fwd = { X = v.X, Y = v.Y } end)
    local fm = cfgNum("fruitdrop_food_multiplier")
    local made = 0
    local spawned = {}
    local zoneNote = ""
    for i = 1, count do
        local off = 250 + (i - 1) * 80
        local side = (i % 2 == 0) and 60 or -60
        local spot = { X = loc.X + fwd.X * off - fwd.Y * side, Y = loc.Y + fwd.Y * off + fwd.X * side, Z = loc.Z }
        local gz = groundZ(gm, spot.X, spot.Y, loc.Z, pawn)
        spot.Z = gz and (plantMode and gz or (gz + 20 * scale)) or (loc.Z + 50)
        local fruit
        local ok, e = pcall(function() fruit = world:SpawnActor(cls, spot, { Pitch = 0, Yaw = 0, Roll = 0 }) end)
        if ok and valid(fruit) then
            pcall(function() fruit:SetActorScale3D({ X = scale, Y = scale, Z = scale }) end)
            for _, p in ipairs({ "FoodValue", "MaxFoodValue", "FoodValueCarb", "FoodValueProtein", "FoodValueLipid" }) do
                local v = prop(fruit, p)
                if type(v) == "number" then setProp(fruit, p, v * fm) end
            end
            if plantMode then
                local function inZone()
                    local ok2, r = pcall(function() return pawn:IsPlantInMyActiveMigration(fruit) end)
                    return ok2 and tostring(r) or "err"
                end
                local before = inZone()
                local linked = "off"
                if cfgBool("fruitdrop_link_zone") then
                    local zone = prop(pawn, "PlayerMigrationZone")
                    if valid(zone) then
                        linked = setProp(fruit, "Spawner", zone) and "spawner" or "spawner-failed"
                    else
                        linked = "player has no zone"
                    end
                end
                zoneNote = string.format(" inZone %s->%s (%s)", before, inZone(), linked)
                log("fruitdrop zone check:" .. zoneNote)
            end
            local life = cfgNum("fruitdrop_lifetime_minutes") * 60
            if life > 0 then pcall(function() fruit:SetLifeSpan(life) end) end
            pcall(function() fruit:SetReplicates(true) end)
            pcall(function() fruit:ForceNetUpdate() end)
            made = made + 1
            spawned[#spawned + 1] = fruit
            log(string.format("fruitdrop %s for %s scale=%.2f", cname, steam, scale))
        else
            log("fruitdrop spawn failed: " .. tostring(e))
        end
    end
    if made == 0 then return false, "spawn failed" end
    return true, string.format("dropped %d %s (scale %.1f)%s", made, cname, scale, zoneNote), spawned
end


---------------------------------------------------------------------------
-- 4. Nutrients (alpha / beta / gamma) and the !fruitdrop chat command
---------------------------------------------------------------------------
local function objName(o)
    local v
    pcall(function() v = o:GetFName():ToString() end)
    return v
end

-- Finds a property on the object's class chain and lists the fields of its struct.
local structCache = {}
local function structFields(obj, propName)
    local cn = className(obj)
    local key = cn .. "." .. propName
    if structCache[key] ~= nil then return structCache[key] end
    local found
    local cls
    pcall(function() cls = obj:GetClass() end)
    local depth = 0
    while cls ~= nil and found == nil and depth < 20 do
        pcall(function()
            cls:ForEachProperty(function(pr)
                if objName(pr) == propName then found = pr; return true end
                return false
            end)
        end)
        local super
        pcall(function() super = cls:GetSuperStruct() end)
        local a
        pcall(function() a = super and super:GetAddress() end)
        if a == nil or a == 0 then break end
        cls = super
        depth = depth + 1
    end
    local fields = {}
    if found ~= nil then
        local st
        pcall(function() st = found:GetStruct() end)
        if st ~= nil then
            pcall(function()
                st:ForEachProperty(function(fp)
                    local kind
                    pcall(function() kind = fp:GetClass():GetFName():ToString() end)
                    fields[#fields + 1] = { name = objName(fp) or "?", kind = kind or "?" }
                    return false
                end)
            end)
        end
    end
    structCache[key] = fields
    return fields
end

-- alpha = carb, beta = protein, gamma = lipid (game's own admin command order)
local NUTRIENT_WORDS = {
    { label = "alpha", words = { "carb", "alpha" } },
    { label = "beta",  words = { "protein", "beta" } },
    { label = "gamma", words = { "lipid", "gamma", "fat" } },
}

-- FNutrientsValues field names, read from the server binary (7 Dec 2026)
local KNOWN_NUTRIENT_FIELDS = { alpha = "CarbValue", beta = "ProteinValue", gamma = "LipidValue" }

local function nutrientSlots(pawn)
    local st = prop(pawn, "NutrientsStruct")
    if st ~= nil then
        local slots, fields, okAll = {}, {}, true
        for label, field in pairs(KNOWN_NUTRIENT_FIELDS) do
            local v
            pcall(function() v = st[field] end)
            if type(v) == "number" then
                slots[label] = field
                fields[#fields + 1] = { name = field, kind = "FloatProperty" }
            else
                okAll = false
            end
        end
        if okAll then return slots, fields end
    end
    local fields = structFields(pawn, "NutrientsStruct")
    local slots = {}
    for _, nw in ipairs(NUTRIENT_WORDS) do
        for _, f in ipairs(fields) do
            local n = f.name:lower()
            local numeric = f.kind == "FloatProperty" or f.kind == "DoubleProperty" or f.kind == "IntProperty"
            if numeric and not n:find("max", 1, true) and not n:find("rate", 1, true) and not n:find("decay", 1, true) then
                for _, w in ipairs(nw.words) do
                    if n:find(w, 1, true) and slots[nw.label] == nil then slots[nw.label] = f.name end
                end
            end
        end
    end
    return slots, fields
end

local function describeNutrients(pawn)
    local slots, fields = nutrientSlots(pawn)
    local st = prop(pawn, "NutrientsStruct")
    local parts = {}
    for _, f in ipairs(fields) do
        local v
        if st ~= nil then pcall(function() v = st[f.name] end) end
        parts[#parts + 1] = string.format("%s:%s=%s", f.name, f.kind, fmt(v))
    end
    return string.format("slots alpha=%s beta=%s gamma=%s | %s", tostring(slots.alpha), tostring(slots.beta),
        tostring(slots.gamma), #parts > 0 and table.concat(parts, " ") or "no NutrientsStruct fields found")
end

local function num(v)
    if type(v) == "number" then return v end
    local n
    pcall(function() n = tonumber(v.CurrentValue) end)
    if n == nil then pcall(function() n = tonumber(v) end) end
    return n
end

local function callNum(pawn, fname)
    local v
    local ok = pcall(function() v = pawn[fname](pawn) end)
    if not ok then return nil end
    return num(v)
end

local function growthOf(pawn) return callNum(pawn, "GetGrowth") end
local function foodOf(pawn) return callNum(pawn, "GetFoodValue") end
local function maxFoodOf(pawn) return callNum(pawn, "GetMaxFoodValue") end

-- Raw value of this dino's full nutrient bar, or nil when unknown.
local function fullFor(pawn)
    local base = tonumber(cfg.nutrient_full_value)
    if base == nil or base <= 0 then return nil, "nutrient_full_value not set" end
    if tostring(cfg.nutrient_scale_by):lower() ~= "growth" then return base, "fixed" end
    local g = growthOf(pawn)
    if g == nil then return base, "growth unknown, fixed" end
    if g > 1.5 then g = g / 100 end
    g = math.max(0.05, math.min(1.0, g))
    local ref = math.max(0.05, cfgNum("nutrient_ref_growth"))
    local exp = cfgNum("nutrient_growth_exponent")
    return base * (g / ref) ^ exp, string.format("growth %.3f", g)
end

-- Adds `share` of this dino's full bar to each of the three nutrients.
local function giveNutrients(pawn, share)
    share = math.max(0, math.min(0.5, tonumber(share) or 0))
    if share <= 0 then return false, "nutrient bonus is 0" end
    local slots = nutrientSlots(pawn)
    local st = prop(pawn, "NutrientsStruct")
    if st == nil or (slots.alpha == nil and slots.beta == nil and slots.gamma == nil) then
        log("giveNutrients: no nutrient fields | " .. describeNutrients(pawn))
        return false, "nutrient fields not found"
    end
    local cur, top = {}, 0
    for label, field in pairs(slots) do
        local v
        pcall(function() v = tonumber(st[field]) end)
        cur[label] = v
        if v and v > top then top = v end
    end
    local full, how = fullFor(pawn)
    if full == nil then
        log("giveNutrients: " .. tostring(how))
        return false, "nutrient scale unknown"
    end
    local changed, newVals = {}, {}
    for label, field in pairs(slots) do
        -- never lower a value: the bar can hold more than our estimate of "full"
        if cur[label] ~= nil then newVals[field] = math.max(cur[label], math.min(full, cur[label] + full * share)) end
    end
    -- preferred: the game's own setter with the whole struct
    local all = { "CarbValue", "ProteinValue", "LipidValue", "LastNutrientEaten", "bMalnutrition", "BonesValue",
        "CannibalValue", "MagyValue", "RottenFleshValue", "MushroomsValue" }
    local whole = {}
    for _, f in ipairs(all) do
        local v
        pcall(function() v = st[f] end)
        if v ~= nil and (type(v) == "number" or type(v) == "boolean") then whole[f] = v end
    end
    for f, v in pairs(newVals) do whole[f] = v end
    local viaSetter = pcall(function() pawn:SetNutrientsStruct(whole) end)
    for label, field in pairs(slots) do
        if cur[label] ~= nil then
            local after
            pcall(function() after = tonumber(prop(pawn, "NutrientsStruct")[field]) end)
            if after == nil or math.abs(after - newVals[field]) > 1e-3 then
                pcall(function() st[field] = newVals[field] end)
                pcall(function() after = tonumber(prop(pawn, "NutrientsStruct")[field]) end)
            end
            changed[#changed + 1] = string.format("%s %s->%s", label, fmt(cur[label]), fmt(after))
        end
    end
    changed[#changed + 1] = "full=" .. fmt(full) .. " (" .. tostring(how) .. ")" .. (viaSetter and " setter" or " direct")
    pcall(function() pawn:ForceNetUpdate() end)
    log("giveNutrients: " .. table.concat(changed, ", "))
    return true, table.concat(changed, ", ")
end

-- Private chat line. The mod can't reach the chat box on this build, so the
-- management agent (v0.8.1+) picks these up and sends them over RCON (0x11).
local OUTBOX_PATH = SAVED_DIR .. "/outbox.ndjson"
local function tellPlayer(steam, text)
    appendLine(OUTBOX_PATH, string.format('{"steam":"%s","text":"%s","ts":%d}', jsonEscape(steam), jsonEscape(text), os.time()))
end

-- cooldowns survive restarts
local COOLDOWN_PATH = SAVED_DIR .. "/fruitdrop-cooldowns.txt"
local cooldowns
local function loadCooldowns()
    cooldowns = {}
    local body = readAll(COOLDOWN_PATH) or ""
    for steam, t in body:gmatch("(%d+)%s+(%d+)") do cooldowns[steam] = tonumber(t) end
end
local function saveCooldowns()
    local now, lines = os.time(), {}
    for steam, t in pairs(cooldowns) do
        if now - t < 24 * 3600 then lines[#lines + 1] = steam .. " " .. t end
    end
    local f = io.open(COOLDOWN_PATH, "wb")
    if f then f:write(table.concat(lines, "\n") .. "\n"); f:close() end
end

---------------------------------------------------------------------------
-- Bite mode: watch dropped plants; when a herbivore near one gains food, that
-- was a bite, so give a slice of the drop's nutrient pool to that dino.
---------------------------------------------------------------------------
local bonusTick = {} -- pawn address -> true when the fruit-drop bonus was paid this tick
local watches = {}   -- { plant, owner, pool, given, bites, expires, lastSum }
local lastFood = {}  -- pawn address -> food value at the previous tick

local function plantFoodSum(plant)
    local sum = 0
    for _, p in ipairs({ "FoodValueCarb", "FoodValueProtein", "FoodValueLipid" }) do
        local v = num(prop(plant, p))
        if v then sum = sum + v end
    end
    return sum
end

local function watchDrop(owner, plant)
    watches[#watches + 1] = {
        plant = plant, owner = owner, pool = cfgNum("fruitdrop_nutrient_bonus"), given = 0, bites = 0,
        expires = os.time() + math.max(60, cfgNum("fruitdrop_lifetime_minutes") * 60 + 30),
        lastSum = plantFoodSum(plant), consumed = tostring(prop(plant, "bWasConsumed")),
    }
end

local function steamOf(pawn)
    local s
    pcall(function()
        local ps = pawn.PlayerState
        s = ps.SteamId or ps.SteamID or ps.UniqueId
        if type(s) ~= "string" then s = s and s:ToString() end
    end)
    return (type(s) == "string" and s:match("^%d+$")) and s or nil
end

local function biteTick()
    if #watches == 0 then lastFood = {}; return end
    local now = os.time()
    local radius = cfgNum("fruitdrop_bite_radius_m") * 100
    local r2 = radius * radius
    local pawns = playerPawns()
    local foodNow = {}
    for _, d in ipairs(pawns) do
        local a = addrOf(d)
        if a then foodNow[a] = foodOf(d) end
    end
    local keep = {}
    for _, w in ipairs(watches) do
        local alive = valid(w.plant) and now < w.expires and w.given < w.pool - 1e-6
        if alive then
            local ploc = location(w.plant)
            local sum = plantFoodSum(w.plant)
            local consumed = tostring(prop(w.plant, "bWasConsumed"))
            if sum ~= w.lastSum or consumed ~= w.consumed then
                log(string.format("bite watch: plant food %s->%s consumed %s->%s", fmt(w.lastSum), fmt(sum), w.consumed, consumed))
                w.lastSum, w.consumed = sum, consumed
            end
            for _, d in ipairs(pawns) do
                local a = addrOf(d)
                local before, after = a and lastFood[a], a and foodNow[a]
                local dloc = location(d)
                if ploc and dloc and before and after and after > before + 0.01 and dist2(ploc, dloc) <= r2
                    and w.given < w.pool - 1e-6 then
                    local slice = math.min(cfgNum("fruitdrop_bite_bonus"), w.pool - w.given)
                    local ok, msg = giveNutrients(d, slice)
                    if ok then
                        w.given = w.given + slice
                        local pa = addrOf(d)
                        if pa then bonusTick[pa] = true end
                        w.bites = w.bites + 1
                        local who = steamOf(d)
                        if who then
                            tellPlayer(who, string.format("Fruit bite: +%d%% alpha, beta and gamma.", math.floor(slice * 100 + 0.5)))
                        end
                    end
                    log(string.format("bite: %s food %s->%s at %.1f m, slice %.2f (%.2f/%.2f) -> %s",
                        className(d), fmt(before), fmt(after), math.sqrt(dist2(ploc, dloc)) / 100, slice, w.given, w.pool, tostring(msg)))
                end
            end
            keep[#keep + 1] = w
        else
            log(string.format("bite watch ended for %s: bites=%d given=%.2f/%.2f", tostring(w.owner), w.bites, w.given, w.pool))
        end
    end
    watches = keep
    lastFood = foodNow
end

---------------------------------------------------------------------------
-- Out-of-zone eating. A bite = the player's food value goes up between two
-- 2-second ticks. The nearest edible plant within outzone_radius_m is taken
-- as the one eaten.
---------------------------------------------------------------------------
local plantCache = { list = {}, at = 0 }
local oz = { lastFood = {}, lastNut = {}, learnN = 0, learnSum = 0, given = 0, skipped = 0, inZoneBites = 0 }
local NUT_FIELDS = { carb = "CarbValue", prot = "ProteinValue", lip = "LipidValue" }
local PLANT_FOOD = { carb = "FoodValueCarb", prot = "FoodValueProtein", lip = "FoodValueLipid" }

local function refreshPlantCache()
    local now = os.time()
    if now - plantCache.at < 300 and #plantCache.list > 0 then return end
    local list = {}
    local kinds = { "TIEdiblePlant" }
    if cfgBool("outzone_include_fruit") then kinds[#kinds + 1] = "TIFruitBase" end
    for _, kind in ipairs(kinds) do
        for _, pl in ipairs(findAll(kind)) do
            if valid(pl) then
                local loc = location(pl)
                if loc then list[#list + 1] = { obj = pl, loc = loc, cls = className(pl), fruit = (kind == "TIFruitBase") } end
            end
        end
    end
    plantCache.list, plantCache.at = list, now
end

-- cached entries within radius, nearest first; an entry whose object now has
-- another class (freed and reused) is dropped
local function nearbyPlants(loc, radius)
    local r2, out = radius * radius, {}
    for _, e in ipairs(plantCache.list) do
        local d = dist2(loc, e.loc)
        if d <= r2 and valid(e.obj) and className(e.obj) == e.cls then
            out[#out + 1] = { e = e, d = math.sqrt(d) / 100 }
        end
    end
    table.sort(out, function(a, b) return a.d < b.d end)
    return out
end

local function readNut(pawn)
    local st = prop(pawn, "NutrientsStruct")
    local out = {}
    for k, f in pairs(NUT_FIELDS) do
        local v
        pcall(function() v = tonumber(st[f]) end)
        out[k] = v
    end
    return out
end

-- raw values the plant should give in zone (before outzone_k)
local function plantNutrients(plant)
    local nm = num(prop(plant, "NutrientMultiplier")) or 1
    local out, total = {}, 0
    for k, f in pairs(PLANT_FOOD) do
        local v = num(prop(plant, f)) or 0
        out[k] = v * nm
        total = total + out[k]
    end
    return out, total
end

local function addRaw(pawn, add)
    local st = prop(pawn, "NutrientsStruct")
    if st == nil then return false, "no NutrientsStruct" end
    local parts = {}
    for k, f in pairs(NUT_FIELDS) do
        local a = add[k] or 0
        if a > 0 then
            local cur
            pcall(function() cur = tonumber(st[f]) end)
            if cur then
                local nv = cur + a
                pcall(function() st[f] = nv end)
                parts[#parts + 1] = string.format("%s %s->%s", k, fmt(cur), fmt(nv))
            end
        end
    end
    pcall(function() pawn:ForceNetUpdate() end)
    return #parts > 0, table.concat(parts, ", ")
end

local function inZone(pawn, plant)
    local ok, r = pcall(function() return pawn:IsPlantInMyActiveMigration(plant) end)
    if not ok then return nil end
    return r == true
end

local OZ_K_PATH = SAVED_DIR .. "/outzone-k2.txt"
local function loadLearnedK()
    local body = readAll(OZ_K_PATH)
    if body then
        local n, sum = body:match("(%d+)%s+([%d%.eE%-]+)")
        if n and tonumber(sum) then oz.learnN, oz.learnSum = tonumber(n), tonumber(sum) end
    end
    oz.loadedK = true
end
local function saveLearnedK()
    local f = io.open(OZ_K_PATH, "wb")
    if f then f:write(string.format("%d %.6f\n", oz.learnN, oz.learnSum)); f:close() end
end
local function effectiveK()
    local fixed = tonumber(cfg.outzone_k)
    if fixed then return fixed, "fixed" end
    if oz.learnN >= cfgNum("outzone_min_samples") and oz.learnN > 0 then
        return oz.learnSum / oz.learnN, string.format("learned from %d bites", oz.learnN)
    end
    return cfgNum("outzone_k_fallback"), string.format("fallback (%d/%d bites learned)", oz.learnN, cfgNum("outzone_min_samples"))
end

-- plant address -> { v = values at the last settled point, seen = time }.
-- A drop accumulates until a food-rise bite is matched to it, so the bite and
-- the plant change may land in different ticks.
local plantBase = {}

local function excluded(pawn)
    local cn = className(pawn)
    for w in tostring(cfg.outzone_exclude or ""):gmatch("[^,%s]+") do
        if cn:find(w, 1, true) then return true end
    end
    return false
end

local function plantValues(plant)
    local out = {}
    for k, f in pairs(PLANT_FOOD) do out[k] = num(prop(plant, f)) or 0 end
    return out
end

local function outzoneTick()
    if not oz.loadedK then loadLearnedK() end
    local on, learn = cfgBool("outzone_enabled"), cfgBool("outzone_learn")
    if not on and not learn then oz.lastFood, oz.lastNut, plantBase = {}, {}, {}; bonusTick = {}; return end
    refreshPlantCache()
    local radius = cfgNum("outzone_radius_m") * 100
    local foodNow, nutNow = {}, {}
    local now = os.time()
    for _, d in ipairs(playerPawns()) do
        local a = addrOf(d)
        local loc = location(d)
        if a and loc and not excluded(d) then
            local food, nut = foodOf(d), readNut(d)
            foodNow[a], nutNow[a] = food, nut
            local near = nearbyPlants(loc, radius)
            -- the plant eaten = the nearby plant whose remaining food dropped
            local eaten, drop, dropVals, dist = nil, 0, nil, nil
            for _, n in ipairs(near) do
                local pa = addrOf(n.e.obj)
                if pa and not n.e.fruit then
                    local v = plantValues(n.e.obj)
                    local b = plantBase[pa]
                    if b == nil then
                        plantBase[pa] = { v = v, seen = now }
                    else
                        b.seen = now
                        local dv, sum, rose = {}, 0, false
                        for k in pairs(PLANT_FOOD) do
                            dv[k] = math.max(0, (b.v[k] or 0) - (v[k] or 0)); sum = sum + dv[k]
                            if (v[k] or 0) > (b.v[k] or 0) + 0.01 then rose = true end
                        end
                        if rose then b.v = v -- regrown: new baseline
                        elseif sum > drop then eaten, drop, dropVals, dist = n.e, sum, dv, n.d end
                    end
                end
            end
            local before, nb = oz.lastFood[a], oz.lastNut[a]
            if food and before and food > before + 0.01 and nb then
                if eaten == nil and #near > 0 and near[1].e.fruit then eaten, dist = near[1].e, near[1].d end
                if eaten then
                    local plant = eaten.obj
                    if not eaten.fruit then
                        local pa = addrOf(plant)
                        if pa and plantBase[pa] then plantBase[pa].v = plantValues(plant) end -- settled
                    end
                    local z = inZone(d, plant)
                    local nm = num(prop(plant, "NutrientMultiplier")) or 1
                    local gained = 0
                    for k in pairs(NUT_FIELDS) do
                        if nut[k] and nb[k] then gained = gained + math.max(0, nut[k] - nb[k]) end
                    end
                    if z == true then
                        oz.inZoneBites = oz.inZoneBites + 1
                        local basis = drop * nm
                        if learn and basis > 0 and gained > 0 and not bonusTick[a] and not eaten.fruit then
                            oz.learnN = oz.learnN + 1
                            oz.learnSum = oz.learnSum + gained / basis
                            saveLearnedK()
                        end
                        if learn then
                            log(string.format("outzone learn: in-zone bite %s food %s->%s plant %s at %.1f m, gained %.1f raw, plant drop %.1f x NM %.2f, ratio %s%s (avg %s over %d)",
                                className(d), fmt(before), fmt(food), eaten.cls, dist, gained, drop, nm,
                                basis > 0 and fmt(gained / basis) or "n/a", bonusTick[a] and " [skipped: fruit-drop bonus this tick]" or "",
                                oz.learnN > 0 and fmt(oz.learnSum / oz.learnN) or "n/a", oz.learnN))
                        end
                    elseif on and gained < 1 then
                        local k = effectiveK()
                        local share, cap = cfgNum("outzone_share"), cfgNum("outzone_max_raw_per_bite")
                        local add = {}
                        if eaten.fruit then
                            local full = fullFor(d) or cfgNum("nutrient_full_value")
                            local amt = math.min(cap, full * cfgNum("outzone_fruit_share") * share)
                            local cn = eaten.cls:lower()
                            local lipid = false
                            for _, w in ipairs({ "nut", "cashew", "coconut", "brazil", "seed" }) do
                                if cn:find(w, 1, true) then lipid = true end
                            end
                            if lipid then add.lip = amt else add.carb = amt end
                        else
                            for nk, v in pairs(dropVals) do add[nk] = math.min(cap, v * nm * k * share) end
                        end
                        local ok, msg = addRaw(d, add)
                        if ok then oz.given = oz.given + 1 end
                        log(string.format("outzone: %s ate %s outside zone at %.1f m (drop %.1f) -> %s", className(d), eaten.cls, dist, drop,
                            ok and tostring(msg) or "nothing to add"))
                    else
                        oz.skipped = oz.skipped + 1
                        log(string.format("outzone: %s ate %s outside zone at %.1f m, game gave %.1f raw (%s)", className(d), eaten.cls,
                            dist, gained, on and "game already paid" or "switched off"))
                    end
                end
            end
        end
    end
    oz.lastFood, oz.lastNut = foodNow, nutNow
    for pa, b in pairs(plantBase) do if now - b.seen > 60 then plantBase[pa] = nil end end
    bonusTick = {}
end

local function outzoneStatus()
    if not oz.loadedK then loadLearnedK() end
    local k, how = effectiveK()
    return string.format("outzone enabled=%s learn=%s k=%s (%s) share=%s | in-zone bites=%d learned=%d avg ratio=%s | given=%d skipped=%d | plants cached=%d",
        tostring(cfgBool("outzone_enabled")), tostring(cfgBool("outzone_learn")), fmt(k), how, tostring(cfg.outzone_share),
        oz.inZoneBites, oz.learnN, oz.learnN > 0 and fmt(oz.learnSum / oz.learnN) or "n/a", oz.given, oz.skipped, #plantCache.list)
end

local function chatFruitDrop(steam, kind)
    if cooldowns == nil then loadCooldowns() end
    local cd = cfgNum("fruitdrop_cooldown_minutes") * 60
    local last = cooldowns[steam]
    local now = os.time()
    if last and now - last < cd then
        local left = math.ceil((cd - (now - last)) / 60)
        tellPlayer(steam, string.format("Fruit drop is on cooldown: next one in %d min.", left))
        return false, "cooldown " .. left .. " min"
    end
    local pawn, err = pawnForSteam(steam)
    if pawn == nil then return false, err end
    local okF, msgF, spawned = fruitDrop(steam, kind, nil, 1)
    local biteMode = tostring(cfg.fruitdrop_bonus_mode):lower() == "bite" and okF and spawned and #spawned > 0
    local okN, msgN
    if biteMode then
        for _, plant in ipairs(spawned) do watchDrop(steam, plant) end
        okN, msgN = false, "bite mode: given as the drop is eaten"
    else
        okN, msgN = giveNutrients(pawn, cfgNum("fruitdrop_nutrient_bonus"))
    end
    if not okF and not okN then
        tellPlayer(steam, "Fruit drop failed, sorry. Staff have been notified in the log.")
        return false, "fruit: " .. tostring(msgF) .. " | nutrients: " .. tostring(msgN)
    end
    cooldowns[steam] = now
    saveCooldowns()
    local pct = math.floor(cfgNum("fruitdrop_nutrient_bonus") * 100 + 0.5)
    local text
    if biteMode then
        text = string.format("Fruit drop! Eat it for up to +%d%% alpha, beta and gamma. Next one in %d min.", pct, cd // 60)
    elseif okN then
        text = string.format("Fruit drop! +%d%% alpha, beta and gamma. Next one in %d min.", pct, cd // 60)
    else
        text = string.format("Fruit drop! Eat up. Next one in %d min.", cd // 60)
    end
    tellPlayer(steam, text)
    return true, "fruit: " .. tostring(msgF) .. " | nutrients: " .. tostring(msgN)
end

-- tails TheIsle.log for chat lines, same format the management agent reads:
-- ...LogTheIsleChatData: [time] [Global] Name [7656119...]: !fruitdrop
local chat = { pos = nil, partial = "" }
local function chatLogPath()
    if cfg.chat_log_path and cfg.chat_log_path ~= "" then return cfg.chat_log_path end
    local isle = MODS_ROOT and MODS_ROOT:match("^(.*)/Binaries/")
    return isle and (isle .. "/Saved/Logs/TheIsle.log") or nil
end

local CHAT_VERBS = { fruitdrop = true, fruit = true, fruitdrops = true }

local function isAdmin(steam)
    for id in tostring(cfg.fruitdrop_admins or ""):gmatch("%d+") do
        if id == steam then return true end
    end
    return false
end

local function chatFruitReset(steam, target)
    if not isAdmin(steam) then return false, "not an admin" end
    if cooldowns == nil then loadCooldowns() end
    target = (target and target:match("^%d+$")) and target or steam
    cooldowns[target] = nil
    saveCooldowns()
    tellPlayer(steam, "Fruit drop cooldown cleared.")
    return true, "cooldown cleared for " .. target
end

local function pollChat()
    if not cfgBool("chat_commands_enabled") then return end
    local path = chatLogPath()
    if path == nil then return end
    local f = io.open(path, "rb")
    if f == nil then return end
    local size = f:seek("end")
    if chat.pos == nil or size < chat.pos then
        -- first look (or the log was rotated by a restart): start at the end
        chat.pos = (chat.pos == nil) and size or 0
        chat.partial = ""
    end
    if size > chat.pos then
        f:seek("set", chat.pos)
        local data = f:read(math.min(size - chat.pos, 512 * 1024)) or ""
        chat.pos = chat.pos + #data
        data = chat.partial .. data
        local lastNl = data:match(".*()\n")
        if lastNl then
            chat.partial = data:sub(lastNl + 1)
            data = data:sub(1, lastNl)
        else
            chat.partial = data
            data = ""
        end
        for line in data:gmatch("[^\r\n]+") do
            if line:find("LogTheIsleChatData", 1, true) then
                local steam, msg = line:match("%[(%d%d%d%d%d%d%d%d%d%d%d%d%d%d%d%d%d)%]: (!.*)$")
                if steam and msg then
                    local verb, arg = msg:match("^!(%a+)%s*(%a*)")
                    if verb and verb:lower() == "fruitreset" then
                        local target = msg:match("^!%a+%s+(%d+)")
                        local ok, r1, r2 = pcall(chatFruitReset, steam, target)
                        log(string.format("chat !fruitreset from %s -> %s %s", steam, tostring(ok and r1), tostring(ok and r2 or r1)))
                    elseif verb and CHAT_VERBS[verb:lower()] then
                        local ok, r1, r2 = pcall(chatFruitDrop, steam, arg ~= "" and arg:lower() or nil)
                        log(string.format("chat !%s from %s -> %s %s", verb, steam, tostring(ok and r1), tostring(ok and r2 or r1)))
                    end
                end
            end
        end
    end
    f:close()
end

---------------------------------------------------------------------------
-- 5. The game's own nutrient setter (the admin panel's alpha/beta/gamma)
---------------------------------------------------------------------------
local function fnParams(fn)
    local out = {}
    pcall(function()
        fn:ForEachProperty(function(pr)
            local n = objName(pr) or "?"
            local k
            pcall(function() k = pr:GetClass():GetFName():ToString() end)
            out[#out + 1] = { name = n, kind = k or "?" }
            return false
        end)
    end)
    return out
end

local function findFunctions(obj, pattern)
    local found, cls, depth = {}, nil, 0
    pcall(function() cls = obj:GetClass() end)
    while cls ~= nil and depth < 20 do
        local cname = objName(cls) or "?"
        pcall(function()
            cls:ForEachFunction(function(fn)
                local n = objName(fn) or ""
                if n:lower():find(pattern, 1, true) then
                    found[#found + 1] = { owner = cname, name = n, fn = fn, params = fnParams(fn) }
                end
                return false
            end)
        end)
        local super
        pcall(function() super = cls:GetSuperStruct() end)
        local a
        pcall(function() a = super and super:GetAddress() end)
        if a == nil or a == 0 then break end
        cls = super
        depth = depth + 1
    end
    return found
end

local function describeFns(list)
    local parts = {}
    for _, f in ipairs(list) do
        local ps = {}
        for _, p in ipairs(f.params) do ps[#ps + 1] = p.name .. ":" .. p.kind end
        parts[#parts + 1] = string.format("%s.%s(%s)", f.owner, f.name, table.concat(ps, ","))
    end
    return table.concat(parts, " ; ")
end

local function nutrientTargets(steam)
    local gm = findGameMode()
    local ctrl, pawn
    pcall(function() ctrl = gm:GetControllerBySteamId(steam) end)
    pcall(function() pawn = ctrl:K2_GetPawn() end)
    local gs
    pcall(function() gs = FindFirstOf("TIGameStateBase") end)
    return { pawn = pawn, controller = ctrl, gamestate = gs, gamemode = gm }
end

local function nutrientProbe(steam)
    local t = nutrientTargets(steam)
    local lines = {}
    for _, key in ipairs({ "pawn", "controller", "gamestate", "gamemode" }) do
        local o = t[key]
        if valid(o) then
            lines[#lines + 1] = key .. "[" .. className(o) .. "]: " .. describeFns(findFunctions(o, "nutri"))
        end
    end
    local msg = table.concat(lines, " || ")
    log("nutrientprobe: " .. msg)
    return true, msg
end

-- Calls fnName on obj, filling parameters by name and type. which = carb|protein|lipid.
local function callNutrientFn(obj, entry, which, value, pawn, steam)
    local args = {}
    for i, p in ipairs(entry.params) do
        local n, k = p.name:lower(), p.kind
        if n == "returnvalue" then break end
        if k == "BoolProperty" then
            if n:find("carb") then args[i] = which == "carb"
            elseif n:find("protein") then args[i] = which == "protein"
            elseif n:find("lipid") then args[i] = which == "lipid"
            elseif n:find("rcon") then args[i] = true
            else args[i] = false end
        elseif k == "FloatProperty" or k == "DoubleProperty" or k == "IntProperty" then
            args[i] = value
        elseif k == "ObjectProperty" then
            args[i] = pawn
        elseif k == "StrProperty" then
            args[i] = steam
        elseif k == "ByteProperty" or k == "EnumProperty" then
            -- ETINutrientType::None, Protein, Lipid, Carb (declaration order in the binary)
            args[i] = ({ protein = 1, lipid = 2, carb = 3 })[which] or 0
        else
            return false, "unfamiliar param " .. p.name .. ":" .. k
        end
    end
    local unpackArgs = table.unpack or unpack
    local ok, err = pcall(function() obj[entry.name](obj, unpackArgs(args, 1, #args)) end)
    return ok, ok and "called" or tostring(err)
end

-- setnutrient <steam> <carb|protein|lipid|all> <value>
local function setNutrient(steam, which, value)
    value = tonumber(value)
    if value == nil then return false, "usage: setnutrient <steam> <carb|protein|lipid|all> <value>" end
    local t = nutrientTargets(steam)
    if not valid(t.pawn) then return false, "no pawn" end
    local list = (which == "all") and { "carb", "protein", "lipid" } or { which }
    local field = { carb = "CarbValue", protein = "ProteinValue", lipid = "LipidValue" }
    local report = {}
    for _, w in ipairs(list) do
        local before = tonumber((prop(t.pawn, "NutrientsStruct") or {})[field[w]] or -1)
        local done = false
        for _, key in ipairs({ "pawn", "controller", "gamestate", "gamemode" }) do
            local o = t[key]
            if not done and valid(o) then
                for _, entry in ipairs(findFunctions(o, "setnutrientslotvalue")) do
                    if not done and not entry.name:find("_Validate") then
                        local ok, why = callNutrientFn(o, entry, w, value, t.pawn, steam)
                        local after
                        pcall(function() after = tonumber(prop(t.pawn, "NutrientsStruct")[field[w]]) end)
                        report[#report + 1] = string.format("%s %s.%s %s before=%s after=%s", w, key, entry.name, why, fmt(before), fmt(after))
                        if ok then done = true end
                    end
                end
            end
        end
        if not done then report[#report + 1] = w .. ": no setter worked" end
    end
    local msg = table.concat(report, " | ")
    log("setnutrient: " .. msg)
    return true, msg
end

---------------------------------------------------------------------------
-- commands
---------------------------------------------------------------------------
local function statusText()
    return string.format("HerbiCare %s | boost=%s nm=x%s food=x%s zoneSpawn=x%s zoneRespawn=x%s | tracked=%d touched=%d passes=%d | hookLines=%d",
        MOD_VERSION, tostring(cfgBool("boost_enabled")), cfg.plant_nutrient_multiplier, cfg.plant_food_value_multiplier,
        cfg.zone_spawn_multiplier, cfg.zone_respawn_time_multiplier, (function() local n = 0 for _ in pairs(plantOrig) do n = n + 1 end return n end)(),
        boostStats.touched, boostStats.passes, hookLog.count)
end

local function handle(tokens)
    local verb = (tokens[1] or ""):lower()
    if verb == "probe" then return runProbe("command")
    elseif verb == "status" then local s = statusText(); log(s); return true, s
    elseif verb == "reload" then loadConfig(); boostList = nil; return true, "config reloaded"
    elseif verb == "boost" then
        local v = (tokens[2] or ""):lower()
        if v ~= "on" and v ~= "off" then return false, "usage: boost on|off" end
        cfg.boost_enabled = (v == "on") and "true" or "false"
        boostList = nil
        return true, "boost " .. v
    elseif verb == "fruitdrop" then return fruitDrop(tokens[2], tokens[3], tokens[4], tokens[5])
    elseif verb == "fruitkinds" then return fruitKinds()
    elseif verb == "nutrients" then
        local pawn, err = pawnForSteam(tokens[2] or "")
        if pawn == nil then return false, err end
        local d = describeNutrients(pawn)
        local full, how = fullFor(pawn)
        local st = prop(pawn, "NutrientsStruct")
        local pcts = {}
        for label, field in pairs(KNOWN_NUTRIENT_FIELDS) do
            local v
            pcall(function() v = tonumber(st[field]) end)
            if v and full then pcts[#pcts + 1] = string.format("%s~%.1f%%", label, v / full * 100) end
        end
        d = d .. string.format(" | growth=%s food=%s maxFood=%s full=%s (%s) %s", fmt(growthOf(pawn)), fmt(foodOf(pawn)),
            fmt(maxFoodOf(pawn)), fmt(full), tostring(how), table.concat(pcts, " "))
        log("nutrients " .. tostring(tokens[2]) .. ": " .. d); return true, d
    elseif verb == "chatdrop" then return chatFruitDrop(tokens[2] or "", tokens[3])
    elseif verb == "nutrientprobe" then return nutrientProbe(tokens[2] or "")
    elseif verb == "setnutrient" then return setNutrient(tokens[2] or "", (tokens[3] or "all"):lower(), tokens[4])
    elseif verb == "nutrientsall" then
        local out = {}
        for _, d in ipairs(playerPawns()) do
            local s2 = prop(d, "NutrientsStruct")
            local parts = {}
            for _, f in ipairs({ "CarbValue", "ProteinValue", "LipidValue", "BonesValue", "MushroomsValue", "bMalnutrition" }) do
                local v
                pcall(function() v = s2[f] end)
                parts[#parts + 1] = f .. "=" .. fmt(v)
            end
            parts[#parts + 1] = "growth=" .. fmt(growthOf(d))
            parts[#parts + 1] = "maxFood=" .. fmt(maxFoodOf(d))
            parts[#parts + 1] = "steam=" .. tostring(steamOf(d))
            out[#out + 1] = className(d) .. " " .. table.concat(parts, " ")
        end
        local msg = #out > 0 and table.concat(out, " || ") or "no players"
        log("nutrientsall: " .. msg)
        return true, msg
    elseif verb == "outzone" then
        local v = (tokens[2] or ""):lower()
        if v == "on" or v == "off" then cfg.outzone_enabled = (v == "on") and "true" or "false" end
        local s2 = outzoneStatus(); log(s2); return true, s2
    elseif verb == "bites" then
        local parts = {}
        for _, w in ipairs(watches) do
            parts[#parts + 1] = string.format("%s bites=%d given=%.2f/%.2f", tostring(w.owner), w.bites, w.given, w.pool)
        end
        local msg = #parts > 0 and table.concat(parts, " ; ") or "no drops being watched"
        log("bites: " .. msg); return true, msg
    elseif verb == "cooldownreset" then
        if cooldowns == nil then loadCooldowns() end
        if tokens[2] then cooldowns[tokens[2]] = nil else cooldowns = {} end
        saveCooldowns(); return true, "cooldown cleared"
    end
    return false, "unknown command: " .. tostring(verb)
end

local seenIds = {}
local function pollCommands()
    local body = takeFile(COMMANDS)
    if body then
        for line in body:gmatch("[^\r\n]+") do
            local tokens = {}
            for t in line:gmatch("%S+") do tokens[#tokens + 1] = t end
            if #tokens > 0 then
                local ok, r1, r2 = pcall(handle, tokens)
                log(string.format("cmd '%s' -> %s %s", line, tostring(ok and r1), tostring(ok and r2 or r1)))
            end
        end
    end
    local inbox = takeFile(INBOX_PATH)
    if inbox then
        for line in inbox:gmatch("[^\r\n]+") do
            local id = jsonReadString(line, "id") or ""
            if id ~= "" and not seenIds[id] then
                seenIds[id] = true
                local tokens = {}
                local argsBlock = line:match('"args"%s*:%s*%[([^%]]*)%]')
                if argsBlock then for v in argsBlock:gmatch('"([^"]*)"') do tokens[#tokens + 1] = v end end
                local steam = jsonReadString(line, "steam") or ""
                -- fruitdrop from the website targets the requesting player
                if (tokens[1] or "") == "fruitdrop" and (tokens[2] == nil or tokens[2] == "") then tokens[2] = steam end
                local ok, r1, r2 = pcall(handle, tokens)
                if not ok then r1, r2 = false, "handler error: " .. tostring(r1) end
                if RESULTS_FILE then
                    appendLine(RESULTS_FILE, string.format(
                        '{"id":"%s","ts":%d,"source":"HerbiCare","steam":"%s","ok":%s,"msg":"%s"}',
                        jsonEscape(id), os.time(), jsonEscape(steam), tostring(r1 == true), jsonEscape(r2)))
                end
            end
        end
    end
end

---------------------------------------------------------------------------
-- boot
---------------------------------------------------------------------------
local function safe(label, fn, ...)
    local ok, err = pcall(fn, ...)
    if not ok then log(label .. " failed: " .. tostring(err)) end
end

math.randomseed(os.time())
log("Loading " .. MOD_VERSION)
ensureDir(SAVED_DIR)
loadConfig()

if LoopInGameThreadWithDelay ~= nil then
    local bootTicks = 0
    local probed = false
    local hooked = false
    LoopInGameThreadWithDelay(2000, function()
        bootTicks = bootTicks + 1
        if not hooked and bootTicks >= 15 then
            hooked = true
            if cfgBool("probe_hooks") then safe("installHooks", installHooks) end
        end
        if not probed and bootTicks >= 60 then -- ~2 min after load, once plants exist
            probed = true
            if cfgBool("probe_on_boot") then safe("probe", runProbe, "boot") end
        end
        safe("pollCommands", pollCommands)
        safe("pollChat", pollChat)
        safe("biteTick", biteTick)
        if bootTicks >= 60 then safe("outzoneTick", outzoneTick) end
        if bootTicks >= 60 then safe("boostTick", boostTick) end
        safe("hooks", removeHooksIfExpired)
        if fileExists(RELOAD_FLAG) then
            -- RestartCurrentMod hung the whole server on 7 Dec 2026: updates load at restart only.
            os.remove(RELOAD_FLAG)
            log("reload.flag ignored: HerbiCare updates load at the next server restart")
        end
    end)
end

log("Loaded " .. MOD_VERSION .. " | " .. statusText())
