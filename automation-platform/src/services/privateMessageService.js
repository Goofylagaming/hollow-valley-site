'use strict';

// Private in-game messages: a line in one player's chat box (or an on-screen
// notification), sent by the AdminActions game mod through CommandBridge.
// Off unless INGAME_PRIVATE_MESSAGES_ENABLED=true; while off, enqueue() stores
// nothing and nothing is sent.
//
// RCON fallback (opt-in): the current Evrima build has neither of the mod's chat
// functions, so every message fails with "... not found". With
// INGAME_PRIVATE_MESSAGE_RCON_FALLBACK=true (and the RCON direct-message write
// gate open), a message the mod cannot send goes out as an RCON direct message
// instead. After the mod reports that its functions are missing, it is skipped
// for 30 minutes so messages don't wait on a round trip that cannot succeed.
//
// Messages wait in a queue until the player is seen online, are rate-limited
// per player, and expire if the player does not come online in time.

const { randomUUID } = require('node:crypto');

const MAX_TEXT = 220;
const prepared = new WeakSet();

function conn() {
  const handle = require('./economyStore').db;
  if (!prepared.has(handle)) {
    handle.exec(`
      CREATE TABLE IF NOT EXISTS ingame_private_messages (
        id TEXT PRIMARY KEY,
        steam_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        dedupe_key TEXT NOT NULL UNIQUE,
        text TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'sending', 'sent', 'failed', 'expired')),
        attempts INTEGER NOT NULL DEFAULT 0,
        route TEXT,
        error TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        sent_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_ingame_private_messages_pending
        ON ingame_private_messages(status, steam_id, created_at);
    `);
    prepared.add(handle);
  }
  return handle;
}

function enabled(env = process.env) {
  return env.INGAME_PRIVATE_MESSAGES_ENABLED === 'true';
}

function config(env = process.env) {
  const num = (key, fallback, min, max) => {
    const value = Number(env[key]);
    return Number.isFinite(value) ? Math.max(min, Math.min(max, value)) : fallback;
  };
  const style = String(env.INGAME_PRIVATE_MESSAGE_STYLE || 'auto').trim().toLowerCase();
  return {
    style: ['auto', 'chat', 'notify'].includes(style) ? style : 'auto',
    minGapMs: num('INGAME_PRIVATE_MESSAGE_GAP_SECONDS', 45, 5, 3600) * 1000,
    dailyLimit: num('INGAME_PRIVATE_MESSAGE_DAILY_LIMIT', 12, 1, 100),
    perRun: num('INGAME_PRIVATE_MESSAGE_PER_RUN', 8, 1, 50),
    ttlMs: num('INGAME_PRIVATE_MESSAGE_TTL_HOURS', 6, 0.1, 72) * 3600000,
  };
}

function cleanText(text) {
  return String(text || '').replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
}

function toHex(text) {
  return Buffer.from(text, 'utf8').toString('hex');
}

