require('dotenv').config();

const path = require('node:path');
const express = require('express');
const { getPublicStatus, getServerSnapshot, integrationConfig, classifyRconError } = require('./services/statusService');
const fileBridge = require('./adapters/fileBridge');
const store = require('./services/automationStore');
const { getMigrationReadiness } = require('./services/migrationReadinessService');
const { requireAdminToken } = require('./middleware/adminAuth');
const audit = require('./services/auditService');
const backupService = require('./services/backupService');
const combatBootstrapReset = require('./services/combatBootstrapResetService');
const adminRoutes = require('./routes/adminRoutes');
const combatAdminRoutes = require('./routes/combatAdminRoutes');
const playerDirectoryAdminRoutes = require('./routes/playerDirectoryAdminRoutes');
const eventAdminRoutes = require('./routes/eventAdminRoutes');
const safeLogRecoveryRoutes = require('./routes/safeLogRecoveryRoutes');
const dinoStorageRequestAdminRoutes = require('./routes/dinoStorageRequestAdminRoutes');
const websiteRoutes = require('./routes/websiteRoutes');
const websiteCombatRoutes = require('./routes/websiteCombatRoutes');
const websiteTerritoryFeedRoutes = require('./routes/websiteTerritoryFeedRoutes');
const websiteAdminWalletRoutes = require('./routes/websiteAdminWalletRoutes');
const valleyArcadeRecentWinsRoutes = require('./routes/valleyArcadeRecentWinsRoutes');
const websiteDailyLoginRoutes = require('./routes/websiteDailyLoginRoutes');
const skinSharePolicyRoutes = require('./routes/skinSharePolicyRoutes');
const herbyBotRoutes = require('./routes/herbyBotRoutes');
const progressUpdateRoutes = require('./routes/progressUpdateRoutes');
const bodyDropRoutes = require('./routes/bodyDropRoutes');
const dinoStorageRoutes = require('./routes/dinoStorageRoutes');
const combatRoutes = require('./routes/combatRoutes');
const presenceFeedRoutes = require('./routes/presenceFeedRoutes');
const chatFeedRoutes = require('./routes/chatFeedRoutes');
const binaryLaneCommandBridgeRoutes = require('./routes/binaryLaneCommandBridgeRoutes');
const commandBridge = require('./services/commandBridgeService');
const { startBodyDropReconciler } = require('./services/bodyDropService');
const { startDinoStorageReconciler, recoverInterruptedDinoStorage } = require('./services/dinoStorageService');
const { startDinoStorageStaleSweeper } = require('./services/dinoStorageRequestRecoveryService');
const { startDinoMarketplaceReconciler } = require('./services/dinoMarketplaceService');
const { seedOfficialCatalog } = require('./services/officialMarketplaceCatalogService');
const { startOfficialMarketplaceFulfillment } = require('./services/officialMarketplaceFulfillmentService');
const { startDiscordAutomation } = require('./services/discordAutomationService');
const { startScheduler } = require('./services/schedulerService');
const { startSafeLogRestartWarnings } = require('./services/safeLogRestartWarningService');
const { startRestartCountdown } = require('./services/restartCountdownService');
const { startServerMonitor } = require('./services/serverMonitorService');
const playerPresence = require('./services/playerPresenceService');
const serverHealthHistory = require('./services/serverHealthHistoryService');

const app = express();
const readiness = require('./services/readiness').installReadiness(
  app, () => store.getState('health:persistence-probe', null), 'hollow-valley-automation');
const port = Number(process.env.PORT || 3100);
const publicDir = path.join(__dirname, '..', 'public');

function buildStorageHealth() {
  const dbPath = String(store.dbPath || '').trim();
  const databasePersistent = Boolean(dbPath) &&
    dbPath !== ':memory:' &&
    !path.resolve(dbPath).includes(`${path.sep}tmp${path.sep}`);

  let probe = store.getState('health:persistence-probe', null);
  if (!probe?.value?.initializedAt) {
    probe = store.setState('health:persistence-probe', {
      initializedAt: new Date().toISOString(),
    });
  }

  return {
    databasePersistent,
    initializedAt: probe?.value?.initializedAt || null,
  };
}

const storageHealth = buildStorageHealth();

async function runStartupReadOnlyDiagnostics() {
  const integrations = integrationConfig();

  if (!integrations.rcon) {
    console.log('[startup-check] rcon configured=false');
  } else {
    const server = await getServerSnapshot({ force: true });
    console.log(
      `[startup-check] rcon configured=true online=${server.online} players=${server.players.length} error=${Boolean(server.error)} errorType=${classifyRconError(server.error)}`
    );
  }

  if (commandBridge.getTransport() === 'http_pull') {
    console.log(`[startup-check] commandBridge transport=http_pull configured=${commandBridge.transportConfigured()}`);
  }

  try {
    fileBridge.getConfig();
  } catch {
    console.log('[startup-check] ftp configured=false');
    return;
  }

  try {
    const entries = await fileBridge.withClient((client) => client.list(fileBridge.getUe4ssRemotePath()));
    console.log(`[startup-check] ftp configured=true connected=true ue4ssEntries=${entries.length}`);
  } catch (error) {
    console.log(
      `[startup-check] ftp configured=true connected=false errorCode=${String(error?.code || error?.name || 'unknown')}`
    );
  }
}

