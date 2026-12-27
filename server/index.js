require("dotenv").config();
// Protect the attached production SQLite disk before feature modules migrate schema.
require("./predeployBackup").beforeDatabaseInitialization();
const path = require("node:path");
const express = require("express");
const session = require("express-session");

const { db } = require("./db");
const { SqliteSessionStore } = require("./sessionStore");
const { requireAdmin } = require("./middleware/requireAuth");
const { isFinanceOwner, requireFinanceOwner } = require("./middleware/requireFinanceOwner");
const consoleAccess = require("./services/consoleAccess");
const { isAuthorized: isTerritoryAdmin, requireTerritoryAdmin } = require("./middleware/requireTerritoryAdmin");
const { skinShareCodeRedaction } = require("./middleware/skinShareCodeRedaction");
const { getSkinStudioSafety, startSkinSharePolicySync } = require("./middleware/skinStudioSafety");
const authRouter = require("./auth");
const authSteamRouter = require("./authSteam");
const authOwnerRouter = require("./authOwner");
const { createRateLimiter } = require("./middleware/rateLimit");
const speciesRouter = require("./routes/species");
const walletRouter = require("./routes/wallet");
const questsRouter = require("./routes/quests");
const progressionRouter = require("./routes/progression");
const rosterRouter = require("./routes/roster");
const leaderboardsRouter = require("./routes/leaderboards");
const mapRouter = require("./routes/map");
const voiceRouter = require("./routes/voice");
const dashboardRouter = require("./routes/dashboard");
const mydinosRouter = require("./routes/mydinos");
const marketplaceRouter = require("./routes/marketplace");
const skinsRouter = require("./routes/skins");
const supporterRouter = require("./routes/supporter");
const stripeWebhookRouter = require("./routes/stripeWebhook");
const dailyBonusRouter = require("./routes/dailybonus");
const bodydropRouter = require("./routes/bodydrop");
const selfSlayRouter = require("./routes/selfSlay");
const teleportRouter = require("./routes/teleport");
const privateMessagesRouter = require("./routes/privateMessages");
const auctionsRouter = require("./routes/auctions");
const bountiesRouter = require("./routes/bounties");
const heatRouter = require("./routes/heat");
const pointsRouter = require("./routes/points");
const serverStatusRouter = require("./routes/serverStatus");
const eventsRouter = require("./routes/events");
const friendsRouter = require("./routes/friends");
const roadmapCommunityRouter = require("./routes/roadmapCommunity");
const communityGuidesRouter = require("./routes/communityGuides");
const siteUpdatesRouter = require("./routes/siteUpdates");
const supportTicketsRouter = require("./routes/supportTickets");
const groupRecruitmentRouter = require("./routes/groupRecruitment");
const communityActivityRouter = require("./routes/communityActivity");
const communityDiscord = require("./services/communityDiscord");
const groupsRouter = require("./routes/groups");
const mapdataRouter = require("./routes/mapdata");
const supporterInternalRouter = require("./routes/supporterInternal");
const adminRestoreRouter = require("./routes/adminRestore");
const adminOperationsRouter = require("./routes/adminOperations");
const adminIncidentsRouter = require("./routes/incidentTimeline");
const playerReportsRouter = require("./routes/playerReports");
const adminCombatRouter = require("./routes/adminCombat");
const adminPlayerDirectoryRouter = require("./routes/adminPlayerDirectory");
const adminSafeLogRecoveryRouter = require("./routes/adminSafeLogRecovery");
const adminCommsRouter = require("./routes/adminComms");
const adminSupportersRouter = require("./routes/adminSupporters");
const adminFinanceRouter = require("./routes/adminFinance");
const { createSubscriberFundingRouters } = require("./routes/subscriberFunding");
const { ownerRouter: ownerServerManagementRouter, agentRouter: binaryLaneManagementRouter } = require("./routes/serverManagement");
const { router: desktopReadOnlyManagementRouter } = require("./routes/desktopReadOnlyManagement");
const adminBodyDropResetRouter = require("./routes/adminBodyDropReset");
const serverStatusService = require("./services/serverStatus");
const automationWebsiteClient = require("./services/automationWebsiteClient");
const skinSharePolicyClient = require("./services/skinSharePolicyClient");
const { syncSteamProfiles } = require("./services/steamProfile");
const { createPrimalboundRouter } = require("./middleware/primalboundGateway");

