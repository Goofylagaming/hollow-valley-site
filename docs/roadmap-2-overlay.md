# In-game overlay (Roadmap 2, #34)

The overlay is built in two halves so the Windows companion (#30, on branch
`claude/roadmap-integration`) can pick it up without changes on this side.

## Done on master (off until `OVERLAY_ENABLED=1`)

- `GET /api/overlay/state`: the signed-in player's own dinosaur, map position,
  grid and region, server status, quick actions, and group members' positions.
- `POST /api/overlay/share {share: true|false}`: "share my position with my group".
  A member appears only when both players are in the same website group and both
  have sharing on. Nobody else's position is ever returned.
- `/overlay`: a 360 px minimap page that polls every 5 s, with quick actions on
  keys 1 to 4. `/overlay?clear=1` gives a see-through background.

## Still to do in the companion

1. Open `/overlay?clear=1` in a frameless, transparent, always-on-top window over
   the game (Electron `transparent: true`, `alwaysOnTop: 'screen-saver'`,
   `setIgnoreMouseEvents(true, {forward: true})` while not focused).
2. Global hotkeys (Electron `globalShortcut`) for show/hide and the quick actions,
   because the game has focus, not the overlay.
3. Push-to-talk proximity voice: host the existing `/voice` LiveKit client in a
   hidden companion window and map a global push-to-talk key to mute/unmute.
4. Quest tracker: add the player's active quests to `/api/overlay/state` once the
   quest set (#3) is switched on.

Borderless-windowed mode is needed in game; true fullscreen hides any overlay.
