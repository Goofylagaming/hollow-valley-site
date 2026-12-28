# Primalbound World playtest accounts

Email sign-up, email-code login, a signed game pass and play stats for the
Primalbound World playtest, plus the studio's private accounts page.

- `core.mjs` validation, codes, tokens, the Ed25519 game pass
- `service.mjs` the rules, on Postgres (`schema.sql`, tables prefixed `pt_`)
- `http.mjs` `/playtest` pages and `/api/playtest/*`; can be mounted in another Node server
- `mailer.mjs` login emails through Resend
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
| `GET admin/overview`, `POST admin/status {id,status}`, `POST admin/open-entry {open}` | studio | |

A pass is `base64url(JSON).base64url(signature)`. The JSON is
`{v:1, sub:<account id>, name:<hunter name>, iat, exp}` and the signature is
Ed25519 over the first part's ASCII bytes.

## Tests

```bash
PLAYTEST_TEST_DATABASE_URL=postgres://user@host:port/db npm test
```

The database tests need a throwaway Postgres: they drop and recreate the `pt_` tables.
