# Hollow Valley Console (desktop app)

A private Windows app for the console at `https://hollowvalleyisle.com/console`, for the
owner and for staff the owner has added under **Staff team**. It opens the console in its
own window, keeps you signed in, and sits in the tray with desktop alerts when the server
goes down or comes back, the VPS agent drops, or a console action finishes.

It holds no passwords, tokens or server credentials, so the installer is safe to download
publicly. The website decides who gets in and what each person can do; anyone else only
sees a "no console access" screen.

## Install
1. Download [Hollow-Valley-Console-Setup.exe](https://github.com/Goofylagaming/hollow-valley-site/releases/download/console-latest/Hollow-Valley-Console-Setup.exe).
2. Run it. The installer is not code-signed, so Windows SmartScreen may warn:
   choose **More info → Run anyway**.
3. Choose **Sign in with Steam**. The owner can also use their owner email and password.

The app updates itself from the `console-latest` release. Version 1.0.0 had no updater, so
replace it by hand once. To ship an update, bump `version` in `package.json` and merge to master.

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
