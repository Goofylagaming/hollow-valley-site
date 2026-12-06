# Hollow Valley Companion (Windows)

Player app for roadmap item #30. It wraps https://hollowvalleyisle.com/companion
and adds what a browser tab can't:

- Tray icon with server status and friends online.
- Desktop alerts: server down/back, an event starting within 15 minutes,
  a friend coming online, a new friend request.
- A small always-on-top voice window (tray menu or Ctrl+Shift+V) so proximity
  voice keeps running over the game.
- Only the Hollow Valley site and Steam sign-in open inside the app. Only the
  /voice page may use the microphone. No secrets are stored; sign-in is the
  normal site cookie in the app's own profile.

The site side is off until `COMPANION_ENABLED=1` is set on the website service
(it serves `/companion` and `GET /api/companion/summary`).

Build: run the "Desktop companion app" workflow by hand (workflow_dispatch). It
builds an unsigned NSIS installer as the artifact Hollow-Valley-Companion-Windows.
Locally: `npm ci && npm test && npm run dist` on Windows.
