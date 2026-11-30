"use strict";

const STEAM_ID = /^\d{17}$/;
const DISCORD_ID = /^\d{15,22}$/;
const SOURCES = new Set(["rcon", "external-presence", "rcon-fallback"]);

function cleanText(value, max) {
  return String(value ?? "")
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .trim()
    .slice(0, max);
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function isoOrNull(value) {
  const text = String(value ?? "").trim();
  const ms = Date.parse(text);
  if (!text || !Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

function growthPercent(value) {
  const growth = finiteOrNull(value);
  if (growth === null) return null;
  return Math.round(growth * (growth <= 1.5 ? 100 : 1));
}

function steamIdOf(entry) {
  const steamId = String(entry?.steamId ?? entry?.SteamId ?? entry?.PlayerID ?? entry?.playerId ?? "").trim();
  return STEAM_ID.test(steamId) ? steamId : null;
}

function forbiddenKey(key) {
  return /^(location|position|coordinates|coord|latitude|longitude|lat|lng|long|x|y|z|health|stamina|hunger|thirst|mutations|discordid|discord_id)$/i.test(String(key));
}

function scrub(value) {
  if (Array.isArray(value)) return value.map(scrub);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    if (forbiddenKey(key)) continue;
    out[key] = scrub(child);
  }
  return out;
}

function indexCharacters(snapshot) {
  const bySteam = new Map();
  for (const entry of Array.isArray(snapshot?.characters) ? snapshot.characters : []) {
    const steamId = steamIdOf(entry);
    if (!steamId) continue;
    bySteam.set(steamId, entry);
  }
  return bySteam;
}

function connectedPlayers(snapshot) {
  if (!snapshot?.online) return [];
  const bySteam = new Map();
  const characters = indexCharacters(snapshot);

  for (const entry of Array.isArray(snapshot?.players) ? snapshot.players : []) {
    const steamId = steamIdOf(entry);
    if (!steamId) continue;
    bySteam.set(steamId, {
      steamId,
      name: cleanText(entry?.name || entry?.Name, 80) || "Unknown player",
    });
  }

  for (const [steamId, entry] of characters) {
    const existing = bySteam.get(steamId) || { steamId, name: "Unknown player" };
    const name = cleanText(entry?.name || entry?.Name, 80);
    bySteam.set(steamId, {
      steamId,
      name: name || existing.name,
      species: cleanText(entry?.species || entry?.Class || entry?.class, 120) || null,
      growth: finiteOrNull(entry?.growth ?? entry?.Growth),
      isPrime: entry?.isPrime === true || entry?.PrimeElder === true ||
        String(entry?.PrimeElder || "").toLowerCase() === "true",
    });
  }

  return [...bySteam.values()].sort((a, b) =>
    String(a.name).localeCompare(String(b.name)) || a.steamId.localeCompare(b.steamId)
  );
}

function indexSessions(sessions) {
  const bySteam = new Map();
  for (const row of Array.isArray(sessions) ? sessions : []) {
    const steamId = steamIdOf(row) || (STEAM_ID.test(String(row?.steam_id || "").trim()) ? String(row.steam_id).trim() : null);
    if (!steamId) continue;
    const ended = row?.ended_at ?? row?.endedAt ?? null;
    if (ended) continue;
    const candidate = {
      startedAt: isoOrNull(row?.started_at ?? row?.startedAt),
      lastSeenAt: isoOrNull(row?.last_seen_at ?? row?.lastSeenAt),
    };
    if (!candidate.startedAt && !candidate.lastSeenAt) continue;
    const existing = bySteam.get(steamId);
    const candidateSeen = Date.parse(candidate.lastSeenAt || candidate.startedAt || 0);
    const existingSeen = existing ? Date.parse(existing.lastSeenAt || existing.startedAt || 0) : -1;
    if (!existing || candidateSeen >= existingSeen) bySteam.set(steamId, candidate);
  }
  return bySteam;
}

function indexAccounts(accounts) {
  const bySteam = new Map();
  for (const row of Array.isArray(accounts) ? accounts : []) {
    const steamId = steamIdOf(row) || (STEAM_ID.test(String(row?.steam_id || "").trim()) ? String(row.steam_id).trim() : null);
    if (!steamId) continue;
    const discordId = String(row?.discordId ?? row?.discord_id ?? "").trim();
    bySteam.set(steamId, {
      website: true,
      discord: DISCORD_ID.test(discordId),
      username: cleanText(row?.username, 80) || null,
    });
  }
  return bySteam;
}

function trackedMinutes(startedAt, lastSeenAt) {
  const start = Date.parse(startedAt || "");
  const end = Date.parse(lastSeenAt || "");
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return Math.round((end - start) / 60000);
}

function attentionFor(account) {
  if (!account) return null;
  if (!account.website) return "No Hollow Valley account";
  if (!account.discord) return "Discord not linked";
  return null;
}

function buildLivePlayersView({
  snapshot = {},
  sessions = [],
  accounts = [],
  presenceAvailable = true,
  presenceEnabled = true,
  accountsAvailable = true,
} = {}) {
  const sessionBySteam = presenceAvailable ? indexSessions(sessions) : new Map();
  const accountBySteam = accountsAvailable ? indexAccounts(accounts) : new Map();
  const players = connectedPlayers(snapshot).map((player) => {
    const session = sessionBySteam.get(player.steamId) || null;
    const account = accountsAvailable
      ? (accountBySteam.get(player.steamId) || { website: false, discord: false, username: null })
      : null;
    const growth = finiteOrNull(player.growth);
    return {
      steamId: player.steamId,
      name: player.name,
      species: player.species || null,
      growth,
      growthPercent: growthPercent(growth),
      isPrime: player.isPrime === true,
      account,
      session: session ? {
        startedAt: session.startedAt,
        lastSeenAt: session.lastSeenAt,
        trackedMinutes: trackedMinutes(session.startedAt, session.lastSeenAt),
        open: true,
      } : null,
      attention: accountsAvailable ? attentionFor(account) : null,
    };
  });

  const maxPlayers = finiteOrNull(snapshot?.maxPlayers);
  return scrub({
    readOnly: true,
    commandsEnabled: false,
    server: {
      online: Boolean(snapshot?.online),
      configured: snapshot?.configured !== false,
      checkedAt: isoOrNull(snapshot?.checkedAt || snapshot?.lastChecked),
      source: SOURCES.has(snapshot?.source) ? snapshot.source : null,
      delayed: snapshot?.stale === true || snapshot?.source === "rcon-fallback",
      playerCount: players.length,
      maxPlayers: maxPlayers === null ? null : Math.max(0, Math.round(maxPlayers)),
    },
    presence: {
      available: presenceAvailable === true,
      enabled: presenceAvailable === true && presenceEnabled !== false,
    },
    accounts: { available: accountsAvailable === true },
    players,
  });
}

function loadWebsiteAccounts(db, steamIds) {
  const ids = [...new Set((steamIds || []).map((id) => String(id || "").trim()).filter((id) => STEAM_ID.test(id)))].slice(0, 300);
  if (!ids.length) return [];
  const placeholders = ids.map(() => "?").join(",");
  return db.prepare(
    `SELECT steam_id AS steamId, username, discord_id AS discordId
     FROM users WHERE steam_id IN (${placeholders})`
  ).all(...ids);
}

module.exports = {
  growthPercent,
  buildLivePlayersView,
  loadWebsiteAccounts,
  scrub,
};
