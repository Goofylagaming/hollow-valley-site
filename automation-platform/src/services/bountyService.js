'use strict';

// Bounties: a Valley Coin price on a player's head, paid to whoever records
// the next kill of that player.
//
// Three sources add to one open bounty per target:
// - player: a player puts up their own Valley Coin. It is held while the
//   bounty is open and refunded if the bounty expires unclaimed.
// - staff:  staff add new Valley Coin, for events or rule-breakers.
// - auto:   a player on a kill streak (BOUNTY_AUTO_STREAK kills without dying,
//           default 5) gets an automatic bounty that grows with each further
//           kill, up to BOUNTY_AUTO_MAX.
//
// A recorded kill of the target by another player pays the whole bounty to
// the killer. Deaths with no killer never pay out. Off unless BOUNTIES_ENABLED.
//
// Friendly kills never pay and never grow a kill streak: the killer and target
// share a website group (synced by the website), or the killer already killed
// the same target within BOUNTY_REPEAT_HOURS (default 6). The bounty stays open
// for someone else.

const { randomUUID } = require('node:crypto');
const store = require('./economyStore');
const audit = require('./auditService');

const db = store.db;

db.exec(`
  CREATE TABLE IF NOT EXISTS bounties (
    id TEXT PRIMARY KEY,
    target_steam_id TEXT NOT NULL,
    target_name TEXT,
    status TEXT NOT NULL CHECK(status IN ('open', 'claimed', 'expired', 'cancelled')),
    total INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    claimed_by_steam_id TEXT,
    claimed_by_name TEXT,
    claimed_event_id TEXT,
    resolved_at TEXT
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_bounties_open_target ON bounties(target_steam_id) WHERE status = 'open';
  CREATE INDEX IF NOT EXISTS idx_bounties_status ON bounties(status, expires_at);

  CREATE TABLE IF NOT EXISTS bounty_contributions (
    id TEXT PRIMARY KEY,
    bounty_id TEXT NOT NULL,
    source TEXT NOT NULL CHECK(source IN ('player', 'staff', 'auto')),
    contributor_steam_id TEXT,
    amount INTEGER NOT NULL CHECK(amount > 0),
    note TEXT,
    status TEXT NOT NULL CHECK(status IN ('held', 'paid', 'refunded', 'void')),
    idempotency_key TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_bounty_contrib_bounty ON bounty_contributions(bounty_id);
  CREATE INDEX IF NOT EXISTS idx_bounty_contrib_player ON bounty_contributions(contributor_steam_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS bounty_group_members (
    steam_id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL,
    synced_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_bounty_group_members_group ON bounty_group_members(group_id);

  CREATE TABLE IF NOT EXISTS bounty_streaks (
    steam_id TEXT PRIMARY KEY,
    kills INTEGER NOT NULL DEFAULT 0,
    last_event_id TEXT,
    updated_at TEXT NOT NULL
  );
`);

function flag(value) {
  return /^(1|true|yes)$/i.test(String(value || '').trim());
}

function integer(value, fallback, { min = 0, max = 100000000 } = {}) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

function config(env = process.env) {
  return {
    enabled: flag(env.BOUNTIES_ENABLED),
    minPlayerAmount: integer(env.BOUNTY_MIN_AMOUNT, 100, { min: 1 }),
    maxPlayerAmount: integer(env.BOUNTY_MAX_AMOUNT, 50000, { min: 1 }),
    expiryHours: integer(env.BOUNTY_EXPIRY_HOURS, 72, { min: 1, max: 24 * 60 }),
    autoStreak: integer(env.BOUNTY_AUTO_STREAK, 5, { min: 0, max: 1000 }),
    autoBase: integer(env.BOUNTY_AUTO_BASE, 500, { min: 0 }),
    autoStep: integer(env.BOUNTY_AUTO_STEP, 100, { min: 0 }),
    autoMax: integer(env.BOUNTY_AUTO_MAX, 3000, { min: 0 }),
    repeatHours: integer(env.BOUNTY_REPEAT_HOURS, 6, { min: 0, max: 24 * 14 }),
  };
}

function fail(status, code, message, extra = {}) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  error.payload = { error: message, code, ...extra };
  return error;
}

