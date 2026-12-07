'use strict';

// Fast voice position feed. A small poller on the game VPS reads RCON
// getplayerdata about once a second and posts only Steam IDs and X/Y/Z here.
// Positions stay in memory. They drive voice gains, and the overlay minimap
// (/api/overlay/state) returns a player's own position and, only when both
// opted in, their group members'. Nothing else returns them. A sample older
// than the feed max age is ignored, so both fall back to the slower snapshot.

const STEAM_ID = /^\d{17}$/;
const MAX_PLAYERS = 500;
const DEFAULT_FEED_MAX_AGE_MS = 4000;

let latest = null;

function feedMaxAgeMs(env = process.env) {
  const value = Number(String(env.VOICE_FEED_MAX_AGE_MS ?? '').trim());
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_FEED_MAX_AGE_MS;
}

function finite(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

// Returns null when the body is acceptable, else a short reason code.
function ingest(body, { nowMs = Date.now() } = {}) {
  if (!body || typeof body !== 'object' || !Array.isArray(body.players)) return 'BAD_BODY';
  if (body.players.length > MAX_PLAYERS) return 'TOO_MANY_PLAYERS';
  const players = new Map();
  const duplicates = new Set();
  for (const entry of body.players) {
    const id = entry && entry.steamId != null ? String(entry.steamId) : '';
    if (!STEAM_ID.test(id) || !finite(entry.x) || !finite(entry.y) || !finite(entry.z)) continue;
    if (players.has(id) || duplicates.has(id)) {
      players.delete(id);
      duplicates.add(id);
      continue;
    }
    players.set(id, { x: entry.x, y: entry.y, z: entry.z });
  }
  // Receive time, not the VPS clock, so clock skew cannot keep a sample alive.
  latest = { receivedAtMs: nowMs, players };
  return null;
}

// A server-status-shaped state for voiceProximity, or null when the feed is
// missing or older than maxAgeMs.
function freshState({ nowMs = Date.now(), maxAgeMs = DEFAULT_FEED_MAX_AGE_MS } = {}) {
  if (!latest || nowMs - latest.receivedAtMs > maxAgeMs || latest.receivedAtMs > nowMs + 1000) return null;
  const characters = [];
  for (const [steamId, location] of latest.players) characters.push({ steamId, location: { ...location } });
  return {
    online: true,
    stale: false,
    lastError: null,
    serverOnline: true,
    rconOnline: true,
    characters,
    voiceSampledAt: new Date(latest.receivedAtMs).toISOString(),
    voiceSource: 'fast-feed',
  };
}

function reset() {
  latest = null;
}

module.exports = { ingest, freshState, feedMaxAgeMs, reset, DEFAULT_FEED_MAX_AGE_MS };