// Queue a message. dedupeKey makes repeats harmless (the same quest completion
// never messages twice). Returns { queued } and never throws for a bad input
// coming from game activity; callers treat messages as best-effort.
function enqueue({ steamId, kind = 'notice', text, dedupeKey, ttlMs, now = Date.now(), env = process.env } = {}) {
  if (!enabled(env)) return { queued: false, reason: 'disabled' };
  const steam = String(steamId || '');
  if (!/^\d{17}$/.test(steam)) return { queued: false, reason: 'invalid_steam' };
  const body = cleanText(text);
  if (!body) return { queued: false, reason: 'empty' };
  const key = String(dedupeKey || `${kind}:${steam}:${randomUUID()}`).slice(0, 200);
  const ttl = Number.isFinite(ttlMs) && ttlMs > 0 ? ttlMs : config(env).ttlMs;
  const result = conn().prepare(`
    INSERT OR IGNORE INTO ingame_private_messages (id, steam_id, kind, dedupe_key, text, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), steam, String(kind).slice(0, 40), key, body, new Date(now).toISOString(), new Date(now + ttl).toISOString());
  return { queued: result.changes > 0, duplicate: result.changes === 0 };
}

function sentToday(steamId, now) {
  const since = new Date(now - 24 * 3600000).toISOString();
  return Number(conn().prepare(`
    SELECT COUNT(*) AS n FROM ingame_private_messages WHERE steam_id = ? AND status = 'sent' AND sent_at >= ?
  `).get(steamId, since).n);
}

function lastSentMs(steamId) {
  const row = conn().prepare(`
    SELECT sent_at FROM ingame_private_messages WHERE steam_id = ? AND status = 'sent' ORDER BY sent_at DESC LIMIT 1
  `).get(steamId);
  return row ? Date.parse(row.sent_at) : 0;
}

function isOfflineError(error) {
  return /not connected|offline|Server not ready/i.test(String(error?.message || ''));
}

let delivering = false;
let modMissingUntil = 0;
const MOD_MISSING_BACKOFF_MS = 30 * 60 * 1000;

function rconFallbackEnabled(env = process.env) {
  return env.INGAME_PRIVATE_MESSAGE_RCON_FALLBACK === 'true';
}

function isModMissingError(error) {
  return /\bnot found\b/i.test(String(error?.message || '')) && !isOfflineError(error);
}

// Send through the game mod; when the mod has no chat function, fall back to
// an RCON direct message if that is switched on. Exported for tests.
async function sendWithFallback({ steamId, text, style }, {
  env = process.env,
  now = Date.now(),
  mod = (args) => require('./adminActionsService').sendPrivateMessage(args),
  rcon = require('./rconControlService'),
} = {}) {
  const canFallback = rconFallbackEnabled(env) && rcon.writeEnabled('directMessage') && rcon.getState().configured;
  if (!canFallback || now >= modMissingUntil) {
    try {
      const result = await mod({ steamId, text, style });
      modMissingUntil = 0;
      return result;
    } catch (error) {
      if (!canFallback || !isModMissingError(error)) throw error;
      modMissingUntil = now + MOD_MISSING_BACKOFF_MS;
    }
  }
  const result = await rcon.execute('directMessage', { steamId, message: text });
  if (result?.confirmed === false) throw new Error('RCON direct message was not confirmed');
  return { outcome: { message: 'sent via rcon' } };
}

function resetFallbackForTest() { modMissingUntil = 0; }

// Send what is due for the players who are online now. One message per player
// per run, oldest first. A player who has gone offline keeps their message
// until it expires; any other failure is retried twice, then given up.
async function deliver(onlineSteamIds = [], {
  now = Date.now(),
  env = process.env,
  send = (args) => sendWithFallback(args, { env, now }),
} = {}) {
  if (!enabled(env) || delivering) return { sent: 0, skipped: true };
  delivering = true;
  const db = conn();
  const cfg = config(env);
  let sent = 0;
  try {
    db.prepare(`UPDATE ingame_private_messages SET status = 'expired' WHERE status = 'pending' AND expires_at <= ?`)
      .run(new Date(now).toISOString());
    const online = [...new Set(onlineSteamIds.map(String).filter((id) => /^\d{17}$/.test(id)))];
    for (const steamId of online) {
      if (sent >= cfg.perRun) break;
      if (now - lastSentMs(steamId) < cfg.minGapMs) continue;
      if (sentToday(steamId, now) >= cfg.dailyLimit) continue;
      const message = db.prepare(`
        SELECT * FROM ingame_private_messages WHERE steam_id = ? AND status = 'pending'
        ORDER BY created_at LIMIT 1
      `).get(steamId);
      if (!message) continue;
      // Claim it first so two runs never send the same message.
      const claimed = db.prepare(`UPDATE ingame_private_messages SET status = 'sending', attempts = attempts + 1 WHERE id = ? AND status = 'pending'`).run(message.id);
      if (claimed.changes === 0) continue;
      try {
        const result = await send({ steamId, text: message.text, style: cfg.style });
        const route = String(result?.outcome?.message || '').replace(/^sent via /, '').slice(0, 60) || null;
        db.prepare(`UPDATE ingame_private_messages SET status = 'sent', route = ?, error = NULL, sent_at = ? WHERE id = ?`)
          .run(route, new Date(now).toISOString(), message.id);
        sent += 1;
      } catch (error) {
        const giveUp = !isOfflineError(error) && Number(message.attempts) + 1 >= 3;
        db.prepare(`UPDATE ingame_private_messages SET status = ?, error = ? WHERE id = ?`)
          .run(giveUp ? 'failed' : 'pending', String(error?.message || 'send failed').slice(0, 200), message.id);
        if (giveUp) console.warn(`[private-messages] gave up on a message for ${steamId}: ${error?.message}`);
      }
    }
  } finally {
    delivering = false;
  }
  return { sent, skipped: false };
}

// Called with each fresh presence snapshot.
function onPresence(players = []) {
  if (!enabled()) return;
  const ids = players.map((p) => p?.steamId || p?.steam_id).filter(Boolean);
  void deliver(ids).catch((error) => console.warn('[private-messages] delivery failed:', error.message));
}

function staffState({ limit = 30 } = {}) {
  const db = conn();
  return {
    enabled: enabled(),
    config: config(),
    rconFallback: rconFallbackEnabled(),
    counts: Object.fromEntries(db.prepare(`SELECT status, COUNT(*) AS n FROM ingame_private_messages GROUP BY status`).all().map((r) => [r.status, Number(r.n)])),
    recent: db.prepare(`
      SELECT steam_id, kind, text, status, route, error, created_at, sent_at FROM ingame_private_messages
      ORDER BY created_at DESC LIMIT ?
    `).all(Math.max(1, Math.min(100, Number(limit) || 30))),
  };
}

module.exports = { enabled, config, cleanText, toHex, enqueue, deliver, onPresence, staffState, sendWithFallback, resetFallbackForTest, MAX_TEXT };
