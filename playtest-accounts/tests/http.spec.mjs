import test from 'node:test';
import assert from 'node:assert/strict';
import { ADMIN, databaseUrl, makeService, serve } from './helpers.mjs';

const skip = databaseUrl ? false : 'PLAYTEST_TEST_DATABASE_URL is not set';

test('playtest http', { skip }, async (t) => {
  let ctx, web;
  t.beforeEach(async () => { ctx = await makeService(); web = await serve(ctx); });
  t.afterEach(async () => { await web.close(); await ctx.pool.end(); });

  const login = async (email, hunterName = 'Web Hunter', kind = 'web') => {
    await web.call('POST', '/api/playtest/signup', { body: { email, hunterName, ageOk: true } });
    return web.call('POST', '/api/playtest/verify', { body: { email, code: ctx.mailer.take(email), kind } });
  };

  await t.test('a browser signs up, sees its account, changes news and logs out', async () => {
    const asked = await web.call('POST', '/api/playtest/signup', { body: { email: 'kai@example.com', hunterName: 'Kai', ageOk: true } });
    assert.deepEqual(asked.json, { ok: true });
    const verified = await web.call('POST', '/api/playtest/verify', { body: { email: 'kai@example.com', code: ctx.mailer.take('kai@example.com') } });
    assert.equal(verified.status, 200);
    assert.equal(verified.json.token, undefined);
    assert.match(verified.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
    const me = await web.call('GET', '/api/playtest/me', { cookie: verified.cookie });
    assert.equal(me.json.account.hunterName, 'Kai');
    assert.equal(me.json.account.admin, false);
    assert.equal(me.json.progress, null);
    assert.equal((await web.call('POST', '/api/playtest/news', { cookie: verified.cookie, body: { newsOptIn: true } })).status, 200);
    assert.equal((await web.call('GET', '/api/playtest/me', { cookie: verified.cookie })).json.account.newsOptIn, true);
    assert.equal((await web.call('POST', '/api/playtest/logout', { cookie: verified.cookie })).status, 200);
    assert.equal((await web.call('GET', '/api/playtest/me', { cookie: verified.cookie })).status, 401);
  });

  await t.test('an unknown email is told to sign up first', async () => {
    await login('kai@example.com');
    const known = await web.call('POST', '/api/playtest/login', { body: { email: 'kai@example.com' } });
    const unknown = await web.call('POST', '/api/playtest/login', { body: { email: 'ghost@example.com' } });
    assert.equal(known.status, 200);
    assert.equal(unknown.status, 404);
    assert.equal(unknown.json.error, 'no_account');
  });

  await t.test('login codes are never in a reply unless the server is a preview', async () => {
    const normal = await web.call('POST', '/api/playtest/signup', { body: { email: 'kai@example.com', hunterName: 'Kai', ageOk: true } });
    assert.equal(normal.json.previewCode, undefined);
    const preview = await serve(ctx, { preview: true });
    try {
      const shown = await preview.call('POST', '/api/playtest/signup', { body: { email: 'mo@example.com', hunterName: 'Moss', ageOk: true } });
      assert.match(shown.json.previewCode, /^\d{6}$/);
      assert.equal((await preview.call('GET', '/api/playtest/health')).json.preview, true);
    } finally { await preview.close(); }
  });

  await t.test('writes from another site, or cookie writes with no origin, are blocked', async () => {
    const { cookie } = await login('kai@example.com');
    assert.equal((await web.call('POST', '/api/playtest/logout', { cookie, origin: 'https://evil.example' })).status, 403);
    assert.equal((await web.call('DELETE', '/api/playtest/account', { cookie, origin: null })).status, 403);
    assert.equal((await web.call('POST', '/api/playtest/signup', { origin: 'https://evil.example', body: { email: 'x@example.com', hunterName: 'Xavier', ageOk: true } })).status, 403);
    assert.equal((await web.call('GET', '/api/playtest/me', { cookie })).status, 200);
  });

  await t.test('the app logs in with a token, gets a pass once approved and reports play', async () => {
    const owner = await login(ADMIN, 'Owner');
    const app = await login('kai@example.com', 'Kai', 'app');
    assert.equal(app.cookie, null);
    const bearer = app.json.token;
    assert.equal((await web.call('POST', '/api/playtest/pass', { bearer, origin: null })).status, 403);
    const approve = await web.call('POST', '/api/playtest/admin/status', { cookie: owner.cookie, body: { id: app.json.account.id, status: 'approved' } });
    assert.equal(approve.status, 200);
    const pass = await web.call('POST', '/api/playtest/pass', { bearer, origin: null });
    assert.equal(pass.status, 200);
    assert.equal(pass.json.pass.split('.').length, 2);
    const key = await web.call('GET', '/api/playtest/pass-key');
    assert.equal(key.json.publicKey, ctx.service.passKey.publicKeyRaw);
    const report = await web.call('POST', '/api/playtest/progress', { bearer, origin: null, body: { event: 'start', build: 64, summary: { stage: 9 } } });
    assert.deepEqual(report.json, { saved: true });
    assert.equal((await web.call('GET', '/api/playtest/me', { bearer })).json.progress.summary.stage, 9);
    assert.equal((await web.call('POST', '/api/playtest/progress', { bearer, origin: null, body: { event: 'bad' } })).status, 400);
    // No app file is shipped in the test tree, so the page offers no download.
    assert.equal((await web.call('GET', '/api/playtest/me', { bearer })).json.appDownload, false);
    assert.equal((await web.call('GET', '/api/playtest/app', { bearer })).status, 404);
    assert.equal((await web.call('GET', '/api/playtest/app')).status, 401);
    const withApp = await serve(ctx, { appFile: new URL('./helpers.mjs', import.meta.url).pathname });
    assert.equal((await withApp.call('GET', '/api/playtest/me', { bearer })).json.appDownload, true);
    const got = await withApp.call('GET', '/api/playtest/app', { bearer });
    assert.equal(got.status, 200);
    assert.match(got.headers.get('content-disposition'), /PrimalboundPlaytest\.exe/);
    await withApp.close();
    // The game has no login of its own: it reports with the signed pass.
    const send = (headers) => fetch(`${web.base}/api/playtest/progress`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify({ event: 'tick', build: 64, playSeconds: 60, summary: { stage: 12 } }) });
    assert.equal((await send({ 'X-Playtest-Pass': pass.json.pass })).status, 200);
    assert.equal((await web.call('GET', '/api/playtest/me', { bearer })).json.progress.summary.stage, 12);
    assert.equal((await send({ 'X-Playtest-Pass': pass.json.pass.slice(0, -3) + 'AAA' })).status, 401);
    assert.equal((await send({})).status, 401);
    await web.call('POST', '/api/playtest/admin/status', { cookie: owner.cookie, body: { id: app.json.account.id, status: 'waiting' } });
    assert.equal((await send({ 'X-Playtest-Pass': pass.json.pass })).status, 403);
  });

  await t.test('the studio page data is for the owner only', async () => {
    const owner = await login(ADMIN, 'Owner');
    const tester = await login('kai@example.com');
    assert.equal((await web.call('GET', '/api/playtest/admin/overview')).status, 401);
    assert.equal((await web.call('GET', '/api/playtest/admin/overview', { cookie: tester.cookie })).status, 403);
    assert.equal((await web.call('POST', '/api/playtest/admin/open-entry', { cookie: tester.cookie, body: { open: true } })).status, 403);
    const overview = await web.call('GET', '/api/playtest/admin/overview', { cookie: owner.cookie });
    assert.equal(overview.json.accounts.length, 2);
    assert.equal((await web.call('GET', '/api/playtest/me', { cookie: owner.cookie })).json.account.admin, true);
    assert.equal((await web.call('POST', '/api/playtest/admin/open-entry', { cookie: owner.cookie, body: { open: true } })).json.openEntry, true);
  });

  await t.test('delete my account ends the session and frees the email', async () => {
    const { cookie } = await login('kai@example.com');
    const gone = await web.call('DELETE', '/api/playtest/account', { cookie });
    assert.equal(gone.status, 200);
    assert.match(gone.headers.get('set-cookie'), /Max-Age=0/);
    assert.equal((await web.call('GET', '/api/playtest/me', { cookie })).status, 401);
    assert.equal((await ctx.pool.query('SELECT count(*)::int AS n FROM pt_accounts')).rows[0].n, 0);
  });

  await t.test('too many code requests from one address are slowed down', async () => {
    let last;
    for (let i = 0; i < 11; i += 1) last = await web.call('POST', '/api/playtest/login', { body: { email: `ghost${i}@example.com` } });
    assert.equal(last.status, 429);
  });

  await t.test('bad bodies and unknown routes fail cleanly', async () => {
    const raw = await fetch(`${web.base}/api/playtest/login`, { method: 'POST', body: '{not json', headers: { Origin: web.base } });
    assert.equal(raw.status, 400);
    const big = await fetch(`${web.base}/api/playtest/login`, { method: 'POST', body: JSON.stringify({ email: 'x'.repeat(9000) }), headers: { Origin: web.base } });
    assert.equal(big.status, 413);
    assert.equal((await web.call('GET', '/api/playtest/nothing')).status, 404);
    assert.equal((await web.call('GET', '/elsewhere')).status, 404);
  });

  await t.test('pages are served with a strict content policy and no inline script', async () => {
    for (const page of ['/playtest', '/playtest/admin', '/playtest/privacy']) {
      const response = await web.call('GET', page);
      assert.equal(response.status, 200, page);
      assert.match(response.headers.get('content-security-policy'), /script-src 'self'/);
      assert.ok(!/<script(?![^>]*\bsrc=)/.test(response.text), `${page} has an inline script`);
      assert.ok(!/\son[a-z]+=/.test(response.text), `${page} has an inline handler`);
      assert.ok(!/style=/.test(response.text), `${page} has an inline style`);
    }
    assert.match((await web.call('GET', '/playtest/app.js')).headers.get('content-type'), /javascript/);
    assert.match((await web.call('GET', '/playtest/app.css')).headers.get('content-type'), /css/);
  });
});