const PORT = process.env.PORT || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === "production";
// A known fallback secret would let anyone sign their own login cookie, so
// production refuses to start without a real SESSION_SECRET.
function sessionSecret() {
  const secret = String(process.env.SESSION_SECRET || "").trim();
  if (secret) return secret;
  if (IS_PRODUCTION) throw new Error("SESSION_SECRET must be set in production.");
  return "dev-secret-change-me";
}
// Defaults OFF: safe to merge code before a verified production DB backup.
const TERRITORY_WARS_ADMIN_TEST_ENABLED = process.env.TERRITORY_WARS_ADMIN_TEST_ENABLED === "1";
const TERRITORY_WARS_REDESIGN_ENABLED = process.env.TERRITORY_WARS_REDESIGN_ENABLED === "1";
const TERRITORY_WARS_PLAYER_ACCESS_ENABLED = process.env.TERRITORY_WARS_PLAYER_ACCESS_ENABLED === "1";
const { visible: territoryWarsVisible } = require("./services/territoryVisibility");
const HOLLOW_VALLEY_HOSTNAME = "hollowvalleyisle.com";
const LEGACY_HOSTNAMES = new Set([
  "hollowvalley.herbydeathsquadgames.com",
  "herbydeathsquadgames.com",
  "www.herbydeathsquadgames.com",
  "www.hollowvalleyisle.com",
]);
const ADMIN_STEAM_IDS = new Set(
  String(process.env.ADMIN_STEAM_IDS || "")
    .split(/[\s,]+/)
    .map((value) => value.trim())
    .filter((value) => /^\d{17}$/.test(value))
);
ADMIN_STEAM_IDS.add("76561198994993692");
ADMIN_STEAM_IDS.add("76561198137456735"); // chromie
ADMIN_STEAM_IDS.add("76561199141282348"); // Defaultguy1

function currentAdminSteamIds() {
  const ids = new Set(ADMIN_STEAM_IDS);
  const rows = db.prepare(`
    SELECT steam_id
    FROM users
    WHERE is_admin = 1 AND steam_id IS NOT NULL
  `).all();
  for (const row of rows) {
    const steamId = String(row.steam_id || "").trim();
    if (/^\d{17}$/.test(steamId)) ids.add(steamId);
  }
  return [...ids];
}

async function syncSkinSharePolicy() {
  if (getSkinStudioSafety().readOnly) return;
  try {
    const result = await skinSharePolicyClient.reconcile(currentAdminSteamIds());
    console.log(`[skin-share-policy] admins=${result.adminCount ?? 0} removed=${result.removedShareCodes ?? 0}`);
  } catch (error) {
    console.warn("[skin-share-policy] sync warning:", error.message);
  }
}

function legacyDirectGameApiRetired(_req, res) {
  return res.status(410).json({
    error: "Legacy direct game API has been retired. Use the automation-backed Hollow Valley endpoints instead.",
    code: "LEGACY_DIRECT_GAME_API_RETIRED",
  });
}

// Baseline browser protections for every Hollow Valley page and API response.
// Only frame-ancestors is set in the CSP so existing inline scripts keep working;
// it stops other sites embedding wallet or marketplace pages to trick clicks.
function securityHeaders(_req, res, next) {
  res.set("X-Content-Type-Options", "nosniff");
  res.set("X-Frame-Options", "SAMEORIGIN");
  res.set("Content-Security-Policy", "frame-ancestors 'self'");
  res.set("Referrer-Policy", "strict-origin-when-cross-origin");
  if (IS_PRODUCTION) res.set("Strict-Transport-Security", "max-age=15552000");
  next();
}

