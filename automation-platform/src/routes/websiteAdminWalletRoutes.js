const express = require('express');
const { randomUUID } = require('node:crypto');
const { requireWebsiteToken } = require('../middleware/websiteAuth');
const economy = require('../services/economyStore');
const audit = require('../services/auditService');

const router = express.Router();
router.use(requireWebsiteToken);

const REWARD_KINDS = Object.freeze({
  streamer: { kind: 'streamer_reward', reason: 'Streaming Hollow Valley' },
  viewer: { kind: 'viewer_reward', reason: 'Watching a Hollow Valley stream' },
  nesting: { kind: 'nesting_prize', reason: 'Weekly nesting leaderboard prize' },
  loot: { kind: 'loot_drop', reason: 'Map loot drop' },
  arena: { kind: 'arena_prize', reason: 'Arena Night' },
  invite: { kind: 'invite_reward', reason: 'Invite reward: a friend stayed a week' },
  skincontest: { kind: 'skin_contest_prize', reason: 'Skin contest prize' },
  creatorcode: { kind: 'creator_code', reason: 'Creator code' },
});

const MONTHLY_SUPPORTER_BONUS = Object.freeze({
  supporter: 15000,
  guardian: 20000,
  legend: 25000,
});

const SUPPORTER_TIER_LABELS = Object.freeze({
  supporter: 'Valley Member',
  guardian: 'Valley Elite',
  legend: 'Valley Legend',
});

function validateSteamId(value) {
  const steamId = String(value || '').trim();
  if (!/^\d{17}$/.test(steamId)) throw new Error('A valid 17-digit Steam ID is required');
  return steamId;
}

router.post('/daily-login/:action', (req, res) => {
  if (process.env.DAILY_LOGIN_REWARDS_ENABLED !== '1') return res.sendStatus(404);
  const daily = require('../services/dailyLoginWallet');
  const { steamId, tier, day } = req.body || {};
  if (!/^\d{17}$/.test(steamId)) return res.sendStatus(400);
  if (req.params.action === 'diagnostics') {
    const claims=economy.db.prepare(`SELECT reference_id AS day,amount,kind FROM economy_wallet_ledger
      WHERE steam_id=? AND kind IN ('daily_login_reward','daily_login_bonus') ORDER BY reference_id DESC LIMIT 30`).all(steamId);
    return res.json({eligibility:daily.dailyStatus(steamId,tier),claims});
  }
  if (req.params.action === 'status') return res.json(daily.dailyStatus(steamId,tier));
  if (req.params.action === 'claim') return res.json(daily.claimDaily(steamId,tier,day));
  return res.sendStatus(404);
});

router.post('/credit', async (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const amount = Number(req.body?.amount);
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 1000000) {
      return res.status(400).json({ error: 'Credit amount must be a whole number between 1 and 1,000,000.' });
    }

    // Website rewards (#47 streamers, #54 nesting, #51 loot,
    // #57 viewers, #46 arena, #48 invites, skin contests, creator codes) send their own key, so a retried payout is never paid twice.
    const rewardMatch = /^(streamer|viewer|nesting|loot|arena|invite|skincontest|creatorcode):[\w:-]{8,100}$/.exec(String(req.body?.rewardKey || ''));
    const rewardKey = rewardMatch ? String(req.body.rewardKey) : null;
    const reward = rewardMatch ? REWARD_KINDS[rewardMatch[1]] : null;
    const result = await audit.run(
      'wallet',
      'admin_credit',
      { steamId, amount, rewardKey },
      async () => economy.applyWalletTransaction({
        steamId,
        amount,
        kind: reward ? reward.kind : 'admin_credit',
        reason: reward ? reward.reason : 'Admin Valley Coin credit',
        idempotencyKey: rewardKey ? `reward:${rewardKey}` : `admin-credit:${randomUUID()}`,
        referenceType: 'website_admin',
        metadata: { source: 'production-dashboard' },
      }),
      (value) => ({
        steamId,
        amount,
        balance: value.wallet?.balance ?? null,
        duplicate: Boolean(value.duplicate),
      })
    );

    return res.status(201).json({ ok: true, ...result });
  } catch (error) {
    return res.status(400).json({ error: error.message || 'Unable to credit Valley Coin.' });
  }
});