app.disable('x-powered-by');
app.use('/herby-admin', (req,res,next) => process.env.HERBY_ADMIN_RELAY_ENABLED === 'true'
  ? require('./services/herbyBotAdminRelay').relay.front(req,res)
  : require('./routes/herbyBotAdminProxy')(req,res,next));
app.use('/api/herbybot/admin-relay', require('./middleware/herbyBotAuth').requireHerbyBotToken,
  express.json({limit:'400kb'}), require('./services/herbyBotAdminRelay').relay.router);
app.use(express.json({ limit: '64kb' }));
app.use(express.static(publicDir, { extensions: ['html'] }));

app.get('/health', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({
    ok: true,
    service: 'hollow-valley-automation-platform',
    time: new Date().toISOString(),
    storage: storageHealth,
  });
});

app.get(['/status', '/api/status'], async (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    res.json(await getPublicStatus({ force: req.query.force === '1' }));
  } catch (error) {
    console.error('[automation-status]', error);
    res.status(503).json({
      ok: false,
      service: 'hollow-valley-automation-platform',
      time: new Date().toISOString(),
      error: 'Status service unavailable',
    });
  }
});

app.get('/api/admin/presence/analytics', requireAdminToken, (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    const hours = Math.max(1, Math.min(24 * 31, Number(req.query.hours) || 24));
    res.json({ analytics: playerPresence.getPresenceAnalytics({ hours }) });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to calculate player presence analytics.' });
  }
});

app.get('/api/admin/server-health/analytics', requireAdminToken, (req, res) => {
  try {
    res.set('Cache-Control', 'no-store');
    const hours = Math.max(1, Math.min(24 * 31, Number(req.query.hours) || 24));
    res.json({ analytics: serverHealthHistory.getHealthAnalytics({ hours }) });
  } catch (error) {
    res.status(400).json({ error: error.message || 'Unable to calculate server health analytics.' });
  }
});

app.get('/api/admin/migration-readiness', requireAdminToken, (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ readiness: getMigrationReadiness() });
});

app.get('/api/admin/backups', requireAdminToken, (_req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ backups: backupService.getBackupState() });
});

app.post('/api/admin/backups', requireAdminToken, async (_req, res) => {
  try {
    const result = await audit.run('backup', 'create_snapshot', {},
      async () => backupService.createBackup(),
      (value) => ({ fileName: value.fileName || null, size: value.size || 0, retained: value.retained || 0 }));
    res.status(result.skipped ? 202 : 201).json({ ok: true, backup: result });
  } catch (error) {
    res.status(503).json({ error: error.message || 'Automation backup failed.' });
  }
});

app.use('/api/admin/safelog-recovery', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, safeLogRecoveryRoutes);

app.use('/api/admin/events', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, eventAdminRoutes);

app.use('/api/admin/combat', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, combatAdminRoutes);

app.use('/api/admin/player-directory', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, playerDirectoryAdminRoutes);

app.use('/api/admin/dinostorage-requests', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, dinoStorageRequestAdminRoutes);

app.use('/api/admin', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, adminRoutes);

app.use('/api/website/legacy', require('./routes/valleyLegacyRoutes'));
app.use('/api/website/territory-results', require('./routes/websiteTerritoryResultRoutes'));
app.use('/api/website/territory-combat', require('./routes/websiteTerritoryCombatRoutes'));
app.use('/api/website/territory-holder-rewards', require('./routes/websiteTerritoryRewardRoutes'));
app.use('/api/website/territory-season-archives', require('./routes/websiteTerritorySeasonRoutes'));
app.use('/api/website/title-evidence', require('./routes/websiteTitleEvidenceRoutes'));
app.use('/api/admin/achievement-reviews', require('./routes/achievementReviewRoutes'));
app.use('/api/website/group-treasury', require('./routes/websiteGroupTreasuryRoutes'));
app.use('/api/website/season-track', require('./routes/websiteSeasonTrackRoutes'));
require('./services/seasonTrackService').start();
app.use('/api/admin/incident-marketplace', require('./routes/incidentMarketplaceAdminRoutes').createIncidentMarketplaceRouter({db:require('./services/economyStore').db}));
app.use('/api/admin/incident-operations', require('./routes/incidentOperationsAdminRoutes').createIncidentOperationsRouter({readContext:input=>store.readIncidentOperations(input)}));
app.use('/api/admin/spectator', require('./routes/adminSpectatorRoutes').createAdminSpectatorRouter({read:input=>store.readAdminSpectator(input)}));
app.use('/api/admin/skin-market', require('./routes/skinMarketModerationRoutes').createSkinMarketModerationRouter());
app.use('/api/admin/challenge-attendance', require('./routes/challengeAttendanceAdminRoutes'));

