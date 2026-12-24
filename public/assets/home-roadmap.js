/* Public planning content only. This does not enable or modify game features. */
(function () {
  // Update this release register whenever a roadmap item ships. Dates are the
  // verified production release date in Brisbane, never the date of a draft.
  const releases = {
    1: { status: 'complete', added: '2026-12-08', note: "Live: earned profile titles, and the title you pick now shows as a matching Discord role (once that role exists in the Discord server). Broader reputation and overlay display are not released." },
    2: { status: 'building', note: "Expanded achievement badges are being worked on, including observed Prime, combat, nesting, life milestones and verified Territory captures. Review controls are tested in development. The new badge rollout is not live." },
    3: { status: 'complete', added: '2026-12-08', note: "Live: new daily and weekly challenge tracking, including location and event challenges, with player controls. The smaller quest set with bigger rewards, the forgiving daily streak and private in-game quest messages are built but still switched off pending an in-game test. Existing quests remain available." },
    4: { status: 'complete', added: '2026-12-08', note: "Live: the free season track, progress tracking, enrollment and staff season planning. The first season's dates and rewards are still to be set by staff." },
    5: { status: 'complete', added: '2026-12-08', note: "Live: player-placed, staff and automatic kill-streak bounties. Player bounty coins are held and refunded if unclaimed; the next recorded kill of the target pays the whole bounty. Kills of a group-mate, or of the same player again within six hours, never pay and never grow a kill streak; the bounty stays open for someone else." },
    6: { status: 'complete', added: '2026-12-08', note: "Live: Heat levels from Unknown to Most Wanted. Heat cools over time and resets on death, repeat kills of the same player add little, and Wanted players show only a rough region from a kill at least five minutes old on the bounty board and Live Map. Most Wanted survival honours are recorded." },
    7: { status: 'complete', added: '2026-10-23', note: 'Live: species XP, 50 mastery levels, statistics and milestone titles. Additional skins and profile cosmetics remain future extensions.' },
    8: { status: 'complete', added: '2026-12-08', note: "Live in Valley Legacy: recorded parent/child links and lineage display, plus automatic hatch detection: an accepted website nest request plus a hatchling spawning near the living parent links the family tree. Inherited-mutation checks are still being worked on." },
    9: { status: 'complete', added: '2026-10-23', note: 'Live: nest listings, egg availability, requests, host approval and automatic closure. An accepted request reserves an advertised egg; it does not verify an in-game hatch.' },
    10: { status: 'complete', added: '2026-12-08', note: "Live: location discovery with consent and visit tracking. Opt in on the Live Map and find 26 Gateway landmarks across five regions. The map locations will be refined as real visits come in." },
    11: { status: 'complete', added: '2026-12-08', note: "Live: private opt-in dinosaur journeys, history, deletion and retention controls. Journeys build up from now on." },
    12: { status: 'complete', added: '2026-12-08', note: "Live: private death recaps with trusted-source filtering, delayed disclosure and account checks, so recaps never give a live advantage." },
    13: { status: 'partial', note: "Live: recorded seasonal/all-time statistics and Hall of Fame in Valley Legacy. The new verified Territory capture connection and group-battle records are still being worked on; the expanded records are not released." },
    14: { status: 'complete', added: '2026-12-08', note: "Live: event templates, scheduling, sign-ups, planned teams and staff-reported results on the website. Group sign-ups paid from a Group Treasury, automatic game verification and rewards are unfinished." },
    15: { status: 'complete', added: '2026-12-08', note: "Live: admin-confirmed event announcements through HerbyBot, plus automatic world events (Herbivore Migration, Predator Hunt, Small but Mighty coin bonuses) started by the server in the evening when enough players are online. Live Map, overlay and in-game effects remain unfinished." },
    16: { status: 'complete', added: '2026-12-08', note: "Live: group descriptions, emblems, ranks, screenshot sharing and recorded battle history. Real Territory evidence is still being connected." },
    17: { status: 'complete', added: '2026-12-08', note: "Live: group donations, Treasury balances, cosmetic spending, event sign-up payments and receipt recovery. Closing is blocked while funds or unresolved requests remain. Paying Territory entry fees from the Treasury is not switched on yet." },
    18: { status: 'complete', added: '2026-12-08', note: "Live: alliance proposals and rivalries between groups. Head-to-head history from real Territory battles is still being connected." },
    19: { status: 'building', note: "A minimal four-week Territory hold leaderboard is developed behind a flag and can archive into Valley Legacy. Season resets, historical champions and defensive streaks are not live. No Territory season is running." },
    20: { status: 'building', note: "Cosmetic Territory standards and group review/selection controls are developed and tested. Thresholds, verified Territory evidence and release checks remain unfinished. The new prestige system is not live and grants no combat advantage." },
    21: { status: 'complete', added: '2026-12-08', note: "Live: player skin listings, transaction recovery and staff listing/resale controls." },
    22: { status: 'partial', note: "Live: the private Collection Book, membership Passport and owned profile selections. Claimed skins and earned recognition remain permanent. Starter palettes need in-game review and publication; broader rarity tiers and collections are still being worked on. Wearing published premium skins free while subscribed is built but switched off." },
    23: { status: 'complete', added: '2026-12-08', note: "Live: one-time promotional skin codes and gifting owned skins to other players, with receipt recovery." },
    24: { status: 'complete', added: '2026-12-08', note: "Live: screenshot galleries with moderation and profile links. Competition rules and rewards are unfinished." },
    25: { status: 'complete', added: '2026-12-08', note: "Live: private incident investigations for staff, with retained history lookup and recorded marketplace context. Complete game-action history is still being worked on." },
    26: { status: 'complete', added: '2026-12-08', note: "Live: private player reports, staff evidence review and chat/combat context at review time. Saving a copy of that context for 90 days is built but not switched on yet." },
    27: { status: 'complete', added: '2026-12-08', note: "Live: the private read-only spectator dashboard for staff. Server FPS (average, low and the last hour) is built but its small read-only server mod is not installed yet." },
    28: { status: 'complete', added: '2026-12-08', note: "Live: live presence samples now keep a three-day history of each player's dinosaur, and after a verified failure staff pick the last valid snapshot before it and restore growth, sex, Prime and active mutations as a new DinoStorage slot with full nutrients. Parent and elder mutations and health are not covered yet." },
    29: { status: 'complete', added: '2026-12-08', note: "Live: the public website and game-server status page with expanded service checks (map, Steam, RCON, marketplace and Discord bot) and staff-reviewed incident history. Status signals do not verify every game action, Discord message or marketplace delivery." },
    30: { status: 'complete', added: '2026-12-08', note: 'Live: private browser sanctuary, patrol and migration alerts, per-life visit counters and profile toggles. Tracking starts with the next dinosaur observation. Working on: the Windows companion app (it installs and updates itself) with server status, your dinosaur, a minimap, proximity voice with hold-to-talk, quests, friends, Dino Care, stored dinosaurs, the daily bonus, events, tray alerts and a download page. Being added in version 1.5.0: messages between friends, death recaps, a live map tab, and the nearby-voice count and a quest tracker on the overlay. Being added in version 1.6.0: pack voice, so group members who switch it on hear each other anywhere on the map, and "Playing on Hollow Valley Isle" on Discord while The Isle is open. Being added in version 1.7.0: a Territory Wars tab with the war zones on a map, who holds each zone, attack and control timers, whether your own dinosaur counts in the claim circle (read from the same server check the war uses), lineup picking, declaring an attack and sitting out, war alerts on the desktop and the overlay, and war voice so a zone lineup hears each other during a fight. It is not announced to players yet and has not been tested in game with two players.' },
    32: { status: 'partial', note: "Live: Heal to full health and Unstuck on the My Dinosaurs page, paid in Valley Coin, refunded if the game doesn't apply it, with cooldowns and a short block after a recorded fight. Growth pause and sex change need more game-mod research." },
    33: { status: 'building', note: "Built, not switched on yet: one page with your Valley Coin, Valley Points, unopened crates and rewards, skins (made, bought, given or rented), Dino Storage slots and body drop cooldown." },
    35: { status: 'building', note: "Built, not switched on yet: staff save spawn regions by standing on them in game, you pick one on the World page, and your next new dinosaur is moved there once while still small, with a cooldown so it can't be used as free travel. Needs the server agent and game mod update and an in-game test." },
    38: { status: 'building', note: "Built, not switched on yet: players sitting at the spawn screen or idle for too long get a warning and are disconnected (their dinosaur is kept, staff are exempt), and impossible speed or long jumps the website didn't cause are flagged for staff review. Flags never punish anyone automatically." },
    39: { status: 'building', note: "Built, not switched on yet: The Isle doesn't log single hits, so health drops between the live readings every few seconds are recorded with the nearest players as the likely attacker. Staff search it in the console; it also feeds zone, arena and report checks." },
    40: { status: 'building', note: "Built, not switched on yet: every Game.ini setting in the console, grouped by section, with a before-and-after view, a backup before each save and one-click undo. Passwords and tokens stay hidden. Needs the server agent update." },
    42: { status: 'building', note: "Built, not switched on yet: staff set a limit per species, new dinosaurs over the limit are warned (and optionally removed after a short grace period), and a fair queue on the World page reserves the next free slot. Players already playing a species keep it." },
    43: { status: 'building', note: "Built, not switched on yet: safe zones and sanctuaries drawn by staff, shown on the Live Map and World page, with entry messages, camping limits and fight flags for staff review." },
    44: { status: 'building', note: "Built, not switched on yet: a weekly season (Bloom, Dry, Storm, Cold Snap) that changes growth speed and AI density, a forecast on the World page, in-game and Discord announcements. The Isle can't start a storm on demand, so storm seasons switch the game's own weather on from the next restart." },
    45: { status: 'building', note: "Built, not switched on yet: survive 6 hours online on one dinosaur, grow to adult and visit 4 regions, and the game marks it Prime. Progress shows on the World page. Needs the server agent update and an in-game test." },
    46: { status: 'building', note: "Built, not switched on yet: a weekly Arena Night with sign-ups on the World page. Signed-up players are moved to the arena at the start, the most damage dealt wins Valley Coin and everyone who fights gets participation coins. Needs the server agent and game mod update and an in-game test." },
    48: { status: 'building', note: "Built, not switched on yet: a personal invite link for every player. When a new player joins through it and plays on 4 different days in their first week, both get Valley Coin. Counting Discord invites needs the Discord bot and isn't included." },
    49: { status: 'building', note: "Built, not switched on yet: rent a published premium skin for 7 days with Valley Coin from your Inventory. Claiming it as a supporter during the rental makes it yours for good." },
    34: { status: 'complete', added: '2026-12-08', note: "Live: the website overlay page, a compact minimap with your own dinosaur, quick actions on number keys, and group members' positions only when both of you choose to share. The Windows companion shows it as a see-through overlay over the game; hold-to-talk (including a mouse side button) is in companion version 1.4.0 and has not been tested in game yet. Working on: survival bars (health, stamina, hunger, thirst), migration, sanctuary, patrol zone and salt lick layers on the minimap, and dinosaur portraits with diet and growth stage. Not live yet." },
    36: { status: 'complete', added: '2026-12-07', note: "Live: timed and permanent bans, unbans and strikes that add up to automatic bans, run from the staff console. Banned players are kicked whenever they are seen online." },
    37: { status: 'complete', added: '2026-12-07', note: "Live: staff roles with set permissions, duty clock-in and a log of every staff action in the staff console, plus in-game mentor and moderator chat commands. Money and finance stay owner-only." },
    41: { status: 'partial', note: "Live: game save backups every two hours with a safe manual restore. Discord alerts for server, agent, RCON or backup problems and the self-updating Discord status card are built but not switched on yet." },
    47: { status: 'building', note: "Streamer sign-up, staff approval, a Live now page, one Discord announcement per stream and Valley Coin for each full hour streamed (daily cap) are built behind a switch that is off. Viewer watch rewards need Twitch account linking and are not included yet." },
    50: { status: 'complete', added: '2026-12-07', note: "Live: the Live page with dinosaurs alive by species, recent kills and in-game global chat, plus a website chat for signed-in players that staff can moderate. Website chat stays on the website." },
    51: { status: 'complete', added: '2026-12-07', note: "Live: staff-placed and timed random loot drops, shown on the Live Map and announced in game. The first dinosaur within about 30 m claims the Valley Coin, paid once." },
    52: { status: 'building', note: "Built and ready: supporters skip the join queue when the server is full. On hold until the server regularly fills up." },
    53: { status: 'partial', note: "Live: every paid supporter month automatically credits 15,000, 20,000 or 25,000 Valley Coin by tier. More frequent drops are a pricing decision still to be made." },
    54: { status: 'complete', added: '2026-12-07', note: "Live: a weekly board of hatchlings raised (your own next dinosaur doesn't count), with Valley Coin prizes for the top three paid automatically when the week ends." },
    55: { status: 'partial', note: "Live: the Recruitment page, where groups advertise and players send interest. Discord recruiting posts are not built yet." },
    56: { status: 'complete', added: '2026-12-07', note: "Live: the Packs page checks your website group's members near your dinosaur against the published pack limits." },
    57: { status: 'building', note: "Players link Twitch on the Streamers page and earn Valley Coin for each full hour in an approved Hollow Valley stream's chat, with a daily cap. Built, waiting on the Hollow Valley Twitch app and bot account. Not live." },
    58: { status: 'complete', added: '2026-12-07', note: "Live: the staff application form at /apply and a review queue in the staff console. Accepting doesn't grant access by itself." },
    59: { status: 'complete', added: '2026-12-07', note: "Live: guides for every playable species (diet, growing up, strengths, tips and fixes). Staff write and publish each guide, so species fill in over time." },
    31: { status: 'building', note: "Territory Wars remains in development. South Plains, West Rail, Highland and Forks Plains are the active territories, contested on Friday 7–9pm and Saturday 10am–6pm Brisbane. Seasons are weekly and end when the Saturday window closes; the group with the most hours held wins 20,000 Valley Coin, and holder coins pay only while a group member is online. Website Groups, holder coins, kill momentum and re-challenge protection are built behind flags that default off. Live game verification is unfinished, so the system is not marked complete." },
  };
  // Territory Wars is hidden from the site until it is tested in the new year
  // (Goofy, 24 Dec 2026). The original entries stay in this register; while this
  // is false, its own features are left out and other features use this wording.
  // Set it to true together with TERRITORY_WARS_VISIBLE=1 on the server.
  const showTerritoryWars = false;
  const territoryFeatures = [19, 20, 31];
  const withoutTerritory = {
    1: { description: 'Persistent reputation for completing quests, events, helping new players, winning fights and surviving long periods. Unlock titles such as Valley Veteran, Apex Hunter, Warden, Nomad and Prime Survivor. Titles could appear on profiles, leaderboards, Discord and eventually the overlay.' },
    2: {
      description: 'Permanent account achievements: survive 10 hours on one dinosaur, reach Prime, kill 5 different species, raise a nested baby to adult, visit every major biome or own 10 skins. Some could award Valley Coins, exclusive skins or profile badges.',
      note: 'Expanded achievement badges are being worked on, including observed Prime, combat, nesting and life milestones. Review controls are tested in development. The new badge rollout is not live.'
    },
    3: { description: 'Dynamic challenges beyond normal quests: survive 90 minutes, travel 12 km, visit Highlands, participate in an event, grow a herbivore or play as three species. Streak bonuses should avoid punishing players who miss a day.' },
    10: { description: 'Hide map locations until a player visits them. Discover waterfalls, caves, nesting areas and landmarks. Completing a region could award a badge or coins, giving footsteps tracking a gameplay purpose.' },
    11: { description: 'Store a dinosaur’s life journey as a simplified trail. After death, a “Life of Rex #483” summary could show lifespan, distance travelled, regions visited, battles, kills, nesting, mutations and final death location.' },
    13: {
      description: 'Records for longest-lived dinosaur, longest journey, most offspring, highest kill streak, oldest Rex, most coins earned through gameplay and largest group battle. Reset some each season while keeping an all-time Hall of Fame.',
      note: 'Live: recorded seasonal/all-time statistics and Hall of Fame in Valley Legacy. Group-battle records are still being worked on; the expanded records are not released.'
    },
    14: { description: 'Admins could build templates for Fight Night, Migration, Hide & Seek, Last Dino Standing, King of the Hill, Herbivore Migration and Scavenger Hunt. Registration, teams, countdown, rewards and results could be automated.' },
    15: { description: 'Automatic server-wide events: “Migration has begun”, “Double Valley Coins for herbivores for 2 hours” or “Predator Hunt active”. Feed Discord, the website, Live Map and eventually the overlay simultaneously.' },
    16: {
      description: 'Expand Groups into clans with a profile, emblem, description, member ranks, battle record, achievements and shared screenshots.',
      note: 'Live: group descriptions, emblems, ranks and screenshot sharing.'
    },
    17: {
      description: 'Members could donate Valley Coins into a group wallet for group cosmetics, event registrations or cosmetic upgrades. Keep this away from anything that directly purchases combat power.',
      note: 'Live: group donations, Treasury balances, cosmetic spending, event sign-up payments and receipt recovery. Closing is blocked while funds or unresolved requests remain.'
    },
    18: {
      description: 'Group leaders could formally declare another group an ally or rival.',
      note: 'Live: alliance proposals and rivalries between groups.'
    },
    22: { description: 'Extend Skin Studio into a collecting system with Common, Rare, Epic, Legendary and Event skins. Collections such as Halloween 2026 and Founders Collection could appear on profiles.' },
    30: {
      description: 'Eventually combine VOIP, notifications, server status, friends and groups, and event alerts in the planned Windows companion, connecting the game with Hollow Valley’s community features.',
      note: releases[30].note.replace(/ Being added in version 1\.7\.0: a Territory Wars tab.*?during a fight\./, '')
    }
  };
  const stages = [
    { title: 'Progression & identity', subtitle: 'Build a lasting place in the Valley', features: [
      [1, 'Player Reputation + Titles', 'Persistent reputation for completing quests, Territory Wars participation, events, helping new players, winning fights and surviving long periods. Unlock titles such as Valley Veteran, Apex Hunter, Warden, Nomad and Prime Survivor. Titles could appear on profiles, leaderboards, Discord and eventually the overlay.'],
      [2, 'Achievements / Badges', 'Permanent account achievements: survive 10 hours on one dinosaur, reach Prime, win a Territory War, kill 5 different species, raise a nested baby to adult, visit every major biome or own 10 skins. Some could award Valley Coins, exclusive skins or profile badges.'],
      [3, 'Daily + Weekly Challenges', 'Dynamic challenges beyond normal quests: survive 90 minutes, travel 12 km, visit Highlands, participate in an event, grow a herbivore, play as three species or survive a Territory battle. Streak bonuses should avoid punishing players who miss a day.'],
      [4, 'Hollow Valley Battle Pass / Season Track', 'Free seasonal progression rather than pay-to-win. Earn XP through playing, quests, achievements and events. Rewards could include Valley Coins, cosmetic skins, profile frames, titles, badges and marketplace discounts. A season such as Season 1: Rise of the Valley could run for 8–12 weeks.'],
      [7, 'Species Mastery', 'Each dinosaur species gets progression independent of an individual dinosaur. Playing Rex earns Rex Mastery; playing Trike earns Trike Mastery. Levels could unlock profile cosmetics, skins, species statistics and titles rather than gameplay advantages.'],
      [13, 'Server Records', 'Records for longest-lived dinosaur, longest journey, most offspring, highest kill streak, oldest Rex, most Territory captures, most coins earned through gameplay and largest group battle. Reset some each season while keeping an all-time Hall of Fame.']
    ] },
    { title: 'Life in the Valley', subtitle: 'Every dinosaur has a story', features: [
      [8, 'Dinosaur Family Trees', 'Permanently record parent → child relationships. My Dinos could show parents, offspring, inherited mutations, generation number and lineage, creating famous Hollow Valley bloodlines.'],
      [9, 'Nest Management', 'Register nests through the website, advertise available eggs, set species and parent information, and let other players request an egg. Display availability such as 3/6 eggs and automatically close the listing when the nest is finished.'],
      [10, 'Live Map Points of Interest Discovery', 'Hide map locations until a player visits them. Discover waterfalls, caves, nesting areas, landmarks and Territory locations. Completing a region could award a badge or coins, giving footsteps tracking a gameplay purpose.'],
      [11, 'Player Journey Map', 'Store a dinosaur’s life journey as a simplified trail. After death, a “Life of Rex #483” summary could show lifespan, distance travelled, territories visited, battles, kills, nesting, mutations and final death location.'],
      [12, 'Death Recap', 'Use combat logs to show what happened when a dinosaur dies: attacker, species, growth, location or region, dinosaur age, survival time and recent combat events. Avoid exposing information that gives players an unfair live advantage.']
    ] },
    { title: 'Groups & Territory', subtitle: 'Shared history, rivalries and prestige', features: [
      [5, 'Dynamic Bounties', 'Players could place Valley Coin bounties on another player, or the server could generate bounties for high-performing killers. Example: Goofy — 2,500 V bounty — last seen Highlands. Rewards should require legitimate PvP combat and exclude repeatedly killing friends.'],
      [6, 'Heat / Wanted System', 'Repeated player kills increase threat level: Unknown → Dangerous → Wanted → Notorious → Most Wanted. An approximate region could appear on the Live Map instead of exact coordinates. Surviving while Most Wanted could award special achievements.'],
      [16, 'Group Headquarters', 'Expand Groups into clans with a profile, emblem, description, member ranks, Territory history, battle record, achievements and shared screenshots. Territory Wars would sit within this system.'],
      [17, 'Group Treasury', 'Members could donate Valley Coins into a group wallet for Territory War entry fees, group cosmetics, event registrations or cosmetic upgrades. Keep this away from anything that directly purchases combat power.'],
      [18, 'Rivalries / Alliances', 'Group leaders could formally declare another group an ally or rival. Territory Wars could preserve historical stats such as Herby Death Squad 7–3 Valley Raiders.'],
      [19, 'Territory Seasons', 'Every few months, reset Territory control while preserving historical winners. Display Season 1 Champion, total territory time, attacks won and defensive streaks to prevent permanent domination by one group.'],
      [20, 'Territory Upgrades', 'Controlling territory could generate cosmetic or progression benefits: a group banner, website border, Territory level or increased prestige. Avoid stat buffs so stronger groups do not gain increasing combat advantages.'],
      [31, 'Territory Wars', 'Territory Wars brings group competition for control of the Valley into the roadmap, alongside group history, rivalries and seasonal prestige.']
    ] },
    { title: 'Trading & collections', subtitle: 'Make the Valley your own', features: [
      [21, 'Player Trading / Marketplace Listings', 'Players could sell cosmetic skins or certain earned items to each other for Valley Coins, with transaction history, anti-scam controls and restrictions on what can be traded.'],
      [22, 'Skin Rarity + Collections', 'Extend Skin Studio into a collecting system with Common, Rare, Epic, Legendary and Event skins. Collections such as Halloween 2026, Founders Collection and Territory Champions could appear on profiles.'],
      [23, 'Skin Codes / Gifting', 'Let a player gift an owned skin or redeem a one-time promotional skin code for Discord competitions and events.'],
      [24, 'Screenshot / Dino Gallery', 'Players could upload screenshots to their dinosaur profile or account. Feature screenshots on the website, potentially with monthly community voting and Valley Coin rewards.']
    ] },
    { title: 'Events & a living world', subtitle: 'More reasons to come together', features: [
      [14, 'Event Engine', 'Admins could build templates for Fight Night, Migration, Hide & Seek, Last Dino Standing, King of the Hill, Herbivore Migration, Territory Tournament and Scavenger Hunt. Registration, teams, countdown, rewards and results could be automated.'],
      [15, 'World Events', 'Automatic server-wide events: “Migration has begun”, “Double Valley Coins for herbivores for 2 hours”, “Highlands Territory is contested” or “Predator Hunt active”. Feed Discord, the website, Live Map and eventually the overlay simultaneously.']
    ] },
    { title: 'Support & companion', subtitle: 'A clearer, more connected experience', features: [
      [25, 'Admin Incident Timeline', 'Combine chat logs, combat logs, player connections, dinosaur actions, marketplace redemption and admin commands into a searchable timeline. Admins could open a player and see what happened around a report.'],
      [26, 'Player Reports With Evidence', 'Website reports could include the accused player, category, approximate time, explanation and screenshot or video links. The admin panel could automatically attach relevant chat and combat logs from that period.'],
      [27, 'Admin Spectator Dashboard', 'One page for online population, species distribution, regions, FPS and server health, current battles, pending body drops, failed marketplace redemptions, suspicious combat patterns and recent errors.'],
      [28, 'Automatic Compensation System', 'After a verified server failure kills or corrupts a dinosaur, an admin could restore growth, mutations, nutrients and Prime state from the most recent valid snapshot with one action.'],
      [29, 'Server Health Status Page', 'A public status page for Game Server, Website, RCON Bridge, Discord Bot, Marketplace, Steam linking and Live Map, including incident history without exposing sensitive server information.'],
      [30, 'Hollow Valley Companion App', 'Eventually combine VOIP, Territory overlay, notifications, server status, friends and groups, and event alerts in the planned Windows companion, connecting the game with Hollow Valley’s community features.']
    ] },
    { title: 'Roadmap 2 · Player convenience', subtitle: 'Less hassle, more playing', features: [
      [32, 'Dino Care Tools', 'Unstuck, heal, growth pause and sex change for your own dinosaur, paid in Valley Coin with cooldowns, and never usable in the middle of a fight.'],
      [33, 'Item Inventory', 'One page for everything you own: tokens, body drops, skins and Dino Storage slots.'],
      [34, 'In-game Overlay', 'A minimap, quest tracker, park and body-drop hotkeys and push-to-talk voice shown over the game through the Hollow Valley companion.'],
      [35, 'Choose Your Spawn', 'Pick a spawn region when you start a new dinosaur.']
    ] },
    { title: 'Roadmap 2 · Fair play and staff', subtitle: 'A safer, better-run server', features: [
      [36, 'Bans and Strikes', 'Timed and permanent bans from the console, and strikes that add up to automatic timeouts.'],
      [37, 'Staff Team', 'Helpers with limited console permissions, duty clock-in and a private log of every staff action.'],
      [38, 'AFK and Cheat Checks', 'Idle players removed at spawn, and impossible speed or teleports flagged for staff review.'],
      [39, 'Damage Log', 'Every player-to-player hit recorded, feeding Death Recaps and Player Reports.'],
      [40, 'Full Server Settings Editor', 'Every server setting editable from the console, with a before-and-after view, a backup and one-click undo.'],
      [41, 'Save Backups and Alerts', 'Scheduled game save backups with restore, a Discord status card and restart countdown, and staff alerts when something breaks.']
    ] },
    { title: 'Roadmap 2 · World rules', subtitle: 'A fairer, livelier island', features: [
      [42, 'Species Caps and Apex Queue', 'Limits per species, with a fair queue for apex slots such as Rex.'],
      [43, 'Zones', 'Safe and sanctuary zones with their own rules and camping limits, shown on the Live Map.'],
      [44, 'Weather and Seasons', 'Storms and seasonal weather, with a forecast on the website and in Discord.'],
      [45, 'Prime Goals', 'Survival goals that unlock Prime for your dinosaur.'],
      [46, 'Arena Nights', 'Scheduled arena fights that bring players together in one place.']
    ] },
    { title: 'Roadmap 2 · Growing the community', subtitle: 'Bring your friends and your viewers', features: [
      [47, 'Streamer Program', 'A streamer list, live alerts in Discord and Valley Coin for streaming Hollow Valley.'],
      [48, 'Invite Rewards', 'Track Discord invites and reward players whose friends stay for a week.'],
      [49, 'Skin Rentals', 'Rent a premium skin for 7 days with Valley Coin.']
    ] },
    { title: 'Roadmap 2 · Live and social', subtitle: 'See the Valley from anywhere', features: [
      [50, 'Live Feed and Web Chat', 'Dino counts, kills and in-game global chat on one live page, with a website chat for signed-in players.'],
      [51, 'Map Loot Drops', 'Loot appears at places on the map. The first dinosaur to reach it claims the prize.'],
      [54, 'Nesting Leaderboard', 'A weekly board for the most hatchlings raised, with Valley Coin prizes for the top nesters.'],
      [55, 'Clan Finder', 'Groups advertise that they are recruiting and solo players find a group that suits them.'],
      [56, 'Live Pack Check', 'See your group\u2019s live pack size near you against the published pack limits.']
    ] },
    { title: 'Roadmap 2 · Supporters, viewers and staff', subtitle: 'Rewarding the people who keep the Valley going', features: [
      [52, 'Supporter Queue Skip', 'Active supporters skip the join queue when the server is full.'],
      [53, 'Supporter Coin Drops', 'Free Valley Coin for every supporter tier on a regular schedule.'],
      [57, 'Stream Viewer Rewards', 'Link Twitch and earn Valley Coin for watching approved Hollow Valley streams.'],
      [58, 'Staff Applications', 'Apply to join the staff team from the website; staff review applications in the console.'],
      [59, 'Dino Guides', 'A staff-written guide for every species: diet, growth, strengths and common fixes.']
    ] }
  ];
  const container = document.getElementById('home-roadmap-stages');
  if (!container) return;
  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text) node.textContent = text;
    return node;
  }
  if (!showTerritoryWars) {
    stages.forEach(stage => {
      if (stage.title === 'Groups & Territory') stage.title = 'Groups';
      stage.features = stage.features
        .filter(([id]) => !territoryFeatures.includes(id))
        .map(([id, title, description]) => [id, title, withoutTerritory[id]?.description || description]);
    });
    Object.entries(withoutTerritory).forEach(([id, copy]) => {
      if (copy.note) releases[id] = { ...releases[id], note: copy.note };
    });
  }
  stages.forEach((stage, index) => {
    const section = element('details', 'roadmap-stage');
    const summary = element('summary');
    summary.append(element('span', 'roadmap-stage-number', String(index + 1).padStart(2, '0')));
    const label = element('span', 'roadmap-stage-label');
      label.append(element('strong', '', stage.title), element('small', '', `${stage.subtitle} · ${stage.features.length} features`));
    summary.append(label, element('span', 'roadmap-chevron', '+'));
    const list = element('div', 'roadmap-feature-list');
    stage.features.forEach(([id, title, description]) => {
      const feature = element('details', 'roadmap-feature');
      feature.id = `roadmap-feature-${id}`;
      const featureSummary = element('summary');
      featureSummary.append(element('span', 'roadmap-feature-number', `#${id}`), element('span', '', title));
      const release = releases[id];
      feature.dataset.roadmapStatus = release ? release.status : 'idea';
      let statusText = 'Idea Stage';
      if (release?.status === 'complete') statusText = '✓ Complete, added ' + release.added.split('-').reverse().join('/');
      if (release?.status === 'partial') statusText = 'Partially available';
      if (release?.status === 'building') statusText = 'Working on';
      featureSummary.append(element('span', 'roadmap-feature-status is-' + feature.dataset.roadmapStatus, statusText));
      feature.append(featureSummary, element('p', '', description));
      if (release) {
        const note = element('p', 'roadmap-release-note', release.note);
        if ([7, 8, 9, 13].includes(id)) {
          const link = element('a', '', 'Open Valley Legacy →');
          link.href = '/legacy';
          note.append(' ', link);
        } else if (id === 22) {
          const link = element('a', '', 'Open Collection Book →');
          link.href = '/supporter';
          note.append(' ', link);
        } else if (id === 26) {
          const link = element('a', '', 'Player Reports →');
          link.href = '/reports';
          note.append(' ', link);
        } else if (id === 29) {
          const link = element('a', '', 'View status page →');
          link.href = '/status';
          note.append(' ', link);
        }
        feature.append(note);
      }
      list.append(feature);
    });
    section.append(summary, list);
    container.append(section);
  });
  document.getElementById('roadmap-expand-all').addEventListener('click', () => {
    container.querySelectorAll('details').forEach(detail => { detail.open = true; });
  });
  document.getElementById('roadmap-collapse-all').addEventListener('click', () => {
    container.querySelectorAll('details').forEach(detail => { detail.open = false; });
  });
})();
