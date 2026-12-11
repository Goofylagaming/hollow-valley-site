const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

process.env.AUTOMATION_DB_PATH = ':memory:';
process.env.DINO_SCRAP_ENABLED = 'true';
process.env.DINO_SCRAP_PERCENT = '20';

const steam = '76561198000000901';
let stored = [];
let deleteMode = 'confirm';
let outcome = null;
const deletes = [];

const storagePath = require.resolve('../src/services/dinoStorageService');
require.cache[storagePath] = { id: storagePath, filename: storagePath, loaded: true, exports: {
  validateSlot: (s) => s,
  speciesFromClassPath: () => null,
  invalidateStoredDinoCache: () => {},
  listStoredDinos: async () => stored.slice(),
  getStoredDino: async (_steam, slot) => {
    const found = stored.find((d) => d.slot === slot);
    if (!found) throw Object.assign(new Error('not found'), { code: 'DINO_FILE_NOT_FOUND' });
    return found;
  },
  deleteStoredDino: async ({ slot, beforePublish }) => {
    const command = { id: randomUUID(), verb: 'dino_delete', steam, tokens: [slot] };
    beforePublish?.(command);
    deletes.push(command);
    if (deleteMode === 'timeout') throw Object.assign(new Error('timed out'), { code: 'DINOSTORAGE_COMMAND_TIMEOUT', requestId: command.id });
    stored = stored.filter((d) => d.slot !== slot);
    return { command, outcome: { state: 'confirmed' } };
  },
} };
const bridgePath = require.resolve('../src/services/commandBridgeService');
require.cache[bridgePath] = { id: bridgePath, filename: bridgePath, loaded: true, exports: {
  readOutcome: async () => outcome,
} };

const store = require('../src/services/economyStore');
const requests = require('../src/services/automationStore');
const scrap = require('../src/services/dinoScrapService');

test.after(() => store.db.close());

function fixtureCatalog() {
  store.listCatalog = () => [{ id: 'cat-1', item_type: 'dino', price: 1000, payload: { species: 'Triceratops', growthTier: 'high' } }];
  store.listDinoListings = () => [];
}
const balance = () => store.getWallet ? Number(store.getWallet(steam)?.balance || 0)
  : Number(store.db.prepare('SELECT balance FROM economy_wallets WHERE steam_id = ?').get(steam)?.balance || 0);

test('a confirmed scrap pays at once', async () => {
  fixtureCatalog();
  stored = [{ slot: 'a', species: 'Triceratops', growth: 0.9, capturedAt: 111 }];
  deleteMode = 'confirm';
  const result = await scrap.scrapStoredDino({ steamId: steam, slot: 'a' });
  assert.equal(result.payout, 200);
  assert.equal(balance(), 200);
});

test('a timed-out scrap is paid later once the game confirms, and only once', async () => {
  fixtureCatalog();
  stored = [{ slot: 'b', species: 'Triceratops', growth: 0.9, capturedAt: 222 }];
  deleteMode = 'timeout';
  outcome = null;
  await assert.rejects(scrap.scrapStoredDino({ steamId: steam, slot: 'b' }), { code: 'DINO_SCRAP_PENDING' });
  assert.equal(balance(), 200, 'not paid yet');
  // Trying again while it is pending never sends a second delete.
  await assert.rejects(scrap.scrapStoredDino({ steamId: steam, slot: 'b' }), { code: 'DINO_SCRAP_PENDING' });
  assert.equal(deletes.filter((c) => c.tokens[0] === 'b').length, 1);

  outcome = { state: 'confirmed', message: 'deleted' };
  const settled = await scrap.reconcilePendingScraps({ steamId: steam });
  assert.equal(settled.paid, 1);
  assert.equal(balance(), 400);
  assert.equal((await scrap.reconcilePendingScraps({ steamId: steam })).checked, 0);
  assert.equal(balance(), 400);
});

test('without a game answer, storage decides after the wait', async () => {
  fixtureCatalog();
  outcome = null;
  deleteMode = 'timeout';
  stored = [
    { slot: 'c', species: 'Triceratops', growth: 0.9, capturedAt: 333 },
    { slot: 'd', species: 'Triceratops', growth: 0.9, capturedAt: 444 },
  ];
  await assert.rejects(scrap.scrapStoredDino({ steamId: steam, slot: 'c' }), { code: 'DINO_SCRAP_PENDING' });
  await assert.rejects(scrap.scrapStoredDino({ steamId: steam, slot: 'd' }), { code: 'DINO_SCRAP_PENDING' });
  // Too early: nothing settles.
  assert.equal((await scrap.reconcilePendingScraps({ steamId: steam })).paid, 0);
  // c vanished from storage (deleted in game); d is still there (never deleted).
  stored = stored.filter((d) => d.slot !== 'c');
  const later = Date.now() + 11 * 60 * 1000;
  const result = await scrap.reconcilePendingScraps({ steamId: steam, now: later });
  assert.deepEqual([result.paid, result.failed], [1, 1]);
  assert.equal(balance(), 600);
  const failed = requests.listRequests({ kind: scrap.PENDING_KIND, statuses: ['failed'] });
  assert.equal(failed.length, 1);
  assert.equal(failed[0].details.payment.slot, 'd');
});

test('a game refusal marks the scrap failed without paying', async () => {
  fixtureCatalog();
  deleteMode = 'timeout';
  stored = [{ slot: 'e', species: 'Triceratops', growth: 0.9, capturedAt: 555 }];
  outcome = null;
  await assert.rejects(scrap.scrapStoredDino({ steamId: steam, slot: 'e' }), { code: 'DINO_SCRAP_PENDING' });
  outcome = { state: 'failed', message: 'nope' };
  const result = await scrap.reconcilePendingScraps({ steamId: steam });
  assert.equal(result.failed, 1);
  assert.equal(balance(), 600);
});
