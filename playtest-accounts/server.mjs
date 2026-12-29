// Stand-alone server for playtest accounts. Settings come from the
// environment; see README.md.
import http from 'node:http';
import pg from 'pg';
import { BuildSource } from './builds.mjs';
import { loadPassKey, loadPassKeyFromSeed } from './core.mjs';
import { discordFromEnv } from './discord.mjs';
import { playtestHandler } from './http.mjs';
import { memoryMailer, offMailer, resendMailer } from './mailer.mjs';
import { PlaytestService } from './service.mjs';

const env = process.env;
const preview = env.PLAYTEST_PREVIEW === 'true';
if (!env.DATABASE_URL) throw new Error('DATABASE_URL is not set.');
if (!env.PLAYTEST_SECRET) throw new Error('PLAYTEST_SECRET is not set.');
if (!env.PLAYTEST_PASS_PRIVATE_KEY && !env.PLAYTEST_PASS_SEED) throw new Error('Set PLAYTEST_PASS_PRIVATE_KEY or PLAYTEST_PASS_SEED.');
if (preview && env.RESEND_API_KEY) throw new Error('PLAYTEST_PREVIEW shows login codes on the page, so it cannot be used with real email.');
if (preview && env.RENDER) throw new Error('PLAYTEST_PREVIEW is for a local machine only: it would let anyone log in as anyone.');

const pool = new pg.Pool({
  connectionString: env.PLAYTEST_DATABASE_URL || env.DATABASE_URL, max: 3, idleTimeoutMillis: 15_000, connectionTimeoutMillis: 10_000,
  ssl: env.DATABASE_SSL === 'require' ? { rejectUnauthorized: true } : undefined
});
const mailer = env.RESEND_API_KEY
  ? resendMailer({ apiKey: env.RESEND_API_KEY, from: env.PLAYTEST_MAIL_FROM })
  : preview ? memoryMailer() : offMailer();
if (mailer.kind === 'off') console.warn('No RESEND_API_KEY: nobody can log in until an email service is connected.');
const service = new PlaytestService({
  pool, mailer,
  secret: env.PLAYTEST_SECRET,
  passKey: env.PLAYTEST_PASS_PRIVATE_KEY ? loadPassKey(env.PLAYTEST_PASS_PRIVATE_KEY) : loadPassKeyFromSeed(env.PLAYTEST_PASS_SEED),
  adminEmails: (env.PLAYTEST_ADMIN_EMAILS || '').split(','),
  dailyMailCap: Number(env.PLAYTEST_DAILY_MAIL_CAP || 90),
  openByDefault: env.PLAYTEST_OPEN_ENTRY === 'true',
  discord: discordFromEnv(env, env.PLAYTEST_SECRET)
});
await service.init();
setInterval(() => service.cleanup().catch((error) => console.error('Playtest cleanup failed:', error.message)), 3600_000).unref();

const builds = env.PLAYTEST_GITHUB_TOKEN
  ? new BuildSource({
    token: env.PLAYTEST_GITHUB_TOKEN,
    repo: env.PLAYTEST_GITHUB_REPO || 'Goofylagaming/primalbound-playtest',
    tag: env.PLAYTEST_GITHUB_TAG || 'unreal-playtest'
  })
  : null;
if (!builds) console.warn('No PLAYTEST_GITHUB_TOKEN: the tester app cannot download builds from here yet.');

const handle = playtestHandler({ service, builds, secureCookies: env.PLAYTEST_INSECURE_COOKIES !== 'true', preview });
const server = http.createServer(async (req, res) => {
  if (await handle(req, res)) return;
  if (req.url === '/') { res.writeHead(302, { Location: '/playtest' }); res.end(); return; }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
});
const port = Number(env.PORT || 3000);
server.listen(port, () => console.log(`Playtest accounts listening on ${port}${preview ? ' (preview: codes shown on the page)' : ''}`));
process.on('SIGTERM', () => server.close(() => pool.end().then(() => process.exit(0))));
