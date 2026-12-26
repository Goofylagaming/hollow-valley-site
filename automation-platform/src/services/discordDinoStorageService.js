'use strict';

// Park and redeem from Discord. HerbyBot sends the Discord ID of whoever used
// the command, and only the Steam account linked to it on the website is ever
// touched. Uses the same storage requests, pending checks and capacity as the
// website. Off unless DISCORD_DINO_STORAGE_ENABLED=true.

const audit = require('./auditService');
const dinoScrap = require('./dinoScrapService');
const dinoStorage = require('./dinoStorageService');
const progression = require('./progressionService');
const statusService = require('./statusService');
const store = require('./automationStore');

const DEPS = {
  steamIdForDiscord: progression.steamIdForDiscord,
  listStoredDinos: dinoStorage.listStoredDinos,
  requestAction: dinoStorage.requestDinoStorageAction,
  reconcileScraps: dinoScrap.reconcilePendingScraps,
  assertNotBeingScrapped: dinoScrap.assertNotBeingScrapped,
  snapshot: statusService.getServerSnapshot,
  getRequest: store.getRequest,
};
const SETTLED = new Set(['accepted', 'failed']);

function enabled(env = process.env) {
  return /^(1|true|yes)$/i.test(String(env.DISCORD_DINO_STORAGE_ENABLED || '').trim());
}
function fail(status, code, message) {
  return Object.assign(new Error(message), { status, code });
}
function linkedSteam(discordId, env, deps) {
  if (!enabled(env)) throw fail(403, 'DISCORD_DINOS_OFF', 'Dino Storage from Discord is switched off right now. Use the website instead.');
  if (!/^\d{15,22}$/.test(String(discordId || ''))) throw fail(400, 'BAD_DISCORD_ID', 'A valid Discord user ID is required.');
  const steamId = deps.steamIdForDiscord(String(discordId));
  if (!steamId) throw fail(404, 'ACCOUNT_NOT_LINKED', 'Your Discord account is not linked to Hollow Valley yet. Sign in on the website and link Discord first.');
  return steamId;
}
function percent(growth) {
  const n = Number(growth);
  if (growth == null || !Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, Math.round(n <= 1.5 ? n * 100 : n)));
}
const dinoView = (d) => ({ species: d.species || 'Unknown', gender: d.gender || null, growth: percent(d.growth), prime: d.isPrime === true });

async function liveDino(steamId, deps) {
  const snapshot = await deps.snapshot();
  if (!snapshot?.online) return { online: false, dino: null };
  const mine = (snapshot.characters || []).find((c) => String(c.steamId) === steamId);
  return { online: true, dino: mine ? dinoView(mine) : null };
}

async function overview(discordId, { env = process.env, deps: over = {} } = {}) {
  const deps = { ...DEPS, ...over };
  const steamId = linkedSteam(discordId, env, deps);
  const [stored, live] = await Promise.all([
    deps.listStoredDinos(steamId),
    liveDino(steamId, deps).catch(() => ({ online: false, dino: null })),
  ]);
  return { serverOnline: live.online, active: live.dino, dinos: stored.map((d) => ({ slot: d.slot, ...dinoView(d) })) };
}

function requestView(request) {
  return { id: request.id, status: request.status, settled: SETTLED.has(request.status), message: request.message || null };
}

async function act({ discordId, action, slot, nonce } = {}, { env = process.env, deps: over = {} } = {}) {
  const deps = { ...DEPS, ...over };
  const steamId = linkedSteam(discordId, env, deps);
  if (!['park', 'redeem'].includes(action)) throw fail(400, 'BAD_ACTION', 'Choose park or redeem.');
  if (!/^\d{8,32}$/.test(String(nonce || ''))) throw fail(400, 'BAD_NONCE', 'A valid Discord interaction ID is required.');
  let target;
  if (action === 'park') {
    const live = await liveDino(steamId, deps);
    if (!live.online) throw fail(409, 'SERVER_OFFLINE', 'The game server is offline or restarting.');
    if (!live.dino) throw fail(409, 'NOT_IN_GAME', 'You need to be in game with a live dinosaur to park it.');
    target = `dino-discord-${nonce}`;
  } else {
    target = String(slot || '').trim();
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(target)) throw fail(400, 'BAD_SLOT', 'Choose one of your stored dinosaurs.');
    await deps.reconcileScraps({ steamId }).catch(() => null);
    deps.assertNotBeingScrapped(steamId, target);
    const owned = (await deps.listStoredDinos(steamId)).some((d) => d.slot === target);
    if (!owned) throw fail(404, 'DINO_NOT_FOUND', 'That dinosaur is no longer in your storage.');
  }
  const request = await audit.run('herbybot', `dinostorage_${action}`, { slot: target },
    () => deps.requestAction({ action: action === 'park' ? 'store' : 'redeem', steamId, slot: target }),
    (value) => ({ requestId: value.id, status: value.status }));
  return requestView(request);
}

function requestStatus(discordId, requestId, { env = process.env, deps: over = {} } = {}) {
  const deps = { ...DEPS, ...over };
  const steamId = linkedSteam(discordId, env, deps);
  const request = deps.getRequest(String(requestId || '').trim());
  if (!request || request.kind !== 'dinostorage' || String(request.steam_id) !== steamId) throw fail(404, 'REQUEST_NOT_FOUND', 'Request not found.');
  return requestView(request);
}

module.exports = { enabled, overview, act, requestStatus };
