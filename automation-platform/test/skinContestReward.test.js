const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('skin contest prizes have their own reward kind, paid once per key', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'routes', 'websiteAdminWalletRoutes.js'), 'utf8');
  assert.match(source, /skincontest: \{ kind: 'skin_contest_prize'/);
  assert.match(source, /\|skincontest\):/);
});