router.post('/supporter-bonus', async (req, res) => {
  try {
    const steamId = validateSteamId(req.body?.steamId);
    const tier = String(req.body?.tier || '').trim().toLowerCase();
    const invoiceId = String(req.body?.invoiceId || '').trim();
    const amount = Number(req.body?.amount);
    const expectedAmount = MONTHLY_SUPPORTER_BONUS[tier];

    if (!expectedAmount) {
      return res.status(400).json({ error: 'Invalid supporter tier.' });
    }
    if (!/^in_[A-Za-z0-9_]+$/.test(invoiceId)) {
      return res.status(400).json({ error: 'A valid Stripe invoice ID is required.' });
    }
    if (!Number.isSafeInteger(amount) || amount !== expectedAmount) {
      return res.status(400).json({
        error: `Monthly bonus for ${SUPPORTER_TIER_LABELS[tier]} must be ${expectedAmount} Valley Coin.`,
      });
    }

    const idempotencyKey = `supporter-monthly:${invoiceId}`;
    const result = await audit.run(
      'wallet',
      'supporter_monthly_bonus',
      { steamId, tier, invoiceId, amount },
      async () => economy.applyWalletTransaction({
        steamId,
        amount,
        kind: 'supporter_monthly_bonus',
        reason: `${SUPPORTER_TIER_LABELS[tier]} monthly subscriber bonus`,
        idempotencyKey,
        referenceType: 'stripe_invoice',
        referenceId: invoiceId,
        metadata: {
          source: 'stripe_subscription',
          rewardType: 'monthly_subscriber_bonus',
          tier,
          tierLabel: SUPPORTER_TIER_LABELS[tier],
        },
      }),
      (value) => ({
        steamId,
        tier,
        invoiceId,
        amount,
        balance: value.wallet?.balance ?? null,
        duplicate: Boolean(value.duplicate),
      })
    );

    return res.status(result.duplicate ? 200 : 201).json({ ok: true, ...result });
  } catch (error) {
    return res.status(400).json({ error: error.message || 'Unable to credit monthly supporter bonus.' });
  }
});

router.post('/arcade/:action', (req,res) => {
  if (process.env.VALLEY_ARCADE_ENABLED !== '1') return res.sendStatus(404);
  const arcade=require('../services/valleyArcade');
  const games=require('../services/valleyArcadeGames');
  const body=req.body || {};
  try {
    switch(req.params.action) {
      case 'settings': return res.json(arcade.settings());
      case 'configure': return res.json(arcade.configure(body.actor,body));
      case 'start': return res.json(games.start(body.steamId,body.game,Date.now(),body.requestKey));
      // Clock, token check and score come from this process. Client timestamps are ignored.
      case 'answer': return res.json(games.answer(body.steamId,body.id,body.choice,Date.now(),body.token));
      case 'signal': return res.json(games.signal(body.steamId,body.id,Date.now()));
      case 'flip': return res.json(games.flip(body.steamId,body.id,body.position,Date.now()));
      case 'leaderboard': {
        const config=arcade.settings();
        if (!config.enabled || config.emergency) return res.sendStatus(404);
        const rows=economy.db.prepare(`SELECT sum(score) AS score FROM arcade_rounds
          WHERE settled_day=? GROUP BY steam_id ORDER BY score DESC LIMIT 10`).all(arcade.dayKey(Date.now()));
        return res.json(rows);
      }
      // steamId in this payload is for the website name lookup. The public route strips it.
      case 'weekly': {
        const config=arcade.settings();
        if (!config.enabled || config.emergency) return res.sendStatus(404);
        return res.json(require('../services/valleyArcadeLeaderboard').weekly(body.steamId, Date.now()));
      }
      // Same read as GET /api/valley-arcade/recent-wins. Client fields are ignored.
      case 'recent-wins': {
        const config=arcade.settings();
        if (!config.enabled || config.emergency) return res.sendStatus(404);
        return res.json(require('../services/valleyArcadeRecentWins').recent(Date.now()));
      }
      default: return res.sendStatus(404);
    }
  } catch { return res.status(409).json({error:'Round or settings unavailable.'}); }
});

router.post('/arcade-rewards/:action', (req,res) => {
  const rewards=require('../services/arcadeRewards');
  if(!rewards.enabled() || process.env.VALLEY_ARCADE_ENABLED!=='1')return res.sendStatus(404);
  const b=req.body||{};
  try {
    switch(req.params.action) {
      case 'state': return res.json(rewards.state(b.steamId));
      case 'daily': return res.json(rewards.daily(b.steamId,b.requestKey));
      case 'open': return res.json(rewards.open(b.steamId,b.requestKey,b.crateId));
      case 'craft': return res.json(rewards.craft(b.steamId,b.requestKey,b.family));
      case 'admin': return res.json(rewards.adminState());
      case 'configure': return res.json(rewards.configure(b.actor,b.config,b.expectedVersion));
      case 'grant': return res.json(rewards.grant(b.actor,b.steamId,b.requestKey,b));
      // Crate shop, supporter crates and earned-crate progress.
      case 'crates': return res.json(require('../services/crateExtrasService').state(b.steamId,{tier:b.tier}));
      case 'crate-buy': return res.json(require('../services/crateExtrasService').buy(b.steamId,b.family,b.requestKey));
      case 'crate-supporter': return res.json(require('../services/crateExtrasService').claimSupporter(b.steamId,b.tier));
      default: return res.sendStatus(404);
    }
  } catch(error) {
    if(Number.isInteger(error.status))return res.status(error.status).json(error.payload||{error:error.message});
    return res.status(409).json({error:error.message});
  }
});


module.exports = router;
