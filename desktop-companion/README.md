# Hollow Valley Companion (Windows)

Player app for roadmap items #30 and #34. A frameless window with a sidebar
(Dashboard, News, Quests, Friends & Messages, Voice, Overlay, Hotkeys,
Supporter, Settings). The page itself is https://hollowvalleyisle.com/companion,
so sign-in is the normal site cookie in the app's own profile and no secrets are
stored. The app adds what a browser tab can't:

- **Voice**: Connect on the dashboard opens /voice in a hidden window (only
  /voice may use the microphone). voice.js reports its state, nearby count and
  mic/incoming levels back to the dashboard and takes mute commands.
  The talk key (default F8) mutes/unmutes from inside the game. "Press to talk"
  mode starts muted each time voice connects. "Hold to talk" mode uses
  uiohook-napi (a system-wide keyboard and mouse hook, prebuilt for Windows) to
  unmute only while the chosen key or mouse side button is held (default Mouse 4).
  The hook runs only in that mode and reacts to that one key.
- **Overlay**: /overlay as a see-through, click-through, always-on-top window in
  a chosen corner, with size and opacity. Works with the game in windowed or
  borderless mode, not exclusive fullscreen. Default hotkey Ctrl+Shift+O.
- **Hotkeys**: talk, overlay and voice window, rebindable. Bare letters and
  digits need a modifier so they don't steal game input.
- Tray icon, desktop alerts (server down/back, events, friends, friend
  requests), start with Windows, close to tray.
- Only the Hollow Valley site and Steam sign-in open inside the app.
  `window.hvCompanion` (preload.js) exists only on the site origin, and the main
  process checks the sender of every bridge call.

Settings live in `%APPDATA%/Hollow Valley Companion/settings.json`.

The site side is off until `COMPANION_ENABLED=1` (serves /companion and
`GET /api/companion/summary`). The minimap and in-game card need
`OVERLAY_ENABLED=1`; without it they show "Not in game".

Build: the "Desktop companion app" workflow builds an unsigned NSIS installer as
the artifact Hollow-Valley-Companion-Windows. Locally: `npm ci && npm test &&
npm run dist` on Windows.
