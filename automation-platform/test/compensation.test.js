const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const P = '76561198000000701';
const STAFF = '76561198000000799';
const ON = { COMPENSATION_ENABLED: 'true', ADMIN_RESTORE_WRITE_ENABLED: 'true' };
const T0 = Date.parse('2026-12-07T08:00:00Z');
const MIN = 60 * 1000;

function load(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hv-comp-'));
  const old = process.env.AUTOMATION_DB_PATH;
  process.env.AUTOMATION_DB_PATH = path.join(dir, 'automation.sqlite');
  const modules = ['../src/services/compensationService', '../src/services/economyStore', '../src/services/automationStore', '../src/services/auditService', '../src/services/officialMarketplaceCatalogService'];
  for (const name of modules) delete require.cache[require.resolve(name)];
  const comp = require('../src/services/compensationService');
  t.after(() => {
    try { comp._test.db.close(); } catch {}
    for (const name of modules) delete require.cache[require.resolve(name)];
    if (old === undefined) delete process.env.AUTOMATION_DB_PATH; else process.env.AUTOMATION_DB_PATH = old;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return comp;
}

const rex = (growth, extra = {}) => ({ steamId: P, name: 'Rexy', species: 'Tyrannosaurus', gender: 'Female', growth, health: 900, isPrime: false, mutations: ['Hematophagy', 'Reinforced Tendons'], ...extra });
const at = (ms) => new Date(ms).toISOString();

test('nothing is recorded or granted while switched off', async (t) => {
  const comp = load(t);
  assert.deepEqual(comp.recordSnapshot([rex(0.5)], at(T0), { env: {} }), { skipped: true });
  await assert.rejects(comp.grant({ steamId: P, snapshotId: 1, incidentAt: at(T0), reason: 'server crash', staffSteamId: STAFF, env: {} }), (e) => e.code === 'COMPENSATION_DISABLED');
});

test('snapshots are throttled per player and the latest valid one before the failure is recommended', (t) => {
  const comp = load(t);
  comp.recordSnapshot([rex(0.40)], at(T0), { env: ON });
  comp.recordSnapshot([rex(0.41)], at(T0 + 2 * MIN), { env: ON }); // inside 5 min: skipped
  comp.recordSnapshot([rex(0.45)], at(T0 + 6 * MIN), { env: ON });
  comp.recordSnapshot([rex(0.46, { health: 0 })], at(T0 + 12 * MIN), { env: ON }); // dead: invalid
  comp.recordSnapshot([rex(0.10, { species: 'Unknownosaurus' })], at(T0 + 18 * MIN), { env: ON });
  comp.recordSnapshot([rex(0.47)], at(T0 + 30 * MIN), { env: ON }); // after failure
  const list = comp.candidates({ steamId: P, before: at(T0 + 20 * MIN), env: ON });
  assert.equal(list.snapshots.length, 4);
  assert.equal(list.snapshots[0].valid, false);
  assert.equal(list.snapshots[1].valid, false);
  assert.equal(list.snapshots[2].growthPercent, 45);
  assert.equal(list.recommendedId, list.snapshots[2].id);
  assert.equal(list.snapshots[2].sex, 'Female');
});

test('a grant writes a new restore slot from the snapshot, once per incident', async (t) => {
  const comp = load(t);
  comp.recordSnapshot([rex(87.5, { isPrime: true })], at(T0), { env: ON });
  const { recommendedId } = comp.candidates({ steamId: P, before: at(T0 + 10 * MIN), env: ON });
  const uploads = [];
  const upload = async (args) => { uploads.push(args); return { ok: true }; };
  const result = await comp.grant({ steamId: P, snapshotId: recommendedId, incidentAt: at(T0 + 10 * MIN), reason: 'Server crash at 6:10pm', staffSteamId: STAFF, env: ON, upload });
  assert.equal(result.grant.status, 'delivered');
  assert.equal(uploads.length, 1);
  const r = uploads[0].restore;
  assert.match(r.classPath, /BP_Tyrannosaurus/);
  assert.equal(r.growth, 0.875);
  assert.equal(r.isPrime, true);
  assert.equal(r.isFemale, true);
  assert.equal(r.fullNutrients, true);
  assert.deepEqual(r.mutations, { Slot1: 'Hematophagy', Slot2: 'Reinforced Tendons' });
  assert.match(uploads[0].slot, /^comp_[0-9a-f]{12}$/);
  await assert.rejects(comp.grant({ steamId: P, snapshotId: recommendedId, incidentAt: at(T0 + 10 * MIN), reason: 'Server crash at 6:10pm', staffSteamId: STAFF, env: ON, upload }), (e) => e.code === 'ALREADY_COMPENSATED');
  assert.equal(comp.candidates({ steamId: P, before: at(T0 + 10 * MIN), env: ON }).snapshots[0].granted, true);
});

test('a failed upload is recorded and can be retried', async (t) => {
  const comp = load(t);
  comp.recordSnapshot([rex(0.6)], at(T0), { env: ON });
  const id = comp.candidates({ steamId: P, before: at(T0 + MIN), env: ON }).recommendedId;
  const args = { steamId: P, snapshotId: id, incidentAt: at(T0 + MIN), reason: 'Rollback lost dino', staffSteamId: STAFF, env: ON };
  await assert.rejects(comp.grant({ ...args, upload: async () => { throw new Error('FTP down'); } }), (e) => e.code === 'COMPENSATION_UPLOAD_FAILED');
  assert.equal(comp.recentGrants()[0].status, 'failed');
  const ok = await comp.grant({ ...args, upload: async () => ({ ok: true }) });
  assert.equal(ok.grant.status, 'delivered');
});

test('grants need a reason, a snapshot before the failure and restore writes switched on', async (t) => {
  const comp = load(t);
  comp.recordSnapshot([rex(0.6)], at(T0), { env: ON });
  const id = comp.candidates({ steamId: P, before: at(T0 + MIN), env: ON }).recommendedId;
  const upload = async () => ({ ok: true });
  await assert.rejects(comp.grant({ steamId: P, snapshotId: id, incidentAt: at(T0 + MIN), reason: 'x', staffSteamId: STAFF, env: ON, upload }), (e) => e.code === 'REASON_REQUIRED');
  await assert.rejects(comp.grant({ steamId: P, snapshotId: id, incidentAt: at(T0 - MIN), reason: 'Server crash', staffSteamId: STAFF, env: ON, upload }), (e) => e.code === 'SNAPSHOT_AFTER_FAILURE');
  await assert.rejects(comp.grant({ steamId: P, snapshotId: id, incidentAt: at(T0 + MIN), reason: 'Server crash', staffSteamId: STAFF, env: { COMPENSATION_ENABLED: 'true' }, upload }), (e) => e.code === 'ADMIN_RESTORE_WRITE_DISABLED');
});

test('old snapshots are pruned after the retention window', (t) => {
  const comp = load(t);
  comp.recordSnapshot([rex(0.3)], at(T0), { env: ON });
  comp.recordSnapshot([rex(0.4)], at(T0 + 73 * 60 * MIN), { env: ON });
  assert.equal(comp.state(ON).snapshotCount, 1);
});
