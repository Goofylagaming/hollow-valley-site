// Test helpers: a service on a real Postgres (PLAYTEST_TEST_DATABASE_URL),
// with a clock the test controls and a mailer that keeps codes in memory.
import http from 'node:http';
import pg from 'pg';
import { loadPassKey, newPassKeyPair } from '../core.mjs';
import { playtestHandler } from '../http.mjs';
import { memoryMailer } from '../mailer.mjs';
import { PlaytestService } from '../service.mjs';

export const databaseUrl = process.env.PLAYTEST_TEST_DATABASE_URL;
export const ADMIN = 'owner@studio.test';

export async function makeService(options = {}) {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 4 });
  await pool.query('DROP TABLE IF EXISTS pt_discord_links,pt_progress,pt_sessions,pt_login_codes,pt_accounts,pt_settings,pt_mail_days CASCADE');
  const clock = { now: Date.parse('2026-12-28T12:00:00Z') };
  const mailer = memoryMailer();
  const service = new PlaytestService({
    pool, mailer, secret: 'test-secret-test-secret-test-secret-1234', passKey: loadPassKey(newPassKeyPair().privateKey),
    adminEmails: [ADMIN], now: () => clock.now, ...options
  });
  await service.init();
  return { service, pool, mailer, clock };
}

export async function signUp(ctx, email, hunterName = 'Test Hunter', kind = 'web') {
  await ctx.service.requestCode({ email, signup: { hunterName, ageOk: true, newsOptIn: false } });
  return ctx.service.verifyCode({ email, code: ctx.mailer.take(email), kind });
}

export async function serve(ctx, options = {}) {
  const handle = playtestHandler({ service: ctx.service, secureCookies: false, trustProxy: false, appFile: '/nonexistent/app.exe', ...options });
  const server = http.createServer(async (req, res) => {
    if (!(await handle(req, res))) { res.writeHead(404); res.end(); }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, route, { body, cookie, bearer, origin = base } = {}) => {
    const headers = {};
    if (body) headers['Content-Type'] = 'application/json';
    if (cookie) headers.Cookie = cookie;
    if (bearer) headers.Authorization = `Bearer ${bearer}`;
    if (origin && method !== 'GET') headers.Origin = origin;
    const response = await fetch(`${base}${route}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* a page */ }
    const setCookie = response.headers.get('set-cookie');
    return { status: response.status, json, text, headers: response.headers, cookie: setCookie ? setCookie.split(';')[0] : null };
  };
  return { base, call, close: () => new Promise((resolve) => server.close(resolve)) };
}