function createApp() {
  const app = express();
  app.locals.readiness = require('./services/readiness').installReadiness(
    app, () => db.prepare('SELECT id FROM users LIMIT 1').get(), 'hollow-valley-site');
  app.set("trust proxy", 1);
  // Primalbound now lives only at primalboundgame.com/web; old links redirect.
  app.use("/primalbound", createPrimalboundRouter());
  app.use("/api/stripe/webhook", stripeWebhookRouter);
  app.use(securityHeaders);
  app.use(createRateLimiter());
  app.use(express.json());

  app.use(
    session({
      store: new SqliteSessionStore(),
      secret: sessionSecret(),
      resave: false,
      saveUninitialized: false,
      rolling: true,
      cookie: {
        httpOnly: true,
        secure: IS_PRODUCTION,
        sameSite: "lax",
        maxAge: 1000 * 60 * 60 * 24 * 90,
      },
    })
  );

  app.use((req, res, next) => {
    if (req.path.startsWith("/api/") || req.path.startsWith("/auth/")) {
      res.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
      res.set("Pragma", "no-cache");
    }
    next();
  });

  app.use((req, res, next) => {
    if (req.session.userId) {
      req.user = db.prepare("SELECT id, discord_id, steam_id, username, discord_username, avatar, is_admin FROM users WHERE id = ?").get(req.session.userId) || null;
      if (req.session.ownerEmailAuth) {
        const steamId = String(process.env.OWNER_STEAM_ID || "").trim();
        const login = db.prepare("SELECT session_version FROM owner_logins WHERE steam_id = ?").get(steamId);
        if (!req.user || req.user.steam_id !== steamId || login?.session_version !== req.session.ownerLoginVersion) {
          req.user = null;
          return req.session.destroy(() => next());
        }
      }
      if (req.user && ADMIN_STEAM_IDS.has(String(req.user.steam_id || ""))) {
        if (!req.user.is_admin) {
          db.prepare("UPDATE users SET is_admin = 1 WHERE id = ?").run(req.user.id);
        }
        req.user.is_admin = 1;
      }
    }
    next();
  });

  app.use((req, res, next) => {
    const hostname = (req.hostname || "").toLowerCase();
    if (!LEGACY_HOSTNAMES.has(hostname)) return next();
    const destination = new URL(req.originalUrl || req.url, `https://${HOLLOW_VALLEY_HOSTNAME}`);
    return res.redirect(308, destination.toString());
  });

  // Gated ahead of static files AND API mounts: knowing the URL is not access.
  // Only the four designated Steam admins get battle controls. Non-admins
  // can view/accept invitations addressed to their authenticated Steam ID.
  app.use([
    "/api/territory-wars",
    "/adminterritorywars",
    "/adminterritorywars.html",
    "/groups/territory-wars",
  ], (req, res, next) => {
    if (!TERRITORY_WARS_ADMIN_TEST_ENABLED) {
      return res.status(404).json({ error: "Territory Wars admin test is not enabled" });
    }
    const admin = isTerritoryAdmin(req.user);
    const isAdminPage = req.baseUrl === "/adminterritorywars"
      || req.baseUrl === "/adminterritorywars.html";
    const isPlayerPage = req.baseUrl === "/groups/territory-wars";
    const isTerritoryApi = req.baseUrl === "/api/territory-wars";

    if (isAdminPage) return requireTerritoryAdmin(req, res, next);

    const endpoint = req.path.replace(/\/+$/, "") || "/";
    if (isTerritoryApi && (endpoint === "/internal/state" || endpoint === "/internal/attack")) return next();

    // Hidden: the player page and API look as if they don't exist. The four
    // Territory Wars admins keep the API so the console page works by address.
    if (!territoryWarsVisible()) {
      if (isPlayerPage) return res.redirect(302, "/groups");
      if (!admin || endpoint === "/companion") return res.status(404).json({ error: "Not found", code: "NOT_FOUND" });
    }

    if (!req.user?.steam_id || !/^\d{17}$/.test(String(req.user.steam_id))) {
      if (isPlayerPage) {
        return res.redirect(302, "/auth/steam?returnTo=%2Fgroups%2Fterritory-wars%2F");
      }
      return res.status(401).json({ error: "Steam sign-in required" });
    }

    if (admin) return next();

    const playerWarAccess = TERRITORY_WARS_REDESIGN_ENABLED && TERRITORY_WARS_PLAYER_ACCESS_ENABLED;
    if (playerWarAccess && isPlayerPage) return next();
    if (playerWarAccess && isTerritoryApi && !endpoint.startsWith("/admin")) return next();

    if (isPlayerPage) {
      res.set("Cache-Control", "no-store, private");
      return res.sendFile(path.join(__dirname, "pages", "territoryInvites.html"));
    }

    // Keep event state, rosters, and every admin/group management endpoint
    // private. A player may only fetch their own invitations, accept one, or
    // leave their own group.
    const readInvites = req.method === "GET" && endpoint === "/invites";
    const acceptInvite = req.method === "POST" && endpoint === "/group/invite/accept";
    const leaveGroup = req.method === "POST" && endpoint === "/group/leave";
    if (isTerritoryApi && (readInvites || acceptInvite || leaveGroup)) return next();

    return res.status(403).json({ error: "Territory Wars admin access required" });
  });

  app.get("/api/me", (req, res) => {
    if (!getSkinStudioSafety().readOnly && req.user?.steam_id && req.user?.discord_id) {
      automationWebsiteClient.linkProgressionIdentity({
        steamId: String(req.user.steam_id),
        discordId: String(req.user.discord_id),
        discordName: req.user.discord_username,
      }).catch((error) => {
        console.warn("[progression] automatic Discord link sync failed:", error.message);
      });
    }
    res.json({
      loggedIn: Boolean(req.user),
      valleyLegacyEnabled: process.env.VALLEY_LEGACY_ENABLED === "1",
      eventTemplateBuilderEnabled: process.env.EVENT_ENGINE_ENABLED === "1" && Boolean(req.user?.is_admin),
      eventScheduleBuilderEnabled: process.env.EVENT_ENGINE_ENABLED === "1" && process.env.EVENT_ENGINE_SCHEDULES_ENABLED === "1" && Boolean(req.user?.is_admin),
      eventSchedulesEnabled: process.env.EVENT_ENGINE_ENABLED === "1" && process.env.EVENT_ENGINE_SCHEDULES_ENABLED === "1",
      eventRegistrationManagementAvailable: Boolean(req.user?.steam_id),
      eventTeamManagementAvailable: Boolean(req.user?.is_admin),
      eventResultsManagementAvailable: Boolean(req.user?.is_admin),
      eventResultsAvailable: process.env.EVENT_ENGINE_RESULTS_ENABLED === "1",
      voiceEnabled: process.env.VOICE_ENABLED === "1",
      user: req.user || null,
      territoryWarsVisible: territoryWarsVisible(),
      territoryWarsAdminAccess: TERRITORY_WARS_ADMIN_TEST_ENABLED && isTerritoryAdmin(req.user) && territoryWarsVisible(),
      financeOwnerAccess: isFinanceOwner(req.user),
      discordLoginConfigured: authRouter.isConfigured,
      steamLoginConfigured: authSteamRouter.isConfigured,
      skinStudioCalibrationPreview: process.env.SKIN_STUDIO_CALIBRATION_PREVIEW === "1",
    });
  });

  app.get("/api/map/me-test", (req, res) => {
    if (!req.user) {
      return res.status(401).json({ ok: false, error: "Login required" });
    }
    if (!req.user.steam_id) {
      return res.status(403).json({ ok: false, error: "Steam account is not linked" });
    }
    return res.json({ ok: true, authenticated: true, steamId: req.user.steam_id, username: req.user.username });
  });

  app.use("/auth", authRouter);
  app.use("/auth/steam", authSteamRouter);
  app.use("/auth/owner", authOwnerRouter);
  app.use("/api/internal/commandbridge", legacyDirectGameApiRetired);
  app.use("/api/internal/supporter-memberships", supporterInternalRouter);
  app.use("/api/valley-arcade", require("./routes/valleyArcade"));
  app.use('/api/arcade', require('./routes/arcadeRewards'));
  app.get(['/valley-arcade', '/valley-arcade/', '/valley-arcade.html'], (_req, res) => {
    res.redirect(301, '/arcade');
  });
  app.get(['/admin-valley-arcade', '/admin-valley-arcade/', '/admin-valley-arcade.html'], (_req, res) => {
    res.redirect(301, '/admin/arcade');
  });
  // The Groups page's "Open Territory Wars" link and older posts use the short
  // address; the player page lives under /groups/territory-wars/.
  app.get(['/territory-wars', '/territory-wars/'], (_req, res) => {
    res.redirect(302, territoryWarsVisible() ? '/groups/territory-wars/' : '/groups');
  });
  app.get(['/arcade', '/arcade/'], (_req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'arcade.html')));
  app.get(['/arcade-skins', '/arcade-skins/'], (_req, res) => {
    res.sendFile(path.join(__dirname, '..', 'public', 'arcade-skins.html'));
  });
  app.get(['/admin/arcade', '/admin/arcade/'], (req, res, next) => {
    if (!req.user) return res.redirect(302, '/auth/steam?returnTo=' + encodeURIComponent('/admin/arcade'));
    return requireAdmin(req, res, next);
  }, (_req, res) => {
    res.set('Cache-Control', 'private, no-store');
    res.sendFile(path.join(__dirname, 'pages', 'adminArcade.html'));
  });
  app.use("/api/internal/membership-rewards", require("./routes/membershipRewardsInternal"));
  app.use("/api/species", speciesRouter);
  app.use("/api/wallet", walletRouter);
  app.use("/api/quests", questsRouter);
  app.use("/api/progression", progressionRouter);
  app.use("/api/legacy", require("./routes/valleyLegacy"));
  app.use("/api/journeys", require("./routes/journeys"));
  app.use("/api/dynamic-challenges", require("./routes/dynamicChallenges"));
  app.use("/api/season-track", require("./routes/seasonTrack"));
  app.use("/api/admin/challenge-attendance", require("./routes/challengeAttendance").createRouter());
  app.use("/api/discovery", require("./routes/discovery"));
  app.use("/api/death-recaps", require("./routes/deathRecaps"));
  app.use("/api/roster", rosterRouter);
  app.use("/api/leaderboards", leaderboardsRouter);
  app.use("/api/map", mapRouter);
  app.use("/api/voice", voiceRouter);
  app.use("/api/dashboard", dashboardRouter);
  app.use("/api/mydinos", mydinosRouter);
  app.use("/api/player-milestones", require("./routes/playerMilestones"));
  app.use("/api/dino-gifts", require("./routes/dinoGifts"));
  app.use("/api/dino-swaps", require("./routes/dinoSwaps"));
  app.use("/api/marketplace", marketplaceRouter);
  app.use("/api/skins/premium", require("./routes/premiumSkins"));
  app.use("/api/skins/promos", require("./routes/skinPromos"));
  app.use("/api/skins/gifts", require("./routes/skinGifts"));
  app.use("/api/skins/trading", require("./routes/skinTrading"));
  app.use("/api/admin-skin-market", require("./routes/skinMarketModeration"));
  app.use("/api/skins", skinShareCodeRedaction);
  app.use("/api/skins", skinsRouter);
  app.use("/api/supporter", require("./routes/membershipRewards"));
  app.use("/api/membership-growth", require("./routes/membershipGrowth"));
  app.use("/api/community-recognition", require("./routes/membershipRecognition"));
  app.use("/api/subscriber-community", require("./routes/subscriberCommunity"));
  const subscriberFundingRouters = createSubscriberFundingRouters();
  app.use("/api/supporter/progress", subscriberFundingRouters.publicRouter);
  app.use("/api/supporter", supporterRouter);
  app.use("/api/daily-bonus", dailyBonusRouter);
  app.use("/api/bodydrop", bodydropRouter);
  app.use("/api/self-slay", selfSlayRouter);
  app.use("/api/dino-care", require("./routes/dinoCare"));
  app.use("/api/streamers", require("./routes/streamers"));
  app.use("/api/live-feed", require("./routes/liveFeed").createRouter());
  app.use("/api/live-boards", require("./routes/liveBoards").createBoardsRouter());
  app.use("/api/discord-posts", require("./routes/liveBoards").createPostsRouter());
  app.use("/api/loot-drops", require("./routes/lootDrops"));
  app.use("/api/skin-contests", require("./routes/skinContests"));
  app.use("/api/creator-codes", require("./routes/creatorCodes"));
  app.use("/api/nesting-leaderboard", require("./routes/nestingLeaderboard"));
  app.use("/api/pack-check", require("./routes/packCheck").router);
  app.use("/api/viewer-rewards", require("./routes/viewerRewards"));
  app.use("/api/staff-applications", require("./routes/staffApplications"));
  app.use("/api/dino-guides", require("./routes/dinoGuides"));
  app.use("/api/overlay", require("./routes/overlay"));
  // Roadmap 2: inventory, skin rentals, invites and /api/world (each behind its own switch).
  app.use("/api", require("./routes/roadmap2Extras").createRouter());
  app.use("/api/teleport", teleportRouter);
  app.use("/api/private-messages", privateMessagesRouter);
  app.use("/api/auctions", auctionsRouter);
  app.use("/api/bounties", bountiesRouter);
  app.use("/api/heat", heatRouter);
  app.use("/api/points", pointsRouter);
  app.use("/api/server-status", serverStatusRouter);
  app.use("/api/component-status", require("./routes/componentStatus").createRouter());
  const statusIncidents = require("./routes/statusIncidents").createRouters();
  app.use("/api/status-incidents", statusIncidents.publicRouter);
  app.use("/api/admin/status-incidents", statusIncidents.adminRouter);
  app.use("/api/events", eventsRouter);
  app.use("/api/event-templates", require("./routes/eventTemplates").createRouter());
  app.use("/api/event-schedules", require("./routes/eventSchedules").createRouter());
  app.use("/api/event-registrations", require("./routes/eventRegistrations").createRouter());
  app.use("/api/event-teams", require("./routes/eventTeams").createRouter());
  app.use("/api/event-results", require("./routes/eventResults").createRouter());
  app.use("/api/friends", friendsRouter);
  app.use("/api/direct-messages", require("./routes/directMessages"));
  app.use("/api/companion", require("./routes/companion").createCompanionRouter());
  app.use("/api/roadmap", roadmapCommunityRouter);
  app.use("/api/community-guides", communityGuidesRouter);
  app.use("/api/site-updates", siteUpdatesRouter);
  app.use("/api/support-tickets", supportTicketsRouter);
  app.use("/api/group-recruitment", groupRecruitmentRouter);
  app.use("/api/community-activity", communityActivityRouter);
  app.use("/api/groups", groupsRouter);
  app.use("/api/group-headquarters", require("./routes/groupHeadquarters"));
  app.use("/api/group-territory-prestige", require("./routes/groupTerritoryPrestige"));
  app.use("/api/territory-season-plans", require("./routes/territorySeasonPlans"));
  app.use("/api/group-treasury", require("./routes/groupTreasury"));
  app.use("/api/group-diplomacy", require("./routes/groupDiplomacy"));
  if (TERRITORY_WARS_ADMIN_TEST_ENABLED) {
    // Loading the module creates isolated territory_* tables: never load while disabled.
    app.use("/api/territory-wars", require("./routes/territoryWars"));
    // Live map preview mirrors the preview UI, but uses a separate signed-in
    // endpoint so non-admin visitors retain their invite-only TW API access.
    app.use("/api/live-map/territory-overlay", (_req, res, next) => (
      territoryWarsVisible() ? next() : res.status(404).json({ error: "Not found", code: "NOT_FOUND" })
    ));
    app.use("/api/live-map/territory-overlay", require("./routes/territoryOverlay"));
  }
  app.use("/api/admin-restore", adminRestoreRouter);
  app.use("/api/admin-operations", adminOperationsRouter);
  app.use("/api/admin-incidents", adminIncidentsRouter);
  app.use('/api/admin-spectator',require('./routes/adminSpectator'));
  app.use("/api/reports", playerReportsRouter);
  app.use('/api/gallery',require('./routes/gallery'));
  app.use("/api/admin-combat", adminCombatRouter);
  app.use("/api/admin-player-directory", adminPlayerDirectoryRouter);
  app.use("/api/admin-safelog-recovery", adminSafeLogRecoveryRouter);
  app.use("/api/admin-comms", adminCommsRouter);
  app.use("/api/admin-supporters", adminSupportersRouter);
  app.use("/api/admin/finance/support-goal", requireFinanceOwner, subscriberFundingRouters.ownerRouter);
  app.use("/api/admin/finance", requireFinanceOwner, adminFinanceRouter);
  // Owner-only UI; agent uses a separate bearer-authenticated outbound HTTPS channel.
  app.use("/api/admin/server-management", requireFinanceOwner, ownerServerManagementRouter);
  // Bans, strikes and the staff team (#36, #37). Owner always; staff only when CONSOLE_STAFF_ENABLED=1.
  // Roadmap 2 world rules and the full settings editor (#35-#46, #40).
  app.use("/api/console/world", consoleAccess.requireConsole(), require("./routes/consoleWorld"));
  app.use("/api/console", consoleAccess.requireConsole(), require("./routes/consoleTeam"));
  app.use("/api/binarylane-management", binaryLaneManagementRouter);
  app.use("/api/hvs-desktop-readonly", desktopReadOnlyManagementRouter);
  app.use("/api/admin-bodydrop-reset", adminBodyDropResetRouter);
  app.use("/api/mapdata", mapdataRouter);

  app.use("/api/dinostorage", legacyDirectGameApiRetired);
  app.all(["/api/park", "/api/playerdata", "/api/redeem", "/api/parked", "/api/admin"], legacyDirectGameApiRetired);

  // Community sections moved to Discord (Dec 2026). /discord/<name> sends
  // players to the channel; the old pages follow it. COMMUNITY_ON_DISCORD=0
  // restores the old pages.
  app.get("/discord/:name", (req, res, next) => {
    const url = communityDiscord.linkFor(String(req.params.name));
    if (!url) return next();
    res.set("Cache-Control", "no-store");
    return res.redirect(302, url);
  });
  for (const [page, target] of Object.entries(communityDiscord.MOVED_PAGES)) {
    app.get([`/${page}`, `/${page}.html`], (req, res) => {
      if (!communityDiscord.enabled()) {
        return res.sendFile(path.join(__dirname, "..", "public", `${page}.html`));
      }
      res.set("Cache-Control", "no-store");
      return res.redirect(302, `/discord/${target}`);
    });
  }
  const PAGE_ROUTES = ["inventory", "world", "live", "nesting", "apply", "guides", "streamers", "overlay", "legacy", "dashboard", "wallet", "quests", "profile", "mydinos", "bodydrop", "friends", "groups", "marketplace", "livemap", "voice", "leaderboard", "supporter", "events", "help", "rules", "packs", "support", "status", "reports", "merch", "death-recaps", "journeys", "skin-gifts", "skin-trading", "skin-codes", "skin-contests", "codes", "gallery", "bounties", "auctions"];
  // Player companion page (#30): hidden until COMPANION_ENABLED=1.
  app.get("/companion", (req, res, next) => {
    if (process.env.COMPANION_ENABLED !== "1") return next();
    res.sendFile(path.join(__dirname, "..", "public", "companion.html"));
  });
  // Companion download page (linked under More in the menu), shown with the companion.
  app.get("/download", (req, res, next) => {
    if (process.env.COMPANION_ENABLED !== "1") return next();
    res.sendFile(path.join(__dirname, "..", "public", "download.html"));
  });
  // Personal invite links (#48): the page reads the code from the address.
  app.get("/join/:code", (req, res) => {
    if (!/^[A-Za-z0-9]{8}$/.test(String(req.params.code))) return res.redirect(302, "/");
    res.sendFile(path.join(__dirname, "..", "public", "join.html"));
  });
  for (const page of PAGE_ROUTES) {
    app.get(`/${page}`, (req, res) => {
      res.sendFile(path.join(__dirname, "..", "public", `${page}.html`));
    });
  }

  app.get("/owner-login", (_req, res) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
    res.sendFile(path.join(__dirname, "..", "public", "owner-login.html"));
  });

  // Private HTML lives outside public/; direct file paths cannot bypass this check.
  app.get(["/admin/finance", "/admin/finance/"], requireFinanceOwner, (_req, res) => {
    res.sendFile(path.join(__dirname, "pages", "adminFinance.html"));
  });
  app.get(["/admin/server", "/admin/server/"], requireFinanceOwner, (_req, res) => {
    res.sendFile(path.join(__dirname, "pages", "adminServerManagement.html"));
  });
  // Owner console: one place for every admin tool. Same owner-only gate as finance.
  app.get(["/console", "/console/"], consoleAccess.requireConsole(), (_req, res) => {
    res.sendFile(path.join(__dirname, "pages", "console.html"));
  });
  app.get(["/console/bans", "/console/bans/"], consoleAccess.requireConsole("players.view"), (_req, res) => {
    res.sendFile(path.join(__dirname, "pages", "consoleBans.html"));
  });
  app.get(["/console/backups", "/console/backups/"], consoleAccess.requireConsole("backups.manage"), (_req, res) => {
    res.sendFile(path.join(__dirname, "pages", "consoleBackups.html"));
  });
  app.get(["/console/community", "/console/community/"], consoleAccess.requireConsole(), (_req, res) => {
    res.sendFile(path.join(__dirname, "pages", "consoleCommunity.html"));
  });
  app.get(["/console/streamers", "/console/streamers/"], consoleAccess.requireConsole("streamers.manage"), (_req, res) => {
    res.sendFile(path.join(__dirname, "pages", "consoleStreamers.html"));
  });
  app.get(["/console/world", "/console/world/"], consoleAccess.requireConsole(), (_req, res) => {
    res.sendFile(path.join(__dirname, "pages", "consoleWorld.html"));
  });
  app.get(["/console/settings", "/console/settings/"], consoleAccess.requireConsole("settings.all"), (_req, res) => {
    res.sendFile(path.join(__dirname, "pages", "consoleSettings.html"));
  });
  app.get(["/console/staff", "/console/staff/"], consoleAccess.requireConsole(), (_req, res) => {
    res.sendFile(path.join(__dirname, "pages", "consoleStaff.html"));
  });

  const ADMIN_PAGE_ROUTES = {
    admin: "admin.html",
    adminlive: "adminlive.html",
    adminoperations: "adminoperations.html",
    adminincidents: "adminincidents.html",
    adminspectator: "adminspectator.html",
    adminskinmarket: "adminskinmarket.html",
    adminseasons: "adminseasons.html",
    adminstatus: "adminstatus.html",
    adminreports: "adminreports.html",
    admincomms: "admincomms.html",
    adminrestore: "adminrestore.html",
    adminsupporters: "adminsupporters.html",
    adminroadmap: "adminroadmap.html",
    adminrules: "adminrules.html",
    adminupdates: "adminupdates.html",
    adminsupport: "adminsupport.html",
    adminactivity: "adminactivity.html",
  };
  for (const [route, file] of Object.entries(ADMIN_PAGE_ROUTES)) {
    app.get([`/${route}`, `/${route}.html`], requireAdmin, (_req, res) => {
      res.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
      res.sendFile(path.join(__dirname, "..", "public", file));
    });
  }

  if (TERRITORY_WARS_ADMIN_TEST_ENABLED) {
    app.get(["/adminterritorywars", "/adminterritorywars.html"], requireTerritoryAdmin, (_req, res) => {
      res.set("Cache-Control", "no-store, no-cache, must-revalidate, private");
      res.sendFile(path.join(__dirname, "..", "public", "adminterritorywars.html"));
    });
  }

  app.get(["/skins", "/skins.html"], (_req, res) => {
    return res.sendFile(path.join(__dirname, "..", "public", "skins.html"));
  });

  app.get("/mydinos/", (req, res) => {
    res.sendFile(path.join(__dirname, "..", "public", "mydinos.html"));
  });

  app.use("/mydinos", express.static(path.join(__dirname, "..", "mydinos"), { index: false }));
  // Never let edge/browser caches retain an older shared nav with the retired Render link.
  app.get("/partials/nav.html", (_req, res) => {
    res.set("Cache-Control", "no-store, max-age=0, must-revalidate");
    res.set("Pragma", "no-cache");
    res.sendFile(path.join(__dirname, "..", "public", "partials", "nav.html"));
  });
  app.use(express.static(path.join(__dirname, "..", "public")));

  // A GitHub webhook from the old self-hosted deploy still posts here on every
  // push. Render deploys from GitHub directly now, so tell the sender it's gone
  // (GitHub then shows the webhook as failing, a cue to delete it).
  app.all(["/hooks/deploy", "/hooks/deploy/"], (_req, res) => {
    res.status(410).json({ error: "This deploy webhook is retired. Delete it in GitHub repository settings.", code: "WEBHOOK_RETIRED" });
  });

  // Unknown API calls get a real 404 instead of the homepage, so a typo or a
  // retired endpoint fails clearly and scanners probing /api/.env see nothing.
  app.all(/^\/(api|auth)(\/|$)/, (_req, res) => {
    res.status(404).json({ error: "Not found", code: "NOT_FOUND" });
  });
  // Dotfile probes (/.env, /.git/config, /wp/.htaccess) never show a page.
  app.all(/(^|\/)\.(?!well-known(\/|$))[^/]*/, (_req, res) => res.status(404).type("text/plain").send("Not found"));

  app.get("*", (req, res) => {
    res.sendFile(path.join(__dirname, "..", "public", "index.html"));
  });

  return app;
}

