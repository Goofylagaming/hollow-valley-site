const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const fs = require('node:fs');
const path = require('node:path');

process.env.DB_PATH = ':memory:';
const automation = require('../server/services/automationWebsiteClient');
const router = require('../server/routes/adminOperations');

function serve(user) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.user = user; next(); });
  app.use('/api/admin-operations', router);
  return new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
}

test('console announcement is admin-only, validated, and uses the session Steam ID', async (t) => {
  const original = automation.queueAdminConsoleAnnouncement;
  const calls = [];
  automation.queueAdminConsoleAnnouncement = async (input) => { calls.push(input); return { ok: true, announcement: { receipts: [] } }; };
  t.after(() => { automation.queueAdminConsoleAnnouncement = original; });

  const stranger = await serve({ id: 2, is_admin: 0 });
  t.after(() => new Promise((r) => stranger.close(r)));
  const url = (s) => `http://127.0.0.1:${s.address().port}/api/admin-operations/console-announcement`;
  const good = { message: 'Coin rush on!', targets: ['events', 'kill-feed'], requestId: '0f6a1c2e-1d0b-4b8e-9a59-7f6f1b2c3d4e' };
  const post = (s, body) => fetch(url(s), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post(stranger, good)).status, 403);

  const admin = await serve({ id: 1, is_admin: 1, steam_id: '76561198038977506' });
  t.after(() => new Promise((r) => admin.close(r)));
  assert.equal((await post(admin, { ...good, targets: ['alert'] })).status, 400);
  assert.equal((await post(admin, { ...good, message: '' })).status, 400);
  assert.equal((await post(admin, { ...good, requestId: 'x' })).status, 400);
  assert.equal(calls.length, 0);
  const res = await post(admin, { ...good, actorSteamId: '00000000000000000' });
  assert.equal(res.status, 202);
  assert.equal(calls[0].actorSteamId, '76561198038977506');
  assert.deepEqual(calls[0].targets, ['events', 'kill-feed']);
});

test('console opens on Quick actions with coin boost and announce, website pages moved to one section', () => {
  const html = fs.readFileSync(path.join(__dirname, '../server/pages/console.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '../public/assets/console.js'), 'utf8');
  for (const id of ['v-quick', 'cb-form', 'an-form', 'ce-rows']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(js, /id: "quick", label: "Quick actions", view: "v-quick"/);
  assert.match(js, /PAGES\.has\("quick"\) \? "quick" : "overview"/);
  assert.match(js, /label: "Website pages"/);
  assert.match(js, /id: "world-rules"[^}]*keep: true/);
  assert.match(js, /id: "territory"[^}]*keep: true/);
  assert.match(js, /scheduleMode: "range", timezone: "Australia\/Brisbane"/);
  assert.match(js, /\/api\/admin-operations\/console-announcement/);
});
