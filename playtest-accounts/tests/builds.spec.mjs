import test from 'node:test';
import assert from 'node:assert/strict';
import { BuildSource } from '../builds.mjs';
import { ADMIN, databaseUrl, makeService, serve } from './helpers.mjs';

// A stand-in for GitHub's release API.
function fakeGitHub(assetCount = 3) {
  const calls = [];
  const assets = Array.from({ length: assetCount }, (_, i) => ({ id: 1000 + i, name: i === 0 ? 'playtest.txt' : `blob-${i}.gz`, size: 10 * (i + 1) }));
  const fetchImpl = async (url, options) => {
    calls.push({ url, auth: options.headers.Authorization, accept: options.headers.Accept });
    const path = new URL(url).pathname + new URL(url).search;
    const json = (body) => new Response(JSON.stringify(body), { status: 200 });
    if (options.headers.Authorization !== 'Bearer good-key') return new Response('{}', { status: 401 });
    if (path === '/repos/o/r/releases/tags/tag') return json({ id: 7 });
    const page = path.match(/^\/repos\/o\/r\/releases\/7\/assets\?per_page=100&page=(\d+)$/);
    if (page) return json(assets.slice((page[1] - 1) * 100, page[1] * 100));
    const one = path.match(/^\/repos\/o\/r\/releases\/assets\/(\d+)$/);
    if (one && options.redirect === 'manual') return new Response(null, { status: 302, headers: { location: `https://files.example/signed/${one[1]}?sig=abc` } });
    return new Response('{}', { status: 404 });
  };
  return { fetchImpl, calls, assets };
}

test('the build list is read once a minute and covers every page', async () => {
  const hub = fakeGitHub(230);
  let now = 0;
  const source = new BuildSource({ token: 'good-key', repo: 'o/r', tag: 'tag', fetchImpl: hub.fetchImpl, now: () => now });
  assert.equal((await source.list()).length, 230);
  const first = hub.calls.length;
  await source.list();
  assert.equal(hub.calls.length, first);
  now += 61_000;
  await source.list();
  assert.equal(hub.calls.length, first * 2);
});

test('a link is GitHub\'s own signed address, and odd names never reach GitHub', async () => {
  const hub = fakeGitHub();
  const source = new BuildSource({ token: 'good-key', repo: 'o/r', tag: 'tag', fetchImpl: hub.fetchImpl });
  assert.equal(await source.link('blob-1.gz'), 'https://files.example/signed/1001?sig=abc');
  const before = hub.calls.length;
  for (const bad of ['../secret', 'a/b', '', '.hidden', null, 'x'.repeat(121)]) {
    await assert.rejects(source.link(bad), (error) => error.code === 'bad_file');
  }
  assert.equal(hub.calls.length, before);
  await assert.rejects(source.link('missing.gz'), (error) => error.status === 404);
});

test('a refused key is an error, not an empty list', async () => {
  const hub = fakeGitHub();
  const source = new BuildSource({ token: 'wrong', repo: 'o/r', tag: 'tag', fetchImpl: hub.fetchImpl });
  await assert.rejects(source.list(), /401/);
  assert.throws(() => new BuildSource({ token: '', repo: 'o/r', tag: 'tag' }));
  assert.throws(() => new BuildSource({ token: 'k', repo: 'not a repo', tag: 'tag' }));
});

test('build downloads over http', { skip: databaseUrl ? false : 'PLAYTEST_TEST_DATABASE_URL is not set' }, async (t) => {
  let ctx, web, hub;
  const start = async (token = 'good-key') => {
    hub = fakeGitHub();
    ctx = await makeService();
    web = await serve(ctx, { builds: new BuildSource({ token, repo: 'o/r', tag: 'tag', fetchImpl: hub.fetchImpl }) });
  };
  t.afterEach(async () => { await web.close(); await ctx.pool.end(); });
  const appLogin = async (email, hunterName) => {
    await web.call('POST', '/api/playtest/signup', { body: { email, hunterName, ageOk: true } });
    return (await web.call('POST', '/api/playtest/verify', { body: { email, code: ctx.mailer.take(email), kind: 'app' } })).json;
  };
  const raw = (route, bearer) => fetch(`${web.base}${route}`, { redirect: 'manual', headers: bearer ? { Authorization: `Bearer ${bearer}` } : {} });

  await t.test('only an approved, signed-in tester gets the list and the links', async () => {
    await start();
    assert.equal((await raw('/api/playtest/build/files')).status, 401);
    const waiting = await appLogin('kai@example.com', 'Kai');
    assert.equal((await raw('/api/playtest/build/files', waiting.token)).status, 403);
    assert.equal((await raw('/api/playtest/build/file?name=playtest.txt', waiting.token)).status, 403);
    assert.equal(hub.calls.length, 0);
    const owner = await appLogin(ADMIN, 'Owner');
    const list = await raw('/api/playtest/build/files', owner.token);
    assert.deepEqual((await list.json()).files[0], { name: 'playtest.txt', size: 10 });
    const file = await raw('/api/playtest/build/file?name=blob-2.gz', owner.token);
    assert.equal(file.status, 302);
    assert.equal(file.headers.get('location'), 'https://files.example/signed/1002?sig=abc');
    assert.equal((await raw('/api/playtest/build/file?name=..%2Fx', owner.token)).status, 400);
    assert.equal((await raw('/api/playtest/build/file?name=nope.gz', owner.token)).status, 404);
  });

  await t.test('the GitHub key never appears in an answer, and a GitHub failure reads as a plain message', async () => {
    await start('wrong');
    const owner = await appLogin(ADMIN, 'Owner');
    const list = await raw('/api/playtest/build/files', owner.token);
    assert.equal(list.status, 502);
    const text = await list.text();
    assert.ok(!text.includes('wrong') && !text.includes('GitHub'));
  });

  await t.test('without a key set, downloads say they are not switched on', async () => {
    hub = fakeGitHub(); ctx = await makeService(); web = await serve(ctx);
    const owner = await appLogin(ADMIN, 'Owner');
    assert.equal((await raw('/api/playtest/build/files', owner.token)).status, 503);
    assert.equal((await web.call('GET', '/api/playtest/health')).json.builds, false);
  });
});