function startServer() {
  const app = createApp();
  const server = app.listen(PORT, () => {
    console.log(`Herby Death Squad portal running on port ${PORT}`);
    console.log("[legacy-api] direct game execution paths retired");
    serverStatusService.start();
    const stopReportContextCleanup = require('./services/reportContextCleanup').start();
    server.once('close', stopReportContextCleanup);
    const stopSteamHealth = require('./services/steamProviderHealth').getDefaultService().start();
    server.once('close', stopSteamHealth);
    const stopMarketplaceHealth = require('./services/marketplaceHealth').getDefaultService().start();
    server.once('close', stopMarketplaceHealth);
    const stopRconHealth = require('./services/rconHealth').getDefaultService().start();
    server.once('close', stopRconHealth);
    const stopDiscordHealth = require('./services/discordBridgeHealth').getDefaultService().start();
    server.once('close', stopDiscordHealth);
    const membershipDiscordTimer = require("./services/membershipDiscordQueue").start();
    const subscriberCommunityTimer = require("./services/subscriberCommunity").start();
    server.once("close", () => { if (subscriberCommunityTimer) clearInterval(subscriberCommunityTimer); });
    server.once("close", () => { if (membershipDiscordTimer) clearInterval(membershipDiscordTimer); });
    const subscriberFundingTimer = require("./services/subscriberFunding").getDefaultService().start();
    const banTimer = require("./services/playerBans").start({
      getOnline: () => serverStatusService.getState().players,
      queueKick: require("./services/serverManagement").queueSystemKick,
    });
    server.once("close", () => { if (banTimer) clearInterval(banTimer); });
    const streamerTimer = require("./services/streamers").start({
      credit: (args) => require("./services/automationWebsiteClient").creditStreamerReward(args),
    });
    server.once("close", () => { if (streamerTimer) clearInterval(streamerTimer); });
    const rewardCredit = (args) => require("./services/automationWebsiteClient").creditReward(args);
    const systemAnnounce = (message) => {
      try { require("./services/serverManagement").queueConsoleAction({ action: "announce", params: { message }, system: true }); }
      catch (error) { console.warn("[announce]", error.message); }
    };
    const lootTimer = require("./services/lootDrops").start({ credit: rewardCredit, announce: systemAnnounce,
      queueAction: (job) => require("./services/serverManagement").queueConsoleAction(job) });
    server.once("close", () => { if (lootTimer) clearInterval(lootTimer); });
    const contestTimer = require("./services/skinContests").start({ credit: rewardCredit });
    server.once("close", () => { if (contestTimer) clearInterval(contestTimer); });
    const creatorCodeTimer = require("./services/creatorCodes").start({ credit: rewardCredit });
    server.once("close", () => { if (creatorCodeTimer) clearInterval(creatorCodeTimer); });
    const queueSkipTimer = require("./services/supporterQueueSkip").start({
      queue: (job) => require("./services/serverManagement").queueConsoleAction(job),
    });
    server.once("close", () => { if (queueSkipTimer) clearInterval(queueSkipTimer); });
    const nestingTimer = require("./services/nestingLeaderboard").start({
      client: require("./services/automationWebsiteClient"), credit: rewardCredit,
    });
    server.once("close", () => { if (nestingTimer) clearInterval(nestingTimer); });
    // Roadmap 2 world rules (#35, #38, #39, #42, #43, #45, #46, #48): one shared
    // watcher, started only when at least one of their switches is on.
    const worldSwitches = ["AFK_CHECKS_ENABLED", "CHEAT_FLAGS_ENABLED", "DAMAGE_LOG_ENABLED", "ZONES_ENABLED", "SPECIES_CAPS_ENABLED",
      "SPAWN_CHOICE_ENABLED", "PRIME_GOALS_ENABLED", "ARENA_NIGHTS_ENABLED", "INVITE_REWARDS_ENABLED"];
    const worldTimer = worldSwitches.some((k) => process.env[k] === "1") ? require("./services/worldWatch").start() : null;
    server.once("close", () => { if (worldTimer) clearInterval(worldTimer); });
    const seasonTimer = require("./services/seasons").start({
      queue: (job) => require("./services/serverManagement").queueConsoleAction(job), announce: systemAnnounce,
    });
    server.once("close", () => { if (seasonTimer) clearInterval(seasonTimer); });
    const viewerTimer = require("./services/viewerRewards").start({ credit: rewardCredit });
    server.once("close", () => { if (viewerTimer) clearInterval(viewerTimer); });
    const alertTimer = require("./services/serverAlerts").start({
      getHealth: () => require("./services/serverManagement").heartbeat(),
      getStatus: () => serverStatusService.getState(),
    });
    server.once("close", () => { if (alertTimer) clearInterval(alertTimer); });
    const careTimer = require("./services/serverCare").start({
      getHealth: () => require("./services/serverManagement").heartbeat(),
      getStatus: () => serverStatusService.getState(),
      queue: (job) => require("./services/serverManagement").queueConsoleAction(job),
    });
    server.once("close", () => { if (careTimer) clearInterval(careTimer); });
    const playerHistoryTimer = require("./services/playerHistory").start({ getStatus: () => serverStatusService.getState() });
    server.once("close", () => clearInterval(playerHistoryTimer));
    const heatMapTimer = require("./services/heatMap").start({ getStatus: () => serverStatusService.getState() });
    server.once("close", () => { if (heatMapTimer) clearInterval(heatMapTimer); });
    const bountyGroupTimer = require("./services/bountyGroupSync").start();
    server.once("close", () => { if (bountyGroupTimer) clearInterval(bountyGroupTimer); });
    server.once("close", () => { if (subscriberFundingTimer) clearInterval(subscriberFundingTimer); });
    if (TERRITORY_WARS_ADMIN_TEST_ENABLED) {
      const territoryRouter = require("./routes/territoryWars");
      const runtimeTimer = setInterval(() => {
        try { territoryRouter.tickRuntime(); }
        catch (error) { console.warn("[territory-wars] admin-test runtime warning:", error.message); }
      }, 15_000);
      runtimeTimer.unref?.();
      const victoryTimer = require('./services/territoryVictoryOutbox').start();
      server.once('close', () => { if(victoryTimer) clearInterval(victoryTimer); });
      // Combat ingestion is a separate rollout; do not assume automation has its endpoint.
      if (process.env.TERRITORY_WARS_COMBAT_SYNC_ENABLED === "1") {
        require("./services/territoryCombatSync").start();
      }
      // The Discord feed uses existing website-to-automation credentials.
      // Opt-in: never replay or announce old TW tests during deployment.
      if (process.env.TERRITORY_WARS_DISCORD_FEED_ENABLED === "1") {
        require("./services/territoryDiscordFeed").start();
      }
    }
    startSkinSharePolicySync(syncSkinSharePolicy);
    syncSteamProfiles(db).then((res) => {
      if (res.updated > 0) {
        console.log(`[Steam Profile Sync] Successfully synchronized ${res.updated}/${res.total} Steam user profiles.`);
      }
    }).catch((err) => {
      console.warn("[Steam Profile Sync] Background sync warning:", err.message);
    });
  });
  process.once('SIGTERM', () => {
    app.locals.readiness.drain();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 25000).unref();
  });
  // Each background job registers its own close handler (about a dozen).
  server.setMaxListeners(40);
  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = { createApp, startServer, HOLLOW_VALLEY_HOSTNAME };