app.use('/api/website/admin-wallet', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, websiteAdminWalletRoutes);

app.use('/api/valley-arcade', (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
}, valleyArcadeRecentWinsRoutes);

app.use('/api/website/daily-login', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, websiteDailyLoginRoutes);

app.use('/api/website/skin-share-policy', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, skinSharePolicyRoutes);

app.use('/api/website/membership-storage', require('./routes/membershipStorageRoutes'));

app.use('/api/website', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, websiteCombatRoutes);

app.use('/api/website', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, require('./routes/websiteSelfSlayRoutes'));

app.use('/api/website', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, require('./routes/websiteTeleportRoutes'));

app.use('/api/website', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, require('./routes/websiteDinoCareRoutes'));

app.use('/api/website', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, require('./routes/websiteAuctionRoutes'));

app.use('/api/website', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, require('./routes/websiteBountyRoutes'));

app.use('/api/website', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, require('./routes/websiteHeatRoutes'));

app.use('/api/website', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, require('./routes/websitePointsRoutes'));

app.use('/api/website', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, require('./routes/websitePrivateMessageRoutes'));

app.use('/api/website', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, require('./routes/websiteSupporterPerksRoutes'));

app.use('/api/website', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, require('./routes/websiteRoadmap2bRoutes'));

app.use('/api/website/territory-wars', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, websiteTerritoryFeedRoutes);

app.use('/api/website', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, websiteRoutes);

app.use('/api/progress-updates', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, progressUpdateRoutes);

app.use('/api/herbybot', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, herbyBotRoutes);

app.use('/api/bodydrop', bodyDropRoutes);
app.use('/api/dinostorage', dinoStorageRoutes);
app.use('/api/combat', combatRoutes);
app.use('/api/presence-feed', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, presenceFeedRoutes);
app.use('/api/chat-feed', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, chatFeedRoutes);

app.use('/api/command-bridge', (_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
}, binaryLaneCommandBridgeRoutes);

app.get('*', (_req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

if (require.main === module) {
  seedOfficialCatalog();
  try {
    const combatReset = combatBootstrapReset.runConfiguredCombatResets();
    if (combatReset.configured) {
      console.log(`[combat-bootstrap-reset] batch=${combatReset.batch} reset=${combatReset.reset} skipped=${combatReset.skipped}`);
    }
  } catch (error) {
    console.error('[combat-bootstrap-reset]', error.message);
  }
  const recoveredDinoStorage = recoverInterruptedDinoStorage();
  if (recoveredDinoStorage) {
    console.warn(`[dinostorage-recover] marked ${recoveredDinoStorage} interrupted request(s) unknown; none were replayed`);
  }
  const backgroundTimers = [];
  backgroundTimers.push(startBodyDropReconciler());
  backgroundTimers.push(startDinoStorageReconciler());
  backgroundTimers.push(require('./services/dinoScrapService').startScrapReconciler());
  backgroundTimers.push(require('./services/teleportService').startUnknownReconciler());
  backgroundTimers.push(require('./services/dinoCareService').startUnknownReconciler());
  backgroundTimers.push(startDinoStorageStaleSweeper());
  backgroundTimers.push(startDinoMarketplaceReconciler());
  backgroundTimers.push(require('./services/dinoGiftService').startGiftReconciler());
  backgroundTimers.push(require('./services/dinoSwapService').startSwapReconciler());
  backgroundTimers.push(require('./services/auctionService').startAuctionSettler());
  backgroundTimers.push(require('./services/bountyService').startBountyExpirer());
  backgroundTimers.push(require('./services/heatService').startHeatSweeper());
  backgroundTimers.push(require('./services/worldEventsService').start());
  backgroundTimers.push(startOfficialMarketplaceFulfillment());
  backgroundTimers.push(require('./services/arcadeDinoDelivery').start());
  backgroundTimers.push(startDiscordAutomation());
  backgroundTimers.push(startScheduler());
  backgroundTimers.push(startSafeLogRestartWarnings());
  backgroundTimers.push(startRestartCountdown());
  backgroundTimers.push(startServerMonitor());
  backgroundTimers.push(playerPresence.startPlayerPresence());
  backgroundTimers.push(serverHealthHistory.startServerHealthHistory());
  backgroundTimers.push(backupService.startBackups());
  backgroundTimers.push(require("./services/valleyLegacyService").start());
  backgroundTimers.push(require('./services/skinRentalService').start());
  const server = app.listen(port, () => {
    console.log(`Hollow Valley automation platform listening on port ${port}`);
    console.log(`[storage] persistent=${storageHealth.databasePersistent} initializedAt=${storageHealth.initializedAt}`);
    runStartupReadOnlyDiagnostics().catch(() => {
      console.log('[startup-check] diagnostics failed');
    });
  });
  process.once('SIGTERM', () => {
    readiness.drain();
    for (const timer of backgroundTimers) if (timer) clearInterval(timer);
    server.close();
    // Allow in-flight background work to settle within the disk-service drain window.
    setTimeout(() => process.exit(0), 25000);
  });
}

module.exports = { app };
