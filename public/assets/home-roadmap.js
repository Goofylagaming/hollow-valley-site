/* Public planning content only. This does not enable or modify game features. */
(function () {
  // Update this release register whenever a roadmap item ships. Dates are the
  // verified production release date in Brisbane, never the date of a draft.
  const releases = {
    1: { status: 'building', note: "Expanded reputation and earned profile titles are being worked on. The selected-title and leaderboard controls have passed development checks. Showing the selected title as a matching Discord role is built behind a switch that is off. Broader reputation and overlay display are not released." },
    2: { status: 'building', note: "Expanded achievement badges are being worked on, including observed Prime, combat, nesting, life milestones and verified Territory captures. Review controls are tested in development. The new badge rollout is not live." },
    3: { status: 'building', note: "New daily and weekly challenge tracking and player controls are developed and tested. A smaller quest set with bigger rewards, a daily streak that survives one missed day, and private in-game quest messages are built but switched off; the messages need an in-game test. Location verification, event evidence and reward rules still need release checks. Existing quests remain available." },
    4: { status: 'building', note: "A free season track, progress tracking, enrollment and staff planning tools are developed and tested. Season dates, rewards and release checks remain unfinished. No live season or season reward collection has started." },
    5: { status: 'building', note: "Player-placed, staff and automatic kill-streak bounties are built and tested behind a switch that is off. Player bounty coins are held and refunded if unclaimed; the next recorded kill of the target pays the whole bounty. Kills of a group-mate, or of the same player again within six hours, never pay and never grow a kill streak; the bounty stays open for someone else. Bounties are not live." },
    6: { status: 'building', note: "Heat levels from Unknown to Most Wanted are built and tested behind a switch that is off. Heat cools over time and resets on death, repeat kills of the same player add little, and Wanted players show only a rough region from a kill at least five minutes old on the bounty board and Live Map. Most Wanted survival honours are recorded. Not live yet." },
    7: { status: 'complete', added: '2026-10-23', note: 'Live: species XP, 50 mastery levels, statistics and milestone titles. Additional skins and profile cosmetics remain future extensions.' },
    8: { status: 'partial', note: "Live in Valley Legacy: recorded parent/child links and lineage display. Automatic hatch detection is built: an accepted website nest request plus a hatchling spawning near the living parent links the family tree. It is switched off until tested in game. Inherited-mutation checks are still being worked on." },
    9: { status: 'complete', added: '2026-10-23', note: 'Live: nest listings, egg availability, requests, host approval and automatic closure. An accepted request reserves an advertised egg; it does not verify an in-game hatch.' },
    10: { status: 'building', note: "Location discovery catalogs, consent and visit tracking are developed and tested. Real map locations and tracking still need validation before release. Discovery collection is not live." },
    11: { status: 'building', note: "Private opt-in dinosaur journeys, history, deletion and retention controls are developed and tested. Real journey evidence and release checks are unfinished. Journey tracking is not live." },
    12: { status: 'building', note: "Private death recaps with trusted-source filtering, delayed disclosure and account checks are developed and tested. Privacy timing, real game evidence and release verification remain unfinished. The new recaps are not live." },
    13: { status: 'partial', note: "Live: recorded seasonal/all-time statistics and Hall of Fame in Valley Legacy. The new verified Territory capture connection and group-battle records are still being worked on; the expanded records are not released." },
    14: { status: 'building', note: "Event templates, scheduling, registration, planned teams and staff-reported results are developed and tested. Automatic game verification and rewards are unfinished. The new Event Engine is not live." },
    15: { status: 'partial', note: "Live: admin-confirmed event announcements through HerbyBot. Queensland start/end scheduling and Kentrosaurus coin bonuses are developed and tested, awaiting release. Automatic world events (Herbivore Migration, Predator Hunt, Small but Mighty coin bonuses started by the server in the evening when enough players are online) are built behind a switch that is off. Live Map, overlay and in-game effects remain unfinished." },
    16: { status: 'building', note: "Group descriptions, emblems, ranks, screenshot sharing and recorded battle history are developed and tested. Real Territory evidence and release verification remain unfinished. The expanded Group Headquarters controls are not live." },
    17: { status: 'building', note: "Group donations, Treasury balances, cosmetic spending and receipt recovery are developed and tested. Closing is blocked while funds or unresolved requests remain. Pricing, event evidence and release checks are unfinished. Treasury spending is not live." },
    18: { status: 'building', note: "Alliance proposals, rivalries and recorded head-to-head history are developed and tested. Real Territory evidence and release checks remain unfinished. The new diplomacy system is not live." },
    19: { status: 'building', note: "A minimal four-week Territory hold leaderboard is developed behind a flag and can archive into Valley Legacy. Season resets, historical champions and defensive streaks are not live. No Territory season is running." },
    20: { status: 'building', note: "Cosmetic Territory standards and group review/selection controls are developed and tested. Thresholds, verified Territory evidence and release checks remain unfinished. The new prestige system is not live and grants no combat advantage." },
    21: { status: 'building', note: "Player skin listings, transaction recovery and staff listing/resale controls are developed and tested. Trading terms and release checks remain unfinished. Player skin trading is not live." },
    22: { status: 'partial', note: "Live: the private Collection Book, membership Passport and owned profile selections. Claimed skins and earned recognition remain permanent. Starter palettes need in-game review and publication; broader rarity tiers and collections are still being worked on. Wearing published premium skins free while subscribed is built but switched off." },
    23: { status: 'building', note: "One-time promotional skin codes, owned-skin gifts and receipt recovery are developed and tested. Production terms and release checks remain unfinished. The new skin gifting and code-redemption features are not live." },
    24: { status: 'building', note: "Screenshot galleries, moderation, profile links and competition controls are developed and tested. Competition rules, rewards and release checks remain unfinished. The new gallery is not live." },
    25: { status: 'building', note: "Private incident investigations, retained history lookup and recorded marketplace context are developed and tested. Complete game-action history, source validation and release checks remain unfinished. The expanded incident tools are not live." },
    26: { status: 'building', note: "Private player reports, staff evidence review and saved chat/combat context are developed and tested. Saved context has an approved 90-day retention period, but configuration and release checks remain unfinished. The new report/evidence tools are not live." },
    27: { status: 'building', note: "A private read-only spectator dashboard is developed and tested, now with server FPS (average, low and the last hour) measured by a small read-only server mod. The mod and dashboard are not live yet." },
    28: { status: 'building', note: "Staff restore tools are built and tested behind a switch that is off. Live presence samples keep a three-day history of each player's dinosaur; after a verified failure, staff pick the last valid snapshot before it and restore growth, sex, Prime and active mutations as a new DinoStorage slot with full nutrients. Parent and elder mutations, health and live game verification are not covered yet. Not live." },
    29: { status: 'partial', note: "Live: the public website and game-server status page. Expanded service checks and staff-reviewed incident history are developed and tested but are not live. Existing status signals do not verify every game action, Discord message or marketplace delivery." },
    30: { status: 'partial', added: '2026-11-11', note: 'Live: private browser sanctuary, patrol and migration alerts, per-life visit counters and profile toggles. Tracking starts with the next dinosaur observation. A Windows companion app is being worked on: a dashboard with server status, your dinosaur, a minimap, proximity voice with mic and incoming meters, quests, friends, news and hotkeys, plus tray alerts. It has not been tested on Windows yet and is not released; in-game notification delivery is still unverified.' },
    32: { status: 'partial', note: "Live: Heal to full health and Unstuck on the My Dinosaurs page, paid in Valley Coin, refunded if the game doesn't apply it, with cooldowns and a short block after a recorded fight. Growth pause and sex change need more game-mod research." },
    34: { status: 'building', note: "The website half is built behind a switch that is off: a compact minimap page with your own dinosaur, quick actions on number keys, and group members' positions only when both of you choose to share. Working on: the Windows companion shows it as a see-through overlay over the game with a show/hide hotkey and a voice talk key (press to talk, press again to stop). Not tested on Windows yet; hold-to-talk is not included." },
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
