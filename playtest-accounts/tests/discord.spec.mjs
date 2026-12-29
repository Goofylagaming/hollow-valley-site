import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_MILESTONES, DiscordRoles, discordFromEnv, milestoneFor, parseMilestones } from '../discord.mjs';
import { ADMIN, databaseUrl, makeService, serve, signUp } from './helpers.mjs';

const skip = databaseUrl ? false : 'PLAYTEST_TEST_DATABASE_URL is not set';
const GUILD = '1578488423314886848';

// A pretend Discord: members and their roles, the server's roles, and one
// person behind each sign-in code. Every call is written down in `calls`.
function fakeDiscord() {
  const world = { members: new Map(), roles: [{ id: '900', name: '@everyone' }], people: new Map(), calls: [], revoked: [], down: false, nextRole: 1000 };
  const json = (status, body) => new Response(body === null ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  world.fetch = async (url, init = {}) => {
    const { pathname } = new URL(url);
    const route = pathname.replace('/api/v10', '');
    const method = init.method || 'GET';
    world.calls.push(`${method} ${route}`);
    if (world.down) return json(500, { message: 'Discord is down' });
    if (route === '/oauth2/token') {
      const form = new URLSearchParams(init.body);
      assert.equal(form.get('client_secret'), 'shh');
      return world.people.has(form.get('code')) ? json(200, { access_token: `tok-${form.get('code')}` }) : json(400, { error: 'invalid_grant' });
    }
    if (route === '/oauth2/token/revoke') { world.revoked.push(new URLSearchParams(init.body).get('token')); return json(200, {}); }
    if (route === '/users/@me') return json(200, world.people.get(init.headers.Authorization.replace('Bearer tok-', '')));
    assert.equal(init.headers.Authorization, 'Bot bot-token');
    let m;
    if (route === `/guilds/${GUILD}/roles` && method === 'GET') return json(200, world.roles);
    if (route === `/guilds/${GUILD}/roles` && method === 'POST') {
      const body = JSON.parse(init.body);
      assert.equal(body.permissions, '0');
      const role = { id: String(world.nextRole += 1), name: body.name };
      world.roles.push(role);
      return json(200, role);
    }
    if ((m = route.match(/^\/guilds\/\d+\/members\/(\d+)$/))) {
      return world.members.has(m[1]) ? json(200, { roles: [...world.members.get(m[1])] }) : json(404, { code: 10007, message: 'Unknown Member' });
    }
    if ((m = route.match(/^\/guilds\/\d+\/members\/(\d+)\/roles\/(\d+)$/))) {
      const held = world.members.get(m[1]);
      if (!held) return json(404, { code: 10007, message: 'Unknown Member' });
      if (method === 'PUT') held.add(m[2]); else held.delete(m[2]);
      return json(204, null);
    }
    return json(404, { message: `no fake for ${method} ${route}` });
  };
  world.roleNames = (userId) => [...(world.members.get(userId) || [])].map((id) => world.roles.find((r) => r.id === id)?.name || id).sort();
  return world;
}
const makeDiscord = (world, now = () => Date.now()) => new DiscordRoles({
  clientId: '123456789', clientSecret: 'shh', botToken: 'bot-token', guildId: GUILD,
  publicUrl: 'https://playtest.example/', secret: 'state-secret-state-secret-state-secret', fetch: world.fetch, now
});

test('milestones', () => {
  assert.equal(milestoneFor(DEFAULT_MILESTONES, 49), null);
  assert.equal(milestoneFor(DEFAULT_MILESTONES, 50).stage, 50);
  assert.equal(milestoneFor(DEFAULT_MILESTONES, 999).stage, 500);
  assert.equal(milestoneFor(DEFAULT_MILESTONES, 1000).name, 'Completed Stage 1000');
  assert.equal(milestoneFor(DEFAULT_MILESTONES, 99999).stage, 11000);
  assert.deepEqual(parseMilestones('1000: Island One , 50:First Guardian'), [{ stage: 50, name: 'First Guardian' }, { stage: 1000, name: 'Island One' }]);
  for (const bad of ['', 'nonsense', '50:', '0:Zero', '50:A,50:B', ':x']) assert.equal(parseMilestones(bad), DEFAULT_MILESTONES);
});

test('the Discord side stays off until every setting is typed in', () => {
  assert.equal(discordFromEnv({}, 's'), null);
  assert.equal(discordFromEnv({ PLAYTEST_PUBLIC_URL: 'https://x.example' }, 's'), null);
  assert.equal(discordFromEnv({ DISCORD_CLIENT_ID: '123456', DISCORD_BOT_TOKEN: 'x' }, 's'), null);
  const on = discordFromEnv({ DISCORD_CLIENT_ID: '123456', DISCORD_CLIENT_SECRET: 'a', DISCORD_BOT_TOKEN: 'b', DISCORD_GUILD_ID: GUILD, PLAYTEST_PUBLIC_URL: 'https://x.example' }, 'secret');
  assert.equal(on.redirectUri, 'https://x.example/api/playtest/discord/callback');
});

test('the sign-in state belongs to one login and runs out', () => {
  let now = Date.parse('2026-12-29T00:00:00Z');
  const discord = makeDiscord(fakeDiscord(), () => now);
  const state = discord.state('session-a');
  assert.ok(discord.stateOk('session-a', state));
  assert.ok(!discord.stateOk('session-b', state));
  assert.ok(!discord.stateOk('session-a', `${state}x`));
  assert.ok(!discord.stateOk('session-a', null));
  const url = new URL(discord.authorizeUrl('session-a'));
  assert.equal(url.searchParams.get('scope'), 'identify');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://playtest.example/api/playtest/discord/callback');
  now += 10 * 60_000 + 1000;
  assert.ok(!discord.stateOk('session-a', state));
});

test('linking learns only id and name, and hands the access straight back', async () => {
  const world = fakeDiscord();
  world.people.set('goodcode1', { id: '4242424242', username: 'kai', global_name: 'Kai the Hunter', email: 'never@asked.example' });
  assert.deepEqual(await makeDiscord(world).identify('goodcode1'), { id: '4242424242', name: 'Kai the Hunter' });
  assert.deepEqual(world.revoked, ['tok-goodcode1']);
  await assert.rejects(makeDiscord(world).identify('wrongcode'), { code: 'oauth' });
  await assert.rejects(makeDiscord(world).identify('<bad>'), { code: 'bad_code' });
});

test('discord stage roles', { skip }, async (t) => {
  let ctx, world;
  t.beforeEach(async () => {
    world = fakeDiscord();
    ctx = await makeService({ openByDefault: true });
    ctx.service.discord = makeDiscord(world, () => ctx.clock.now);
  });
  t.afterEach(async () => { await ctx.pool.end(); });
  const admin = async () => ctx.service.accountForToken((await signUp(ctx, ADMIN, 'Studio')).token);
  const tester = async (email = 'kai@example.com', name = 'Kai') => ctx.service.accountForToken((await signUp(ctx, email, name)).token);
  const play = (account, stage) => ctx.service.report(account, { event: 'tick', build: 65, playSeconds: 60, summary: { stage } });

  await t.test('nothing is made in Discord until the studio presses the button, and pressing twice makes nothing twice', async () => {
    const kai = await tester();
    world.members.set('111111', new Set());
    await ctx.service.linkDiscord(kai, { id: '111111', name: 'Kai' });
    await play(kai, 1001);
    assert.ok(!world.calls.some((c) => c.startsWith('POST') || c.startsWith('PUT')));
    world.roles.push({ id: '950', name: 'Completed Stage 500' });   // one already made by hand
    const boss = await admin();
    const first = await ctx.service.adminDiscordSetup(boss);
    assert.equal(first.made.length, 6);
    assert.ok(!first.made.includes('Completed Stage 500'));
    assert.deepEqual(world.roleNames('111111'), ['Completed Stage 1000']);   // linked testers are brought up to date
    assert.deepEqual((await ctx.service.adminDiscordSetup(boss)).made, []);
    assert.equal(world.roles.length, 8);
    await assert.rejects(ctx.service.adminDiscordSetup(kai), { code: 'not_admin' });
  });

  await t.test('the role follows stages cleared: the reported stage minus one, highest role only', async () => {
    await ctx.service.adminDiscordSetup(await admin());
    const kai = await tester();
    world.members.set('111111', new Set(['777']));   // a role that is none of ours
    await play(kai, 300);
    assert.equal((await ctx.service.linkDiscord(kai, { id: '111111', name: 'Kai' })).role, 'Completed Stage 250');
    assert.deepEqual(world.roleNames('111111'), ['777', 'Completed Stage 250']);
    await play(kai, 1000);                              // stands before stage 1000: 999 cleared
    assert.deepEqual(world.roleNames('111111'), ['777', 'Completed Stage 500']);
    await play(kai, 1001);                              // stage 1000 cleared
    assert.deepEqual(world.roleNames('111111'), ['777', 'Completed Stage 1000']);
    const view = await ctx.service.discordView(kai);
    assert.equal(view.stagesCleared, 1000);
    assert.equal(view.earned, 'Completed Stage 1000');
    assert.equal(view.nextStage, 2500);
  });

  await t.test('a new save or a lower report never takes a role away, and quiet reports do not call Discord', async () => {
    await ctx.service.adminDiscordSetup(await admin());
    const kai = await tester();
    world.members.set('111111', new Set());
    await ctx.service.linkDiscord(kai, { id: '111111', name: 'Kai' });
    await play(kai, 600);
    await play(kai, 1);
    assert.deepEqual(world.roleNames('111111'), ['Completed Stage 500']);
    const before = world.calls.length;
    await play(kai, 620);
    await play(kai, 640);
    assert.equal(world.calls.length, before);
  });

  await t.test('a tester who is not in the server yet gets the role after joining', async () => {
    await ctx.service.adminDiscordSetup(await admin());
    const kai = await tester();
    await play(kai, 60);
    assert.equal((await ctx.service.linkDiscord(kai, { id: '111111', name: 'Kai' })).state, 'not_in_server');
    assert.equal((await ctx.service.discordView(kai)).state, 'not_in_server');
    world.members.set('111111', new Set());
    const calls = world.calls.length;
    await play(kai, 61);                                 // too soon: no new try for 10 minutes
    assert.equal(world.calls.length, calls);
    ctx.clock.now += 10 * 60_000 + 1;
    await play(kai, 62);
    assert.deepEqual(world.roleNames('111111'), ['Completed Stage 50']);
  });

  await t.test('one Discord account links to one playtest account', async () => {
    const kai = await tester();
    const mo = await tester('mo@example.com', 'Moss');
    await ctx.service.linkDiscord(kai, { id: '111111', name: 'Kai' });
    await assert.rejects(ctx.service.linkDiscord(mo, { id: '111111', name: 'Kai' }), { code: 'discord_taken' });
    await ctx.service.linkDiscord(kai, { id: '111111', name: 'Kai again' });   // linking the same one again is fine
    assert.equal((await ctx.pool.query('SELECT count(*)::int AS n FROM pt_discord_links')).rows[0].n, 1);
  });

  await t.test('unlinking, deleting the account, losing the place and the studio stop switch all take the role away', async () => {
    const boss = await admin();
    await ctx.service.adminDiscordSetup(boss);
    const setUp = async (email, id) => {
      const account = await tester(email, 'Hunter');
      world.members.set(id, new Set());
      await play(account, 501);
      await ctx.service.linkDiscord(account, { id, name: 'H' });
      assert.deepEqual(world.roleNames(id), ['Completed Stage 500']);
      return account;
    };
    await ctx.service.unlinkDiscord(await setUp('a@example.com', '111111'));
    assert.deepEqual(world.roleNames('111111'), []);
    await ctx.service.deleteAccount(await setUp('b@example.com', '222222'));
    assert.deepEqual(world.roleNames('222222'), []);
    const c = await setUp('c@example.com', '333333');
    await ctx.service.adminSetStatus(boss, c.id, 'removed');
    assert.deepEqual(world.roleNames('333333'), []);
    const d = await setUp('d@example.com', '444444');
    await ctx.service.adminDiscordBlock(boss, d.id, true);
    assert.deepEqual(world.roleNames('444444'), []);
    await play(d, 1001);
    assert.deepEqual(world.roleNames('444444'), []);
    await ctx.service.adminDiscordBlock(boss, d.id, false);
    assert.deepEqual(world.roleNames('444444'), ['Completed Stage 1000']);
    await assert.rejects(ctx.service.adminDiscordBlock(d, d.id, false), { code: 'not_admin' });
  });

  await t.test('Discord being down never loses a report or blocks an unlink', async () => {
    await ctx.service.adminDiscordSetup(await admin());
    const kai = await tester();
    world.members.set('111111', new Set());
    await ctx.service.linkDiscord(kai, { id: '111111', name: 'Kai' });
    world.down = true;
    assert.deepEqual(await play(kai, 51), { saved: true });
    assert.equal((await ctx.service.discordView(kai)).state, 'error');
    world.down = false;
    ctx.clock.now += 10 * 60_000 + 1;
    await play(kai, 52);
    assert.deepEqual(world.roleNames('111111'), ['Completed Stage 50']);
    world.down = true;
    assert.deepEqual(await ctx.service.unlinkDiscord(kai), { linked: false });
  });

  await t.test('the link trip over HTTP: start, back from Discord, account page, studio page, unlink', async () => {
    const web = await serve(ctx);
    try {
      const login = async (email, hunterName) => {
        await web.call('POST', '/api/playtest/signup', { body: { email, hunterName, ageOk: true } });
        return (await web.call('POST', '/api/playtest/verify', { body: { email, code: ctx.mailer.take(email) } })).cookie;
      };
      const go = (route, cookie) => fetch(`${web.base}${route}`, { redirect: 'manual', headers: cookie ? { Cookie: cookie } : {} });
      const boss = await login(ADMIN, 'Studio');
      assert.equal((await web.call('POST', '/api/playtest/admin/discord-setup', { cookie: boss, body: {} })).json.made.length, 7);
      const kai = await login('kai@example.com', 'Kai');
      const mo = await login('mo@example.com', 'Moss');
      assert.equal((await go('/api/playtest/discord/start')).headers.get('location'), '/playtest?discord=login');
      const start = await go('/api/playtest/discord/start', kai);
      const toDiscord = new URL(start.headers.get('location'));
      assert.equal(toDiscord.origin + toDiscord.pathname, 'https://discord.com/oauth2/authorize');
      const state = toDiscord.searchParams.get('state');

      world.people.set('codeforkai', { id: '111111', username: 'kai' });
      world.members.set('111111', new Set());
      // somebody else's login cannot finish Kai's trip, and a made-up state is refused
      assert.equal((await go(`/api/playtest/discord/callback?code=codeforkai&state=${state}`, mo)).headers.get('location'), '/playtest?discord=expired');
      assert.equal((await go('/api/playtest/discord/callback?code=codeforkai&state=1.x', kai)).headers.get('location'), '/playtest?discord=expired');
      assert.equal((await go(`/api/playtest/discord/callback?error=access_denied&state=${state}`, kai)).headers.get('location'), '/playtest?discord=cancelled');
      assert.equal((await go(`/api/playtest/discord/callback?code=codeforkai&state=${state}`, kai)).headers.get('location'), '/playtest?discord=linked');

      await web.call('POST', '/api/playtest/progress', { cookie: kai, body: { event: 'tick', build: 65, playSeconds: 30, summary: { stage: 51 } } });
      const me = (await web.call('GET', '/api/playtest/me', { cookie: kai })).json;
      assert.equal(me.discord.linked, true);
      assert.equal(me.discord.name, 'kai');
      assert.equal(me.discord.earned, 'Completed Stage 50');
      assert.deepEqual(world.roleNames('111111'), ['Completed Stage 50']);
      const overview = (await web.call('GET', '/api/playtest/admin/overview', { cookie: boss })).json;
      assert.equal(overview.discord.milestones.every((m) => m.ready), true);
      assert.deepEqual(overview.accounts.find((a) => a.hunterName === 'Kai').discord, { name: 'kai', state: 'done', role: 'Completed Stage 50' });
      assert.equal((await web.call('POST', '/api/playtest/admin/discord-block', { cookie: kai, body: { id: me.account.id, blocked: false } })).status, 403);
      assert.equal((await web.call('POST', '/api/playtest/discord/unlink', { cookie: kai })).status, 200);
      assert.deepEqual(world.roleNames('111111'), []);
      assert.equal((await web.call('GET', '/api/playtest/me', { cookie: kai })).json.discord.linked, false);
      assert.equal((await web.call('GET', '/api/playtest/health')).json.discord, true);
    } finally { await web.close(); }
  });

  await t.test('with the Discord side off, pages and reports work as before', async () => {
    ctx.service.discord = null;
    const web = await serve(ctx);
    try {
      const kai = await tester();
      assert.deepEqual(await play(kai, 1001), { saved: true });
      assert.deepEqual(await ctx.service.discordView(kai), { available: false });
      const start = await fetch(`${web.base}/api/playtest/discord/start`, { redirect: 'manual' });
      assert.equal(start.headers.get('location'), '/playtest?discord=off');
      assert.equal((await ctx.service.adminOverview(await admin())).discord.on, false);
    } finally { await web.close(); }
  });
});
