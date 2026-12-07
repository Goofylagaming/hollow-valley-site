# HerbiCare

Herbivore quality-of-life mod for Hollow Valley (UE4SS Lua, same style as BodyDrop).

Since patch 0.22.159 (26 Nov 2026) plants only give full nutrition inside your
assigned migration zone. There is no Game.ini key for plant nutrient values, so
this mod changes them on the plant actors themselves.

## Parts

1. **Probe (read-only, on by default).** About 2 minutes after boot it writes
   `Saved/probes/probe-*.txt`: plant classes, `NutrientMultiplier` values,
   fruit classes, migration zones (`TIEdibleSpawner`), the migration manager,
   and for each online player their zone and whether the nearest plant counts
   as "in my migration". For 30 minutes it also logs (max 400 lines) which
   nutrient functions fire, to `UE4SS.log` lines starting `[HerbiCare] HOOK`.
2. **Plant boost (off by default).** `boost_enabled=true` multiplies
   `NutrientMultiplier` on every `TIEdiblePlant` (default x1.5), optionally the
   plant carb/protein/lipid food values, and the migration zones' spawn and
   respawn multipliers. Originals are remembered, values never stack, and
   `boost off` restores them.
3. **Fruit drops (experimental).** `fruitdrop <steam64> [orange|melon|coconut|jackfruit] [scale] [count]`
   copies the class of a fruit already on the map, spawns it in front of the
   player, scales it up (default 2.5x, max 4x) and multiplies its food values.

## Commands

Write one command per line into `Mods/HerbiCare/Saved/commands.txt`
(picked up within 2 s; results go to `UE4SS.log`):

    probe
    status
    reload            # re-read Saved/config.txt
    boost on|off      # until next reload/restart
    fruitkinds
    fruitdrop 7656119xxxxxxxxxx orange 3 1

The mod also reads `Saved/inbox.ndjson` records in the CommandBridge format, so
a website route can be added later; results go to CommandBridge `results.ndjson`
with `"source":"HerbiCare"`.

## Settings

`Saved/config.txt` is created with defaults on first boot. Multipliers are
clamped to 0.1-5.

## Install

Run `install-HerbiCare.ps1` from the staging folder, then restart the server
(new UE4SS mods load only at boot). After that, `Saved/reload.flag` hot-reloads
the mod.

## Unverified until the first probe

- Whether `NutrientMultiplier` is what the out-of-zone cut scales.
- Whether spawning a fruit class on its own gives a visible, edible fruit.
