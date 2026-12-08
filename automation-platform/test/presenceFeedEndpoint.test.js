const test = require('node:test');
const assert = require('node:assert/strict');

process.env.AUTOMATION_DB_PATH = ':memory:';
process.env.PRESENCE_FEED_TOKEN = 'presence-feed-test-secret-1234567890';
process.env.HOLLOW_VALLEY_API_TOKEN = 'presence-website-test-secret';
process.env.MAX_PLAYERS = '100';
process.env.PLAYER_PRESENCE_ENABLED = 'false';
process.env.WALLET_PLAYTIME_REWARDS_ENABLED = 'false';
process.env.SUPPORTER_COIN_BONUSES_ENABLED = 'false';

const { app } = require('../src/index');
const playerPresence = require('../src/services/playerPresenceService');

function listen() {
  return new Promise((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function close(server) {
  return new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
}

function post(base, body, token = process.env.PRESENCE_FEED_TOKEN) {
  return fetch(`${base}/api/presence-feed/snapshot`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

test('BinaryLane presence feed is private, validated, deduplicated and reconciles sessions', async (t) => {
  const server = await listen();
  t.after(() => close(server));

  const address = server.address();
  const base = `http://127.0.0.1:${address.port}`;
  const steamId = '76561198000000091';
  // Keep both progress samples inside the same Brisbane calendar day. This
  // suite can run around 00:00 QLD, when using Date.now()-120s used to put the
  // samples on yesterday while the quest-status read correctly used today.
  const wallNowMs = Date.now();
  const brisbaneDay = (value) => new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Brisbane', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(value));
  let startMs = wallNowMs - 60000;
  if (brisbaneDay(startMs) !== brisbaneDay(wallNowMs)) startMs = wallNowMs;

  assert.equal(playerPresence.pollingEnabled(), false);
  assert.equal(playerPresence.enabled(), true);

  const first = {
    sampleId: 'binarylane-test-0001',
    sampledAt: new Date(startMs).toISOString(),
    players: [{
      PlayerID: steamId,
      Name: 'Goofy',
      Gender: 'Male',
      Class: 'Tyrannosaurus',
      Growth: 0.33,
      Health: 1,
      Stamina: 0.84,
      Hunger: 0.66,
      Thirst: 0.69,
      PrimeElder: false,
      Mutations: ['Efficient Digestion', 'Gastronomic Regeneration'],
      Location: { X: -169860.983, Y: -54752.917, Z: 20379.301 },
    }],
  };

  const denied = await post(base, first, '');
  assert.equal(denied.status, 401);

  const invalid = await post(base, {
    ...first,
    sampleId: 'binarylane-test-invalid',
    players: [{ PlayerID: '123', Name: 'Bad', Class: 'Tyrannosaurus' }],
  });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).code, 'PRESENCE_SAMPLE_INVALID');

  const accepted = await post(base, first);
  assert.equal(accepted.status, 201);
  const acceptedBody = await accepted.json();
  assert.equal(acceptedBody.ok, true);
  assert.equal(acceptedBody.duplicate, false);
  assert.equal(acceptedBody.stale, false);
  assert.equal(acceptedBody.opened, 1);
  assert.equal(acceptedBody.online, 1);
  assert.equal(acceptedBody.rewards.skipped, true);

  const snapshotResponse = await fetch(`${base}/api/website/server-snapshot`, {
    headers: { Authorization: 'Bearer presence-website-test-secret' },
  });
  assert.equal(snapshotResponse.status, 200);
  const snapshot = await snapshotResponse.json();
  assert.equal(snapshot.online, true);
  assert.equal(snapshot.players.length, 1);
  assert.equal(snapshot.characters.length, 1);
  assert.equal(snapshot.characters[0].steamId, steamId);
  assert.equal(snapshot.characters[0].gender, 'Male');
  assert.equal(snapshot.characters[0].growth, 0.33);
  assert.equal(snapshot.characters[0].stamina, 0.84);
  assert.equal(snapshot.characters[0].isPrime, false);
  assert.deepEqual(snapshot.characters[0].mutations, ['Efficient Digestion', 'Gastronomic Regeneration']);
  assert.deepEqual(snapshot.characters[0].location, {
    x: -169860.983,
    y: -54752.917,
    z: 20379.301,
  });
  assert.equal(snapshot.maxPlayers, 100);

  const duplicate = await post(base, first);
  assert.equal(duplicate.status, 200);
  const duplicateBody = await duplicate.json();
  assert.equal(duplicateBody.duplicate, true);

  const conflict = await post(base, {
    ...first,
    players: [{ PlayerID: steamId, Name: 'Goofy', Class: 'Triceratops' }],
  });
  assert.equal(conflict.status, 409);
  assert.equal((await conflict.json()).code, 'PRESENCE_SAMPLE_CONFLICT');

  const next = await post(base, {
    ...first,
    sampleId: 'binarylane-test-progress',
    sampledAt: new Date(startMs + 60000).toISOString(),
  });
  assert.equal(next.status, 201);
  const nextBody = await next.json();
  assert.equal(nextBody.rewards.trackedPlayers, 1);
  assert.equal(nextBody.rewards.reason, 'disabled');
  const questResponse = await fetch(`${base}/api/website/quests/${steamId}`, {
    headers: { Authorization: `Bearer ${process.env.HOLLOW_VALLEY_API_TOKEN}` },
  });
  assert.equal(questResponse.status, 200);
  assert.match(questResponse.headers.get('cache-control'), /no-store/);
  const questBody = await questResponse.json();
  assert.equal(questBody.trackingEnabled, true);
  assert.equal(questBody.quests.find((quest) => quest.id === 'daily-total-3h').progressSeconds, 60);

  const leave = await post(base, {
    sampleId: 'binarylane-test-0002',
    sampledAt: new Date(startMs + 120000).toISOString(),
    players: [],
  });
  assert.equal(leave.status, 201);
  const leaveBody = await leave.json();
  assert.equal(leaveBody.closed, 1);
  assert.equal(leaveBody.online, 0);

  const sessions = playerPresence.listSessions({ steamId, limit: 10 });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].steam_id, steamId);
  assert.ok(sessions[0].ended_at);
});

test('presence feed accepts PowerShell round-trip timestamps with 7 fractional digits', async (t) => {
  const server = await listen();
  t.after(() => close(server));
  const base = `http://127.0.0.1:${server.address().port}`;
  const iso = new Date(Date.now() - 5000).toISOString();
  const sampledAt = iso.replace(/Z$/, '4567Z'); // e.g. 2026-12-08T06:57:20.1234567Z
  const response = await post(base, { sampleId: 'binarylane-ps-roundtrip-0001', sampledAt, players: [] });
  assert.ok([200, 201, 202].includes(response.status), `status ${response.status}`);
  const body = await response.json();
  assert.equal(body.sampledAt, iso);
});
