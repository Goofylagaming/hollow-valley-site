# AdminActions

Hollow Valley administrator-only live player actions for The Isle: Evrima.

## v006 (installed on the VPS 6 December 2026, loads at the next restart)

Installed with `scripts/windows/Install-HollowValley-SelfSlay.ps1` at 14:28 on 6 December 2026, together with CommandBridge v006.7. The v005 and v006.6 files were backed up beside them as `main.lua.backup-before-selfslay-20261206-142854`.

- SHA-256 v006: `1ED7244B93AA8B8626C2930CE4A2F3D16B78825C7B5EC2165BBA485EB92674AC`
- SHA-256 CommandBridge v006.7: `DE8D16A4CFC613F4B39628922609F455D4241FF6E9C274EEA4048BF6835DA5D0`

- adds the `self_slay` verb: a player asks the website to slay their own live dinosaur
- reuses the v005 zero-health path, skips the `SetSmited()` effect, and labels the result `Self-slay`
- cooldown and the recent-combat lockout are decided by the automation service before the command is queued
- needs CommandBridge v006.7, which routes `self_slay` to this mod's inbox

Install both files on the VPS, restart the game server in the normal restart window, then set `SELF_SLAY_ENABLED=true` on the automation service. Until both mods are updated, a self-slay request fails with "unknown verb" and does not start a cooldown.

## v005 (live on the game server)

This folder matches the AdminActions script that was running on the BinaryLane VPS on 3 December 2026. It is a record of production, not a behaviour change.

- accepts audited `admin_slay` commands from CommandBridge
- resolves the target by 17-digit Steam ID
- requires the player to be connected with a live dinosaur
- tries `SetSmited()` first (a lightning / smite effect; a failure is ignored), then sets the current dinosaur's health to zero and forces a network update
- writes a confirmed `AdminActions` result back to CommandBridge

Live file recorded from the VPS (read-only copy):

- path: `ue4ss/Mods/AdminActions/Scripts/main.lua`
- size: 17,450 bytes
- SHA-256: `4AB1099E6967B5B3D9BA5B1758FFF0C21F58D66C7A765D57E6C72BEFD89B34D9`

The previous copy in this repository was v001 (9,575 bytes, SHA-256 `369E2849A6906385CF3EC1E521F6AB3943A07CBE082276BB3F22E908A82DC360`), which still exists on the VPS as `main.lua.backup-v001-20260926-075016`.

Install at:

`ue4ss/Mods/AdminActions/Scripts/main.lua`

Because this is an existing UE4SS mod, later updates can use `Saved/reload.flag`. A first installation of a brand-new mod still requires enabling the mod and restarting the game server.
