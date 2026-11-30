const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const combat = require('../server/services/combatControlClient');
const router = require('../server/routes/adminCombat');

function app() {
  const server = express();
  server.use(express.json());
  server.use((req, _res, next) => {
    const role = req.get('x-test-role');
    req.user = role === 'admin' ? { is_admin: 1 } : role === 'player' ? { is_admin: 0 } : null;
    next();
  });
  server.use('/api/admin-combat', router);
  return server;
}

test('staff kill details stay behind the admin check', async (t) => {
  const original = combat.getStaffKills;
  let calls = 0;
  combat.getStaffKills = async () => {
    calls += 1;
    return { enabled: true, cards: [{ killer: { steamId: '76561198000001001', name: 'Goofy' } }] };
  };
  t.after(() => { combat.getStaffKills = original; });

  const server = app().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const stranger = await fetch(`${base}/api/admin-combat/kills`);
    assert.equal(stranger.status, 401);
    const player = await fetch(`${base}/api/admin-combat/kills`, { headers: { 'x-test-role': 'player' } });
    assert.equal(player.status, 403);
    assert.equal(calls, 0);
    const admin = await fetch(`${base}/api/admin-combat/kills`, { headers: { 'x-test-role': 'admin' } });
    assert.equal(admin.status, 200);
    const body = await admin.json();
    assert.equal(body.cards[0].killer.steamId, '76561198000001001');
    assert.equal(calls, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
