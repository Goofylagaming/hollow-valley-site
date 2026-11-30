# Hollow Valley kill feed

Public Discord cards and the website activity list are built from combat log lines Hollow Valley already stores. The feed is off until Josh turns it on. Nothing in this change restarts the game server, sends RCON, or posts to Discord by itself.

## What a card shows

A card is posted only when one player kills a different player.

When the combat line contains the detail, the card shows:

- killer and victim game names
- each dinosaur's species
- each dinosaur's growth, as a whole percent
- the linked Discord username, when that player has linked Discord on the website and the username was saved from Discord
- the time of the kill

If a name, species, growth or Discord name is missing, that part is left blank. The feed does not copy growth from a later presence sample, and it does not guess a species.

Natural deaths, environmental deaths and a player killing their own dinosaur are stored as combat events and are not posted.

The public Discord message and the public activity page do not include Steam IDs, Discord user IDs or map coordinates.

Staff who are signed in as website admins can open the player records section on `/admin`. That page shows the same kill plus Steam IDs, gender when the log recorded it, and the logged position. Nearby players and last-hit breakdowns are not shown, because the combat line does not include them.

## Config Josh sets

Set these on the **automation** service. Leave them unset, or set them to anything other than `true`, and the feed stays off.

```text
KILL_FEED_ENABLED=true
KILL_FEED_DISCORD_ENABLED=true
```

`KILL_FEED_ENABLED` stores the card and shows it on the website activity page. `KILL_FEED_DISCORD_ENABLED` also queues a Discord post. Turn the website on first if you want to check a card before anything reaches Discord.

Optional limits, with these defaults:

```text
KILL_FEED_MIN_INTERVAL_MS=8000
KILL_FEED_MAX_PER_MINUTE=6
KILL_FEED_MAX_AGE_MS=600000
```

A repeated combat event is queued once. Extra kills wait, then post only while they are still inside the ten-minute age limit. Older deferred kills are dropped instead of flooding the channel.

Discord delivery still uses the existing HerbyBot outbox. The automation service does not get a bot token and does not open a second Discord connection.

On the **HerbyBot** service (`Goofylagaming/hds-dashboard`), after the companion change below is deployed:

```text
DISCORD_KILL_FEED_CHANNEL_ID=<the kill-feed channel id>
```

There is no default channel. HerbyBot needs View Channel, Send Messages and Embed Links in that channel. Do not set this to the announcement, alert or game-chat channel.

No new paid service is required. The existing automation scheduler flushes deferred cards.

## Companion change in hds-dashboard

The live bot is `automation_bridge.py`. It currently rejects an unknown outbox destination, so it will not post these cards until this change is deployed. The website repository already builds the public JSON and, in its own HerbyBot bridge, turns that JSON into an embed. The Python bot needs the same behaviour.

1. In `AutomationBridge.__init__`, read the channel with no default:

```python
self.kill_feed_channel_id = self._int_env("DISCORD_KILL_FEED_CHANNEL_ID")
```

2. Add `"kill-feed": self.kill_feed_channel_id` to the channel map in `_resolve_channel`.

3. Add `"kill-feed"` to the allowed destination set in `deliver_event`.

4. Before the normal `channel.send(message)`, if `destination == "kill-feed"`:

- Refuse the event when the raw message contains a 15-digit-or-longer number, `steamId` or `loggedPosition`. Do not send the raw JSON as the message content.
- `json.loads` the message. Require `type == "hollow-valley-kill-feed"` and `version == 1`.
- Build a `discord.Embed` yourself from only `summary`, `occurredAt`, and each fighter's `name`, `species`, `growthPercent` and `discordName`.
- Title: `Hollow Valley kill`. Colour: `0x1B4D3E`. Footer: `Hollow Valley Isle`.
- Two inline fields, Killer and Victim. Add a Time field of `<t:unix:F>` from `occurredAt`.
- Skip a species, growth or Discord line when that key is absent.
- `allowed_mentions=discord.AllowedMentions.none()`.
- Send `embed=embed` with no content, then ack as usual.
- Do not add an image, thumbnail or file. Do not copy artwork from The Isle or Synstack.

Deploy this HerbyBot change before setting `KILL_FEED_DISCORD_ENABLED=true`. If Discord is enabled first, the outbox will retry and then mark the card failed because the current bot does not know the destination.

## How to test safely

1. Deploy the website and automation code. Leave both kill-feed flags unset. Confirm no kill-feed messages appear.
2. Deploy the HerbyBot companion, with `DISCORD_KILL_FEED_CHANNEL_ID` pointed at a private staff channel first.
3. On automation, set only `KILL_FEED_ENABLED=true` and restart that service when you would normally pick up env changes. Kill something on a test server, or wait for a real player kill.
4. Open `/activity`. The row should show names, species, growth and time, and must not show a Steam ID or a map position. `/admin` (admin sign-in) should show the Steam IDs and logged position for the same kill.
5. Set `KILL_FEED_DISCORD_ENABLED=true`. The next player kill should produce one embed in the chosen channel. A second delivery of the same combat line must not produce a second message.
6. Move `DISCORD_KILL_FEED_CHANNEL_ID` to the public channel only after that private check looks right.

Automated checks in this repo:

```text
node --test test/gameCombatLine.test.js test/killFeedAdmin.test.js test/communityActivity.test.js automation-platform/test/killFeed.test.js automation-platform/test/herbyBotBridge.test.js automation-platform/test/combatEventService.test.js automation-platform/test/combatSpeciesAchievements.test.js
```

## How to roll back

1. On automation, unset `KILL_FEED_DISCORD_ENABLED` and `KILL_FEED_ENABLED`, or set them to `false`.
2. On HerbyBot, unset `DISCORD_KILL_FEED_CHANNEL_ID`. Queued cards then fail closed instead of posting.
3. Restart those two services the usual way so they reload the environment. Do not restart the game server for this rollback.
4. The website activity list hides again while the feed is off. Combat events, leaderboards and quests keep the kills they already stored.
5. To remove the code, revert this pull request. No database table has to be deleted for the feed to stay dark.
