import test from 'node:test';
import assert from 'node:assert/strict';
import { readPass } from '../core.mjs';
import { offMailer } from '../mailer.mjs';
import { ADMIN, databaseUrl, makeService, signUp } from './helpers.mjs';

const skip = databaseUrl ? false : 'PLAYTEST_TEST_DATABASE_URL is not set';
const rejects = (promise, code) => assert.rejects(promise, (error) => error.code === code);

test('playtest service', { skip }, async (t) => {
  let ctx;
  t.beforeEach(async () => { ctx = await makeService(); });
  t.afterEach(async () => { await ctx.pool.end(); });

  await t.test('sign-up creates a waiting account only after the code is confirmed', async () => {
    const { service, mailer, pool } = ctx;
    assert.deepEqual(await service.requestCode({ email: 'Kai@Example.com', signup: { hunterName: 'Kai', ageOk: true, newsOptIn: true } }), { sent: true });
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM pt_accounts')).rows[0].n, 0);
    const stored = (await pool.query('SELECT code_hash FROM pt_login_codes')).rows[0].code_hash;
    const code = mailer.take('kai@example.com');
    assert.ok(!stored.includes(code));
    const result = await service.verifyCode({ email: 'kai@example.com', code });
    assert.equal(result.account.status, 'waiting');
    assert.equal(result.account.email, 'Kai@Example.com');
    assert.equal(result.account.newsOptIn, true);
    assert.equal((await service.accountForToken(result.token)).hunter_name, 'Kai');
  });

  await t.test('sign-up needs a good name and the age box', async () => {
    await rejects(ctx.service.requestCode({ email: 'a@example.com', signup: { hunterName: '<b>', ageOk: true } }), 'bad_name');
    await rejects(ctx.service.requestCode({ email: 'a@example.com', signup: { hunterName: 'Good Name', ageOk: false } }), 'age');
    await rejects(ctx.service.requestCode({ email: 'nope', signup: { hunterName: 'Good Name', ageOk: true } }), 'bad_email');
  });

  await t.test('login for an unknown email sends nothing and stores nothing', async () => {
    await assert.rejects(ctx.service.requestCode({ email: 'ghost@example.com' }), { code: 'no_account' });
    assert.equal(ctx.mailer.codes.size, 0);
    assert.equal((await ctx.pool.query('SELECT count(*)::int AS n FROM pt_login_codes')).rows[0].n, 0);
  });

  await t.test('a code works once, and logging in again needs a new one', async () => {
    const { service, mailer } = ctx;
    await service.requestCode({ email: 'kai@example.com', signup: { hunterName: 'Kai', ageOk: true } });
    const code = mailer.take('kai@example.com');
    await service.verifyCode({ email: 'kai@example.com', code });
    await rejects(service.verifyCode({ email: 'kai@example.com', code }), 'bad_code');
    assert.deepEqual(await service.requestCode({ email: 'KAI@example.com' }), { sent: true });
    const second = await service.verifyCode({ email: 'kai@example.com', code: mailer.take('kai@example.com'), kind: 'app' });
    assert.equal(second.days, 30);
    assert.equal((await ctx.pool.query('SELECT count(*)::int AS n FROM pt_accounts')).rows[0].n, 1);
  });

  await t.test('a second sign-up with a used email only logs in and keeps the first name', async () => {
    await signUp(ctx, 'kai@example.com', 'Kai');
    const again = await signUp(ctx, 'kai@example.com', 'Impostor');
    assert.equal(again.account.hunterName, 'Kai');
  });

  await t.test('five wrong guesses lock the code, even for the right one', async () => {
    const { service, mailer } = ctx;
    await service.requestCode({ email: 'kai@example.com', signup: { hunterName: 'Kai', ageOk: true } });
    const code = mailer.take('kai@example.com');
    const wrong = code === '000000' ? '000001' : '000000';
    for (let i = 0; i < 5; i += 1) await rejects(service.verifyCode({ email: 'kai@example.com', code: wrong }), 'bad_code');
    await rejects(service.verifyCode({ email: 'kai@example.com', code }), 'bad_code');
  });

  await t.test('a code runs out after ten minutes', async () => {
    const { service, mailer, clock } = ctx;
    await service.requestCode({ email: 'kai@example.com', signup: { hunterName: 'Kai', ageOk: true } });
    clock.now += 10 * 60_000 + 1;
    await rejects(service.verifyCode({ email: 'kai@example.com', code: mailer.take('kai@example.com') }), 'bad_code');
  });

  await t.test('one email gets at most five codes an hour', async () => {
    const { service, clock } = ctx;
    const ask = () => service.requestCode({ email: 'kai@example.com', signup: { hunterName: 'Kai', ageOk: true } });
    for (let i = 0; i < 5; i += 1) await ask();
    await rejects(ask(), 'too_many_codes');
    clock.now += 3600_000 + 1;
    assert.deepEqual(await ask(), { sent: true });
  });

  await t.test('the daily email limit holds across all addresses', async () => {
    await ctx.pool.end();
    ctx = await makeService({ dailyMailCap: 2 });
    const ask = (n) => ctx.service.requestCode({ email: `t${n}@example.com`, signup: { hunterName: 'Tester', ageOk: true } });
    await ask(1); await ask(2);
    await rejects(ask(3), 'mail_full');
    ctx.clock.now += 86400_000;
    assert.deepEqual(await ask(3), { sent: true });
  });

  await t.test('a failed email send is reported and the code cannot be guessed from the reply', async () => {
    ctx.service.mailer = { kind: 'broken', sendCode: async () => { throw new Error('down'); } };
    await rejects(ctx.service.requestCode({ email: 'kai@example.com', signup: { hunterName: 'Kai', ageOk: true } }), 'mail_failed');
  });

  await t.test('with no email service connected, nobody can ask for a code and nothing is stored', async () => {
    ctx.service.mailer = offMailer();
    await rejects(ctx.service.requestCode({ email: 'kai@example.com', signup: { hunterName: 'Kai', ageOk: true } }), 'mail_off');
    assert.equal((await ctx.pool.query('SELECT count(*)::int AS n FROM pt_login_codes')).rows[0].n, 0);
  });

  await t.test('sessions end at logout and after thirty days', async () => {
    const { service, clock } = ctx;
    const first = await signUp(ctx, 'kai@example.com');
    await service.logout(first.token);
    assert.equal(await service.accountForToken(first.token), null);
    const second = await signUp(ctx, 'kai@example.com');
    clock.now += 30 * 86400_000 + 1;
    assert.equal(await service.accountForToken(second.token), null);
    assert.equal(await service.accountForToken('not-a-token'), null);
  });

  await t.test('only an approved account gets a pass or can send play stats', async () => {
    const { service } = ctx;
    const { token } = await signUp(ctx, 'kai@example.com', 'Kai', 'app');
    let account = await service.accountForToken(token);
    assert.throws(() => service.issuePass(account), (error) => error.code === 'not_approved');
    await rejects(service.report(account, { event: 'start' }), 'not_approved');
    const owner = await service.accountForToken((await signUp(ctx, ADMIN, 'Owner')).token);
    await service.adminSetStatus(owner, account.id, 'approved');
    account = await service.accountForToken(token);
    const { pass } = service.issuePass(account);
    const payload = readPass(service.passKey, pass, ctx.clock.now);
    assert.equal(payload.sub, account.id);
    assert.equal(payload.name, 'Kai');
  });

  await t.test('play stats add up across reports and keep the newest summary', async () => {
    const { service, clock } = ctx;
    const owner = await service.accountForToken((await signUp(ctx, ADMIN, 'Owner')).token);
    assert.equal(owner.status, 'approved');
    await service.report(owner, { event: 'start', build: 64, version: '0.11.17', summary: { stage: 3, hunterLevel: 2 } });
    clock.now += 300_000;
    await service.report(owner, { event: 'tick', build: 64, playSeconds: 300, summary: { stage: 5 } });
    await service.report(owner, { event: 'crash', build: 63, playSeconds: 60 });
    await service.report(owner, { event: 'start', build: 64 });
    const progress = await service.progressFor(owner);
    assert.equal(progress.sessions, 2);
    assert.equal(progress.playSeconds, 360);
    assert.equal(progress.crashes, 1);
    assert.equal(progress.build, 64);
    assert.equal(progress.version, '0.11.17');
    assert.deepEqual(progress.summary, { stage: 5, hunterLevel: 2 });
    await rejects(service.report(owner, { event: 'nope' }), 'bad_report');
  });

  await t.test('the studio page is for listed emails only and shows accounts with their stats', async () => {
    const { service } = ctx;
    const tester = await service.accountForToken((await signUp(ctx, 'kai@example.com', 'Kai')).token);
    await rejects(service.adminOverview(tester), 'not_admin');
    await rejects(service.adminSetOpenEntry(tester, true), 'not_admin');
    await rejects(service.adminSetStatus(tester, tester.id, 'approved'), 'not_admin');
    const owner = await service.accountForToken((await signUp(ctx, ADMIN, 'Owner')).token);
    await service.report(owner, { event: 'start', summary: { stage: 30 } });
    const overview = await service.adminOverview(owner);
    assert.equal(overview.accounts.length, 2);
    assert.equal(overview.openEntry, false);
    assert.equal(overview.accounts.find((a) => a.email === 'kai@example.com').progress, null);
    assert.equal(overview.stageReach.find((band) => band.stage === 25).testers, 1);
    assert.equal(overview.stageReach.find((band) => band.stage === 50).testers, 0);
    await rejects(service.adminSetStatus(owner, owner.id, 'removed'), 'self');
    await rejects(service.adminSetStatus(owner, 'x', 'approved'), 'bad_id');
  });

  await t.test('with open entry on, new sign-ups get a place at once', async () => {
    const { service } = ctx;
    const owner = await service.accountForToken((await signUp(ctx, ADMIN, 'Owner')).token);
    await service.adminSetOpenEntry(owner, true);
    assert.equal((await signUp(ctx, 'kai@example.com')).account.status, 'approved');
    await service.adminSetOpenEntry(owner, false);
    assert.equal((await signUp(ctx, 'mo@example.com')).account.status, 'waiting');
  });

  await t.test('taking a place away signs the account out and blocks new codes', async () => {
    const { service } = ctx;
    const owner = await service.accountForToken((await signUp(ctx, ADMIN, 'Owner')).token);
    const { token, account } = await signUp(ctx, 'kai@example.com');
    await service.adminSetStatus(owner, account.id, 'removed');
    assert.equal(await service.accountForToken(token), null);
    assert.deepEqual(await service.requestCode({ email: 'kai@example.com' }), { sent: false });
    assert.deepEqual(await service.requestCode({ email: 'kai@example.com', signup: { hunterName: 'Kai', ageOk: true } }), { sent: false });
  });

  await t.test('deleting an account removes every trace of it', async () => {
    const { service, pool } = ctx;
    const owner = await service.accountForToken((await signUp(ctx, ADMIN, 'Owner')).token);
    await service.report(owner, { event: 'start' });
    await service.deleteAccount(owner);
    for (const table of ['pt_accounts', 'pt_sessions', 'pt_progress', 'pt_login_codes']) {
      assert.equal((await pool.query(`SELECT count(*)::int AS n FROM ${table}`)).rows[0].n, 0, table);
    }
  });

  await t.test('cleanup clears old codes and sessions and can run twice', async () => {
    const { service, pool, clock } = ctx;
    await signUp(ctx, 'kai@example.com');
    clock.now += 31 * 86400_000;
    await service.cleanup();
    await service.cleanup();
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM pt_sessions')).rows[0].n, 0);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM pt_login_codes')).rows[0].n, 0);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM pt_accounts')).rows[0].n, 1);
    await service.init();
  });
});

test('entry can start open until the studio switch says otherwise', { skip: !databaseUrl }, async () => {
  const ctx = await makeService({ openByDefault: true });
  assert.equal(await ctx.service.openEntry(), true);
  assert.equal((await signUp(ctx, 'open@example.com', 'Open Door')).account.status, 'approved');
  const owner = (await signUp(ctx, ADMIN, 'Owner')).account;
  await ctx.service.adminSetOpenEntry(await ctx.service.accountForToken((await signUp(ctx, ADMIN, 'Owner')).token), false);
  assert.equal(await ctx.service.openEntry(), false);
  await ctx.pool.end();
});
