const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { validateCatalog, createDiscoveryCatalogStore } = require('../src/services/discoveryCatalog');
const { createDiscoveryVisitStore } = require('../src/services/discoveryVisitStore');
const defaults = require('../src/services/discoveryDefaultCatalog');

test('built-in Gateway landmark catalog is valid and registers idempotently', () => {
  const catalog = validateCatalog(defaults.DEFAULT_DISCOVERY_CATALOG);
  assert.equal(catalog.points.length, 26);
  assert.equal(catalog.regions.length, 5);
  for (const region of catalog.regions) assert.ok(catalog.points.some((p) => p.regionId === region.id), region.id);
  const db = new DatabaseSync(':memory:');
  const store = createDiscoveryCatalogStore(db);
  assert.equal(store.register(defaults.DEFAULT_DISCOVERY_CATALOG).duplicate, false);
  assert.equal(store.register(defaults.DEFAULT_DISCOVERY_CATALOG).duplicate, true);
  assert.equal(store.get(defaults.DEFAULT_DISCOVERY_VERSION).points.length, 26);
});

test('active version falls back to the built-in catalog when unset', () => {
  assert.equal(defaults.activeDiscoveryVersion({}), 'gateway-landmarks-v1');
  assert.equal(defaults.activeDiscoveryVersion({ POI_DISCOVERY_CATALOG_VERSION: ' custom-v2 ' }), 'custom-v2');
});

test('a player walking through Highland discovers it with the built-in catalog', () => {
  const db = new DatabaseSync(':memory:');
  let clock = 1_000_000_000;
  const visits = createDiscoveryVisitStore(db, { now: () => clock, enabled: () => true });
  createDiscoveryCatalogStore(db).register(defaults.DEFAULT_DISCOVERY_CATALOG);
  const steam = '76561198000000777';
  visits.change(steam, { enabled: true, expectedRevision: 0, erase: false });
  const version = defaults.DEFAULT_DISCOVERY_VERSION;
  clock += 1000;
  visits.observe({ steamId: steam, version, lifeId: 'life-1', at: clock, location: { x: -127000, y: -80000 } });
  clock += 10_000;
  visits.observe({ steamId: steam, version, lifeId: 'life-1', at: clock, location: { x: -126000, y: -79000 } });
  const result = visits.discovered(steam, version);
  assert.deepEqual(result.points.map((p) => p.id), ['highland']);
  assert.equal(result.total, 26);
  assert.equal(result.regions.find((r) => r.id === 'central').discovered, 1);
});
