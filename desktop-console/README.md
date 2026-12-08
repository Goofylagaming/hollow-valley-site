# Hollow Valley Console (desktop app)

A private Windows app for the owner console at `https://hollowvalleyisle.com/console`.
It opens the console in its own window, keeps you signed in, and sits in the tray
with desktop alerts when the server goes down or comes back, the VPS agent drops,
or a console action (restart, save, growth, AI event...) finishes.

It holds no passwords, tokens or server credentials. It signs in with your normal
owner login (email and password, or Steam) and uses the same owner-only website
APIs and VPS agent as the web console, so nobody else can use it.

## Install
1. Open the latest **Desktop console app** run under the repository's Actions tab.
2. Download the `Hollow-Valley-Console-Windows` artifact and unzip it.
3. Run `Hollow Valley Console Setup x.y.z.exe`. The installer is not code-signed yet,
   so Windows SmartScreen may warn: choose **More info → Run anyway**.
4. Sign in with your owner email and password (or Steam).

Closing the window keeps the app in the tray; use **Quit** from the tray menu to exit.
**Sign out** in the tray menu clears the saved login.

## Develop
```
cd desktop-console
npm ci
npm test
npm start            # HV_CONSOLE_SITE=http://127.0.0.1:3000 npm start for a local site
npm run dist         # Windows installer in dist/
```
