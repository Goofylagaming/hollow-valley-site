const commandBridge = require('./commandBridgeService');

function validateSteamId(value) {
  const steamId = String(value || '').trim();
  if (!/^\d{17}$/.test(steamId)) throw new Error('A valid 17-digit Steam ID is required');
  return steamId;
}

async function runImmediateCommand({ verb, steamId, tokens = [], timeoutMs = 7000 }) {
  const steam = validateSteamId(steamId);
  commandBridge.assertPublisherReady();
  const command = commandBridge.buildCommand(verb, steam, tokens);
  await commandBridge.queueCommand(command);

  const deadline = Date.now() + Math.max(1000, Number(timeoutMs) || 7000);
  do {
    const outcome = await commandBridge.readOutcome(command);
    if (outcome?.state === 'failed') {
      const error = new Error(outcome.message || `${verb} failed`);
      error.code = 'ADMIN_ACTION_COMMAND_FAILED';
      error.requestId = command.id;
      throw error;
    }
    if (outcome?.state === 'confirmed') {
      return { command, outcome };
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((resolve) => setTimeout(resolve, Math.min(250, remaining)));
  } while (true);

  const error = new Error(`${verb} timed out waiting for AdminActions confirmation`);
  error.code = 'ADMIN_ACTION_COMMAND_TIMEOUT';
  error.requestId = command.id;
  throw error;
}

function slayPlayer({ steamId }) {
  return runImmediateCommand({
    verb: 'admin_slay',
    steamId: validateSteamId(steamId),
    tokens: [],
    timeoutMs: 7000,
  });
}

// Player-initiated slay of the player's own dinosaur. Eligibility is checked
// by selfSlayService before this is called.
function selfSlayPlayer({ steamId }) {
  return runImmediateCommand({
    verb: 'self_slay',
    steamId: validateSteamId(steamId),
    tokens: [],
    timeoutMs: 7000,
  });
}

// Move the player's live dinosaur next to another player's. Group membership
// and the Valley Coin charge are handled by teleportService before this runs.
function teleportPlayer({ steamId, targetSteamId }) {
  return runImmediateCommand({
    verb: 'teleport_to',
    steamId: validateSteamId(steamId),
    tokens: [validateSteamId(targetSteamId)],
    timeoutMs: 8000,
  });
}

// Dino Care (#32): full health, a nudge to a clear spot, food and water, or a
// diet top-up, for the player's own dinosaur. Price, cooldown and combat lockout are checked by dinoCareService.
function dinoCarePlayer({ steamId, service, tokens = [] }) {
  if (!['self_heal', 'unstuck', 'self_feed', 'self_diet'].includes(service)) throw new Error('Unknown Dino Care service');
  return runImmediateCommand({ verb: service, steamId: validateSteamId(steamId), tokens, timeoutMs: 8000 });
}

// A private chat line or notification for one player, sent by the game mod
// (never RCON). The text is hex-encoded so it passes the bridge untouched.
function sendPrivateMessage({ steamId, text, style = 'auto' }) {
  const body = String(text || '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim().slice(0, 220);
  if (!body) throw new Error('A message is required');
  if (!['auto', 'chat', 'notify'].includes(style)) throw new Error('Message style must be auto, chat or notify');
  return runImmediateCommand({
    verb: 'private_message',
    steamId: validateSteamId(steamId),
    tokens: [Buffer.from(body, 'utf8').toString('hex'), style],
    timeoutMs: 7000,
  });
}

// Lists the game's chat and notification functions for one connected player.
function probePrivateMessages({ steamId }) {
  return runImmediateCommand({
    verb: 'message_probe',
    steamId: validateSteamId(steamId),
    tokens: [],
    timeoutMs: 10000,
  });
}

module.exports = {
  validateSteamId,
  sendPrivateMessage,
  probePrivateMessages,
  runImmediateCommand,
  slayPlayer,
  selfSlayPlayer,
  teleportPlayer,
  dinoCarePlayer,
};
