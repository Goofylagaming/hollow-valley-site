# Primalbound World playtest accounts

Email sign-up, email-code login, a signed game pass and play stats for the
Primalbound World playtest, plus the studio's private accounts page.

- `core.mjs` validation, codes, tokens, the Ed25519 game pass
- `service.mjs` the rules, on Postgres (`schema.sql`, tables prefixed `pt_`)
- `http.mjs` `/playtest` pages and `/api/playtest/*`; can be mounted in another Node server
- `mailer.mjs` login emails through Resend
- `discord.mjs` "Link Discord" and the stage roles in the Discord server
- `server.mjs` stand-alone server

## Settings

| Variable | Meaning |
| --- | --- |
| `DATABASE_URL` | Postgres connection string |
| `PLAYTEST_DATABASE_URL` | Optional. Used instead of `DATABASE_URL` when set (the lasting database). |
| `PLAYTEST_SECRET` | 32+ random characters; keys the login-code hashes |
| `PLAYTEST_PASS_SEED` | 32+ random characters; the game pass key is made from it. Changing it makes every pass invalid and needs a new game build. (`PLAYTEST_PASS_PRIVATE_KEY`, a base64 PKCS8 Ed25519 key, can be used instead.) |
| `PLAYTEST_ADMIN_EMAILS` | Comma-separated emails that may open `/playtest/admin` |
| `RESEND_API_KEY` | Resend key with sending access. Without it nobody can log in. |
| `PLAYTEST_MAIL_FROM` | For example `Primalbound <support@primalboundgame.com>` |
| `PLAYTEST_GITHUB_TOKEN` | Read-only key for the private build repository (fine-grained, Contents: read, that repository only). Without it the tester app cannot download. |
| `PLAYTEST_GITHUB_REPO`, `PLAYTEST_GITHUB_TAG` | Default `Goofylagaming/primalbound-playtest` and `unreal-playtest` |
| `PLAYTEST_DAILY_MAIL_CAP` | Login emails per UTC day, default 90 (Resend's free plan allows 100) |
| `DISCORD_CLIENT_ID`, `DISCORD_CLIENT_SECRET`, `DISCORD_BOT_TOKEN` | The Discord application for stage roles (see below). The roles stay off until all five Discord settings are set. |
| `DISCORD_GUILD_ID` | The Discord server's id |
| `PLAYTEST_PUBLIC_URL` | This site's address, for example `https://playtest.primalboundgame.com`. Discord sends people back to it. |
| `PLAYTEST_DISCORD_MILESTONES` | Optional. `50:Completed Stage 50,1000:Completed Stage 1000` (stages cleared : role name). Defaults are in `discord.mjs`. |
| `PLAYTEST_PREVIEW` | `true` on a local machine only: no email, codes shown on the page |

Secrets go in the host's environment settings, never in this repository.

## API

Browsers use a `HttpOnly` session cookie. The tester app and the game send `Authorization: Bearer <token>`.

| Call | Who | Does |
| --- | --- | --- |
| `POST signup {email,hunterName,ageOk,newsOptIn}` | anyone | sends a code |
| `POST login {email}` | anyone | sends a code if the email has an account; same answer either way |
| `POST verify {email,code,kind}` | anyone | `kind:"web"` sets the cookie, `kind:"app"` returns `token` |
| `GET me` | signed in | account and play stats |
| `POST logout`, `POST news {newsOptIn}`, `DELETE account` | signed in | |
| `POST pass` | approved | `{pass,expiresAt}`, valid 14 days |
| `GET pass-key` | anyone | the raw Ed25519 public key (base64) the game embeds |
| `POST progress {event,build,version,playSeconds,summary}` | approved | `event` is `start`, `tick`, `exit` or `crash`; `playSeconds` is the time since the last report (15 minutes at most). The game sends its signed pass in an `X-Playtest-Pass` header instead of a login |
| `GET build/files` | approved | `{files:[{name,size}]}` of the playtest release |
| `GET build/file?name=` | approved | `302` to GitHub's signed link for that file, valid a few minutes |
| `GET discord/start`, `GET discord/callback` | approved, browser | the trip to Discord's consent page and back; both answer with a redirect to `/playtest?discord=<result>` |
| `POST discord/unlink` | signed in | removes the stage role and the link |
| `POST admin/discord-setup`, `POST admin/discord-block {id,blocked}` | studio | makes the missing roles in Discord; stops or allows stage roles for one account |
| `GET admin/overview`, `POST admin/status {id,status}`, `POST admin/open-entry {open}` | studio | |

A pass is `base64url(JSON).base64url(signature)`. The JSON is
`{v:1, sub:<account id>, name:<hunter name>, iat, exp}` and the signature is
Ed25519 over the first part's ASCII bytes.

## Discord stage roles

A tester presses "Link Discord" on the account page, agrees on Discord's own page (scope `identify`: id and name only),
and from then on holds one role for the highest milestone of stages cleared. The game reports the stage a hunter stands
before, so stages cleared = reported stage - 1 (a report of 1001 means stage 1000 is cleared). The furthest stage ever
reported counts (`pt_progress.best_stage`), so a new save never takes a role away. Roles change when a report crosses a
milestone, on linking, and when the studio presses the set-up button. Unlinking, deleting the account, losing the place
or the studio's "Stop stage roles" button takes the role away.

The numbers come from the player's own PC and can be faked by someone who edits their save or sends made-up reports.
The roles carry no permissions, and "Stop stage roles" on the studio page is the remedy.

Setting up, once:

1. https://discord.com/developers/applications, New Application. On OAuth2 copy the Client ID, reset and copy the
   Client Secret, and add the redirect `<PLAYTEST_PUBLIC_URL>/api/playtest/discord/callback`. On Bot, reset and copy the token.
2. Invite the bot with Manage Roles only: `https://discord.com/oauth2/authorize?client_id=<Client ID>&scope=bot&permissions=268435456`.
3. Type the five settings into the host. Secrets never go in chat or in this repository.
4. On `/playtest/admin` press "Set up the roles in Discord". It finds each role by name, makes the missing ones (no
   permissions) below the bot's own role, and brings linked testers up to date. The bot can only manage roles below its own.

## Tests

```bash
PLAYTEST_TEST_DATABASE_URL=postgres://user@host:port/db npm test
```

The database tests need a throwaway Postgres: they drop and recreate the `pt_` tables.