function validateSteamId(value, label = 'Steam ID') {
  const id = String(value || '').trim();
  if (!/^\d{17}$/.test(id)) throw fail(400, 'INVALID_STEAM_ID', `A valid 17-digit ${label} is required`);
  return id;
}

function validateKey(value) {
  const key = String(value || '').trim();
  if (!/^[A-Za-z0-9:_-]{8,160}$/.test(key)) throw fail(400, 'INVALID_KEY', 'A request key is required');
  return key;
}

function iso(ms) {
  return new Date(ms).toISOString();
}

function record(action, details) {
  try { audit.succeed(audit.begin('player_action', action, details)); } catch {}
}

function atomic(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = fn();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

// A wallet change inside an already-open transaction.
function walletDelta({ steamId, amount, kind, reason, key, bountyId, metadata = {} }) {
  if (db.prepare('SELECT 1 FROM economy_wallet_ledger WHERE idempotency_key = ?').get(key)) return false;
  store.ensureWallet(steamId);
  const wallet = db.prepare('SELECT balance FROM economy_wallets WHERE steam_id = ?').get(steamId);
  const next = Number(wallet.balance) + amount;
  if (next < 0) throw fail(402, 'INSUFFICIENT_FUNDS', 'You do not have enough Valley Coin for that bounty.');
  db.prepare("UPDATE economy_wallets SET balance = ?, updated_at = datetime('now') WHERE steam_id = ?").run(next, steamId);
  db.prepare(`
    INSERT INTO economy_wallet_ledger
      (id, steam_id, amount, kind, reason, idempotency_key, reference_type, reference_id, metadata_json)
    VALUES (?, ?, ?, ?, ?, ?, 'bounty', ?, ?)
  `).run(randomUUID(), steamId, amount, kind, reason, key, bountyId, JSON.stringify(metadata));
  return true;
}

function playerName(steamId) {
  try {
    const row = db.prepare('SELECT display_name FROM combat_players WHERE steam_id = ?').get(steamId);
    return row?.display_name || null;
  } catch {
    return null;
  }
}

function openBounty(targetSteamId) {
  return db.prepare("SELECT * FROM bounties WHERE target_steam_id = ? AND status = 'open'").get(targetSteamId) || null;
}

// Adds to the target's open bounty, creating it if needed. Must run inside a
// transaction. Each contribution pushes the expiry out to a full window.
function addContribution({ targetSteamId, targetName, source, contributorSteamId = null, amount, note = null, key, now, cfg }) {
  const existingKey = db.prepare('SELECT * FROM bounty_contributions WHERE idempotency_key = ?').get(key);
  if (existingKey) return { duplicate: true, bounty: db.prepare('SELECT * FROM bounties WHERE id = ?').get(existingKey.bounty_id) };
  let bounty = openBounty(targetSteamId);
  const expiresAt = iso(now + cfg.expiryHours * 3600 * 1000);
  if (!bounty) {
    const id = randomUUID();
    db.prepare(`
      INSERT INTO bounties (id, target_steam_id, target_name, status, total, created_at, expires_at)
      VALUES (?, ?, ?, 'open', 0, ?, ?)
    `).run(id, targetSteamId, targetName || playerName(targetSteamId), iso(now), expiresAt);
    bounty = db.prepare('SELECT * FROM bounties WHERE id = ?').get(id);
  }
  db.prepare(`
    INSERT INTO bounty_contributions (id, bounty_id, source, contributor_steam_id, amount, note, status, idempotency_key, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 'held', ?, ?)
  `).run(randomUUID(), bounty.id, source, contributorSteamId, amount, note, key, iso(now));
  db.prepare(`
    UPDATE bounties SET total = total + ?, expires_at = CASE WHEN expires_at > ? THEN expires_at ELSE ? END,
      target_name = COALESCE(target_name, ?)
    WHERE id = ?
  `).run(amount, expiresAt, expiresAt, targetName || null, bounty.id);
  return { duplicate: false, bounty: db.prepare('SELECT * FROM bounties WHERE id = ?').get(bounty.id) };
}

function publicBounty(row, { viewerSteamId = null } = {}) {
  if (!row) return null;
  const parts = db.prepare(`
    SELECT source, SUM(amount) AS amount, COUNT(*) AS count FROM bounty_contributions
    WHERE bounty_id = ? GROUP BY source
  `).all(row.id);
  const by = Object.fromEntries(parts.map((p) => [p.source, { amount: Number(p.amount), count: Number(p.count) }]));
  const yours = viewerSteamId ? Number(db.prepare(`
    SELECT COALESCE(SUM(amount), 0) AS amount FROM bounty_contributions
    WHERE bounty_id = ? AND contributor_steam_id = ? AND source = 'player'
  `).get(row.id, viewerSteamId).amount) : 0;
  return {
    id: row.id,
    target: { steamId: row.target_steam_id, name: row.target_name || 'Unknown player' },
    status: row.status,
    total: Number(row.total),
    sources: {
      player: by.player || { amount: 0, count: 0 },
      staff: by.staff || { amount: 0, count: 0 },
      auto: by.auto || { amount: 0, count: 0 },
    },
    yourContribution: yours,
    isYou: Boolean(viewerSteamId && viewerSteamId === row.target_steam_id),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    claimedBy: row.claimed_by_steam_id ? { steamId: row.claimed_by_steam_id, name: row.claimed_by_name || 'Unknown player' } : null,
    resolvedAt: row.resolved_at,
  };
}

function state(viewerSteamId = null, { env = process.env } = {}) {
  const cfg = config(env);
  const viewer = viewerSteamId ? validateSteamId(viewerSteamId) : null;
  const streak = viewer ? db.prepare('SELECT kills FROM bounty_streaks WHERE steam_id = ?').get(viewer) : null;
  return {
    enabled: cfg.enabled,
    minAmount: cfg.minPlayerAmount,
    maxAmount: cfg.maxPlayerAmount,
    expiryHours: cfg.expiryHours,
    autoStreak: cfg.autoStreak,
    autoBase: cfg.autoBase,
    autoStep: cfg.autoStep,
    autoMax: cfg.autoMax,
    balance: viewer ? Number(store.getWallet(viewer, { limit: 1 }).balance || 0) : null,
    yourStreak: streak ? Number(streak.kills) : 0,
    yourBounty: viewer ? publicBounty(openBounty(viewer), { viewerSteamId: viewer }) : null,
  };
}

function board({ viewerSteamId = null, limit = 100 } = {}) {
  const viewer = viewerSteamId ? validateSteamId(viewerSteamId) : null;
  const open = db.prepare("SELECT * FROM bounties WHERE status = 'open' ORDER BY total DESC, created_at ASC LIMIT ?")
    .all(Math.max(1, Math.min(200, Number(limit) || 100)))
    .map((row) => publicBounty(row, { viewerSteamId: viewer }));
  const recent = db.prepare("SELECT * FROM bounties WHERE status = 'claimed' ORDER BY resolved_at DESC LIMIT 20")
    .all().map((row) => publicBounty(row, { viewerSteamId: viewer }));
  return { open, recent };
}

function assertEnabled(env) {
  if (!config(env).enabled) throw fail(403, 'BOUNTIES_DISABLED', 'Bounties are not available right now.');
}

function placeBounty({ placerSteamId, targetSteamId, amount, idempotencyKey, now = Date.now(), env = process.env }) {
  assertEnabled(env);
  const cfg = config(env);
  const placer = validateSteamId(placerSteamId);
  const target = validateSteamId(targetSteamId, 'target Steam ID');
  const key = validateKey(idempotencyKey);
  if (placer === target) throw fail(400, 'BOUNTY_SELF', 'You cannot put a bounty on yourself.');
  const value = Number(amount);
  if (!Number.isSafeInteger(value) || value < cfg.minPlayerAmount || value > cfg.maxPlayerAmount) {
    throw fail(400, 'INVALID_AMOUNT', `A bounty must be between ${cfg.minPlayerAmount.toLocaleString()} and ${cfg.maxPlayerAmount.toLocaleString()} Valley Coin.`);
  }
  if (!playerName(target)) {
    throw fail(404, 'TARGET_UNKNOWN', 'That player has no recorded kills or deaths on the server yet.');
  }
  const result = atomic(() => {
    const added = addContribution({
      targetSteamId: target, source: 'player', contributorSteamId: placer, amount: value, key: `bounty-place:${key}`, now, cfg,
    });
    if (!added.duplicate) {
      walletDelta({
        steamId: placer, amount: -value, kind: 'bounty_hold',
        reason: `Bounty placed on ${added.bounty.target_name || 'a player'}`,
        key: `bounty-place:${key}`, bountyId: added.bounty.id, metadata: { target },
      });
    }
    return added;
  });
  record('bounty_place', { bountyId: result.bounty.id, placer, target, amount: value });
  return { ok: true, duplicate: result.duplicate, bounty: publicBounty(result.bounty, { viewerSteamId: placer }) };
}

function staffBounty({ staffSteamId, targetSteamId, amount, note = '', idempotencyKey, now = Date.now(), env = process.env }) {
  assertEnabled(env);
  const cfg = config(env);
  const staff = validateSteamId(staffSteamId);
  const target = validateSteamId(targetSteamId, 'target Steam ID');
  const key = validateKey(idempotencyKey);
  const value = Number(amount);
  if (!Number.isSafeInteger(value) || value <= 0 || value > 1000000) {
    throw fail(400, 'INVALID_AMOUNT', 'A staff bounty must be a positive whole number of Valley Coin up to 1,000,000.');
  }
  const result = atomic(() => addContribution({
    targetSteamId: target, source: 'staff', contributorSteamId: staff, amount: value,
    note: String(note || '').slice(0, 200) || null, key: `bounty-staff:${key}`, now, cfg,
  }));
  record('bounty_staff', { bountyId: result.bounty.id, staff, target, amount: value, note });
  return { ok: true, duplicate: result.duplicate, bounty: publicBounty(result.bounty) };
}

// Staff cancel: player contributions are refunded, staff and automatic ones vanish.
function cancelBounty({ bountyId, staffSteamId, env = process.env }) {
  assertEnabled(env);
  validateSteamId(staffSteamId);
  const row = db.prepare('SELECT * FROM bounties WHERE id = ?').get(String(bountyId || ''));
  if (!row) throw fail(404, 'BOUNTY_NOT_FOUND', 'Bounty not found.');
  if (row.status !== 'open') throw fail(409, 'BOUNTY_CLOSED', 'That bounty is already closed.');
  atomic(() => closeUnclaimed(row, 'cancelled'));
  record('bounty_cancel', { bountyId: row.id, staffSteamId });
  return { ok: true, bounty: publicBounty(db.prepare('SELECT * FROM bounties WHERE id = ?').get(row.id)) };
}

function closeUnclaimed(row, status) {
  const held = db.prepare("SELECT * FROM bounty_contributions WHERE bounty_id = ? AND status = 'held'").all(row.id);
  for (const part of held) {
    if (part.source === 'player' && part.contributor_steam_id) {
      walletDelta({
        steamId: part.contributor_steam_id, amount: Number(part.amount), kind: 'bounty_refund',
        reason: `Bounty on ${row.target_name || 'a player'} ${status === 'expired' ? 'expired unclaimed' : 'was cancelled'}`,
        key: `bounty-refund:${part.id}`, bountyId: row.id,
      });
      db.prepare("UPDATE bounty_contributions SET status = 'refunded' WHERE id = ?").run(part.id);
    } else {
      db.prepare("UPDATE bounty_contributions SET status = 'void' WHERE id = ?").run(part.id);
    }
  }
  db.prepare("UPDATE bounties SET status = ?, resolved_at = datetime('now') WHERE id = ?").run(status, row.id);
}

function expireDue({ now = Date.now(), env = process.env } = {}) {
  if (!config(env).enabled) return { skipped: true, expired: 0 };
  const due = db.prepare("SELECT * FROM bounties WHERE status = 'open' AND expires_at <= ? LIMIT 100").all(iso(now));
  for (const row of due) atomic(() => closeUnclaimed(row, 'expired'));
  return { skipped: false, expired: due.length };
}

// The website owns groups and sends the full membership list. Replaces the
// previous list in one transaction.
function syncGroups(members, { now = Date.now() } = {}) {
  if (!Array.isArray(members) || members.length > 20000) throw fail(400, 'INVALID_GROUPS', 'members must be an array');
  const rows = [];
  const seen = new Set();
  for (const member of members) {
    const steamId = String(member?.steamId || '');
    const groupId = String(member?.groupId ?? '').trim();
    if (!/^\d{17}$/.test(steamId) || !groupId || groupId.length > 64 || seen.has(steamId)) continue;
    seen.add(steamId);
    rows.push([steamId, groupId]);
  }
  atomic(() => {
    db.prepare('DELETE FROM bounty_group_members').run();
    const insert = db.prepare('INSERT INTO bounty_group_members (steam_id, group_id, synced_at) VALUES (?, ?, ?)');
    for (const [steamId, groupId] of rows) insert.run(steamId, groupId, iso(now));
  });
  return { ok: true, members: rows.length };
}

// Why a kill does not count for bounties, or null if it does.
function friendlyKill(killer, victim, eventId, now, cfg) {
  const groups = db.prepare('SELECT steam_id, group_id FROM bounty_group_members WHERE steam_id IN (?, ?)').all(killer, victim);
  if (groups.length === 2 && groups[0].group_id === groups[1].group_id) return 'same-group';
  if (cfg.repeatHours > 0) {
    try {
      const earlier = db.prepare(`
        SELECT 1 FROM combat_events
        WHERE killer_steam_id = ? AND victim_steam_id = ? AND id <> ? AND occurred_at >= ? AND occurred_at < ?
        LIMIT 1
      `).get(killer, victim, eventId, iso(now - cfg.repeatHours * 3600 * 1000), iso(now - 1000));
      if (earlier) return 'repeat-kill';
    } catch {}
  }
  return null;
}

// Called for every newly recorded combat event. Pays any bounty on the victim
// and updates kill streaks. Never throws into the combat feed.
function recordKill(event, { now = Date.now(), env = process.env } = {}) {
  const cfg = config(env);
  if (!cfg.enabled || !event) return { skipped: true };
  const victim = String(event.victim_steam_id || event.victimSteamId || '');
  const killer = String(event.killer_steam_id || event.killerSteamId || '');
  const eventId = String(event.id || '');
  if (!/^\d{17}$/.test(victim) || !eventId) return { skipped: true };
  const validKiller = /^\d{17}$/.test(killer) && killer !== victim;
  const killerName = event.killer_name || event.killerName || null;
  const victimName = event.victim_name || event.victimName || null;
  const result = { claimed: null, autoBounty: null, friendly: null };
  const eventAt = Date.parse(event.occurred_at || event.occurredAt || '');
  const friendly = validKiller ? friendlyKill(killer, victim, eventId, Number.isFinite(eventAt) ? eventAt : now, cfg) : null;
  result.friendly = friendly;

  atomic(() => {
    // Streaks: the victim's resets; the killer's grows.
    const at = iso(now);
    db.prepare(`
      INSERT INTO bounty_streaks (steam_id, kills, last_event_id, updated_at) VALUES (?, 0, ?, ?)
      ON CONFLICT(steam_id) DO UPDATE SET kills = 0, last_event_id = excluded.last_event_id, updated_at = excluded.updated_at
    `).run(victim, eventId, at);

    const bounty = openBounty(victim);
    if (bounty && validKiller && !friendly && db.prepare('SELECT 1 FROM bounties WHERE claimed_event_id = ?').get(eventId) == null) {
      walletDelta({
        steamId: killer, amount: Number(bounty.total), kind: 'bounty_reward',
        reason: `Bounty claimed on ${bounty.target_name || victimName || 'a player'}`,
        key: `bounty-claim:${bounty.id}`, bountyId: bounty.id, metadata: { eventId, victim },
      });
      db.prepare("UPDATE bounty_contributions SET status = 'paid' WHERE bounty_id = ? AND status = 'held'").run(bounty.id);
      db.prepare(`
        UPDATE bounties SET status = 'claimed', claimed_by_steam_id = ?, claimed_by_name = ?, claimed_event_id = ?, resolved_at = ?
        WHERE id = ?
      `).run(killer, killerName, eventId, at, bounty.id);
      result.claimed = { bountyId: bounty.id, killer, victim, amount: Number(bounty.total) };
    }

    if (!validKiller || friendly) return;
    const row = db.prepare('SELECT kills, last_event_id FROM bounty_streaks WHERE steam_id = ?').get(killer);
    if (row?.last_event_id === eventId) return;
    const kills = Number(row?.kills || 0) + 1;
    db.prepare(`
      INSERT INTO bounty_streaks (steam_id, kills, last_event_id, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(steam_id) DO UPDATE SET kills = excluded.kills, last_event_id = excluded.last_event_id, updated_at = excluded.updated_at
    `).run(killer, kills, eventId, at);

    if (cfg.autoStreak > 0 && kills >= cfg.autoStreak && cfg.autoMax > 0) {
      const amount = kills === cfg.autoStreak ? cfg.autoBase : cfg.autoStep;
      const open = openBounty(killer);
      const autoSoFar = open ? Number(db.prepare(`
        SELECT COALESCE(SUM(amount), 0) AS amount FROM bounty_contributions WHERE bounty_id = ? AND source = 'auto'
      `).get(open.id).amount) : 0;
      const add = Math.min(amount, cfg.autoMax - autoSoFar);
      if (add > 0) {
        const added = addContribution({
          targetSteamId: killer, targetName: killerName, source: 'auto', amount: add,
          note: `${kills}-kill streak`, key: `bounty-auto:${eventId}`, now, cfg,
        });
        result.autoBounty = { bountyId: added.bounty.id, target: killer, streak: kills, added: add, total: Number(added.bounty.total) };
      }
    }
  });

  if (result.claimed) record('bounty_claim', result.claimed);
  if (friendly && openBounty(victim)) record('bounty_friendly_kill', { killer, victim, eventId, reason: friendly });
  if (result.autoBounty) record('bounty_auto', result.autoBounty);
  return result;
}

// Players a bounty can be placed on: anyone with a recorded kill or death.
function searchTargets(query, { limit = 20 } = {}) {
  const text = String(query || '').trim();
  if (text.length < 2) return [];
  const steamMatch = /^\d{17}$/.test(text);
  let rows = [];
  try {
    rows = steamMatch
      ? db.prepare('SELECT steam_id, display_name FROM combat_players WHERE steam_id = ?').all(text)
      : db.prepare(`
          SELECT steam_id, display_name FROM combat_players
          WHERE display_name LIKE ? ESCAPE '\\' COLLATE NOCASE
          ORDER BY updated_at DESC LIMIT ?
        `).all(`%${text.replace(/[\\%_]/g, (c) => '\\' + c)}%`, Math.max(1, Math.min(50, Number(limit) || 20)));
  } catch {
    rows = [];
  }
  return rows.map((row) => ({
    steamId: row.steam_id,
    name: row.display_name,
    openBounty: Number(openBounty(row.steam_id)?.total || 0),
  }));
}

function listForStaff({ limit = 100 } = {}) {
  return db.prepare(`
    SELECT * FROM bounties ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END, created_at DESC LIMIT ?
  `).all(Math.max(1, Math.min(300, Number(limit) || 100))).map((row) => ({
    ...publicBounty(row),
    contributions: db.prepare(`
      SELECT source, contributor_steam_id AS contributorSteamId, amount, note, status, created_at AS createdAt
      FROM bounty_contributions WHERE bounty_id = ? ORDER BY created_at
    `).all(row.id),
  }));
}

function startBountyExpirer() {
  const intervalMs = Math.max(10000, Number(process.env.BOUNTY_EXPIRE_INTERVAL_MS || 60000));
  const timer = setInterval(() => {
    try { expireDue(); } catch (error) { console.warn('[bounty-expire]', error.message); }
  }, intervalMs);
  timer.unref?.();
  return timer;
}

module.exports = {
  config,
  state,
  board,
  placeBounty,
  staffBounty,
  cancelBounty,
  expireDue,
  recordKill,
  syncGroups,
  listForStaff,
  searchTargets,
  startBountyExpirer,
  _test: { db },
};
