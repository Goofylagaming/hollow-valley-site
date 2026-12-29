// HTTP layer for playtest accounts. `playtestHandler` returns a function
// (req, res) => Promise<boolean> that answers /playtest pages and
// /api/playtest calls and returns false for anything else, so it can run on
// its own (server.mjs) or be mounted inside another Node server.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { clearedCookie, hashSession, rateLimiter, sessionCookie, tokenFromBearer, tokenFromCookie } from './core.mjs';
import { PlaytestError } from './service.mjs';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const defaultAppFile = path.join(path.dirname(fileURLToPath(import.meta.url)), 'app', 'PrimalboundPlaytest.exe');
const PAGES = {
  '/playtest': 'playtest.html',
  '/playtest/admin': 'admin.html',
  '/playtest/privacy': 'privacy.html',
  '/playtest/app.css': 'app.css',
  '/playtest/app.js': 'app.js',
  '/playtest/admin.js': 'admin.js'
};
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
const MAX_BODY = 8 * 1024;

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new PlaytestError(413, 'too_large', 'Request too large.');
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
    return value;
  } catch {
    throw new PlaytestError(400, 'bad_json', 'The request could not be read.');
  }
}

export function playtestHandler({ service, builds = null, secureCookies = true, preview = false, trustProxy = true, appFile = defaultAppFile }) {
  const cookieOptions = { secure: secureCookies };
  const codeLimit = rateLimiter(10, 10 * 60_000);    // code requests per address
  const verifyLimit = rateLimiter(30, 10 * 60_000);  // code guesses per address
  const reportLimit = rateLimiter(120, 10 * 60_000); // game reports per address
  const fileLimit = rateLimiter(600, 10 * 60_000);   // build file links per account
  const linkLimit = rateLimiter(20, 10 * 60_000);    // Discord link trips per address
  const showCodes = preview && service.mailer.kind === 'memory';

  const send = (res, status, body, headers = {}) => {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff', ...headers
    });
    res.end(JSON.stringify(body));
  };
  const addressOf = (req) => {
    const forwarded = trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() : '';
    return forwarded || req.socket.remoteAddress || 'unknown';
  };
  // Browsers send Origin on every POST and DELETE. A request that carries one
  // must come from this site's own pages.
  const originOk = (req) => {
    const origin = req.headers.origin;
    if (!origin) return true;
    try { return new URL(origin).host === req.headers.host; } catch { return false; }
  };

  async function signedIn(req, { needOrigin }) {
    const bearer = tokenFromBearer(req.headers.authorization);
    const cookie = bearer ? null : tokenFromCookie(req.headers.cookie, cookieOptions);
    if (cookie && needOrigin && !req.headers.origin) throw new PlaytestError(403, 'origin', 'Request blocked.');
    const token = bearer || cookie;
    const account = await service.accountForToken(token);
    if (!account) throw new PlaytestError(401, 'signed_out', 'Please log in.');
    return { account, token };
  }

  let buildCheck = null;
  async function api(req, res, route, query) {
    const method = req.method;
    const write = method === 'POST' || method === 'DELETE';
    if (write && !originOk(req)) throw new PlaytestError(403, 'origin', 'Request blocked.');
    const key = `${method} ${route}`;
    const ip = addressOf(req);

    switch (key) {
      case 'GET health': {
        const health = { ok: true, mail: service.mailer.kind, preview: showCodes, builds: Boolean(builds), discord: Boolean(service.discord),
          database: process.env.PLAYTEST_DATABASE_URL ? 'lasting' : 'temporary' };
        // ?check=1 also says whether the build key works: how many files it sees and whether
        // GitHub hands out a signed link. Numbers only, and at most one look a minute.
        if (builds && query.get('check') === '1') {
          if (!buildCheck || Date.now() - buildCheck.at > 60_000) {
            const found = { at: Date.now(), buildFiles: 0, buildLink: false };
            try {
              const files = await builds.list();
              found.buildFiles = files.length;
              const first = files.find((file) => file.name === 'playtest.txt') || files[0];
              if (first) found.buildLink = /^https:\/\//.test(await builds.link(first.name));
            } catch (error) { console.error('Playtest build check failed:', error.message); }
            buildCheck = found;
          }
          health.buildFiles = buildCheck.buildFiles;
          health.buildLink = buildCheck.buildLink;
        }
        return send(res, 200, health);
      }
      case 'GET pass-key': return send(res, 200, { algorithm: 'ed25519', publicKey: service.passKey.publicKeyRaw });

      case 'POST signup':
      case 'POST login': {
        if (!codeLimit(ip)) throw new PlaytestError(429, 'slow_down', 'Too many tries. Please wait a few minutes.');
        const body = await readJson(req);
        const signup = route === 'signup'
          ? { hunterName: body.hunterName, ageOk: body.ageOk, newsOptIn: body.newsOptIn } : null;
        const result = await service.requestCode({ email: body.email, signup });
        const answer = { ok: true };
        if (showCodes && result.sent) answer.previewCode = service.mailer.codes.get(String(body.email).trim().toLowerCase());
        return send(res, 200, answer);
      }
      case 'POST verify': {
        if (!verifyLimit(ip)) throw new PlaytestError(429, 'slow_down', 'Too many tries. Please wait a few minutes.');
        const body = await readJson(req);
        const kind = body.kind === 'app' ? 'app' : 'web';
        const result = await service.verifyCode({ email: body.email, code: body.code, kind });
        if (kind === 'app') return send(res, 200, { ok: true, token: result.token, days: result.days, account: result.account });
        return send(res, 200, { ok: true, account: result.account },
          { 'Set-Cookie': sessionCookie(result.token, { ...cookieOptions, days: result.days }) });
      }
      case 'GET me': {
        const { account } = await signedIn(req, { needOrigin: false });
        return send(res, 200, { account: service.describe(account), progress: await service.progressFor(account),
          discord: await service.discordView(account),
          appDownload: account.status === 'approved' && fs.existsSync(appFile) });
      }
      // The tester app itself, for accounts with a place. It holds no key: its login is the lock.
      case 'GET app': {
        const { account } = await signedIn(req, { needOrigin: false });
        service.requireApproved(account);
        if (!fs.existsSync(appFile)) throw new PlaytestError(404, 'no_app', 'The playtest app is not available yet.');
        const body = fs.readFileSync(appFile);
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': body.length,
          'Content-Disposition': 'attachment; filename="PrimalboundPlaytest.exe"', 'Cache-Control': 'private, no-store',
          'X-Content-Type-Options': 'nosniff' });
        res.end(body);
        return undefined;
      }
      case 'POST logout': {
        const { token } = await signedIn(req, { needOrigin: true });
        await service.logout(token);
        return send(res, 200, { ok: true }, { 'Set-Cookie': clearedCookie(cookieOptions) });
      }
      case 'POST news': {
        const { account } = await signedIn(req, { needOrigin: true });
        await service.setNews(account, (await readJson(req)).newsOptIn);
        return send(res, 200, { ok: true });
      }
      case 'DELETE account': {
        const { account } = await signedIn(req, { needOrigin: true });
        await service.deleteAccount(account);
        return send(res, 200, { ok: true }, { 'Set-Cookie': clearedCookie(cookieOptions) });
      }
      case 'POST pass': {
        const { account } = await signedIn(req, { needOrigin: true });
        return send(res, 200, { ok: true, ...service.issuePass(account) });
      }
      case 'POST progress': {
        if (!reportLimit(ip)) throw new PlaytestError(429, 'slow_down', 'Too many reports.');
        const pass = req.headers['x-playtest-pass'];
        let account;
        if (typeof pass === 'string' && pass) {
          account = await service.accountForPass(pass);
          if (!account) throw new PlaytestError(401, 'bad_pass', 'Open the Primalbound Playtest app to renew your pass.');
        } else ({ account } = await signedIn(req, { needOrigin: true }));
        return send(res, 200, await service.report(account, await readJson(req)));
      }
      // The tester app asks for the file list, then for one short-lived link per file.
      case 'GET build/files':
      case 'GET build/file': {
        const { account } = await signedIn(req, { needOrigin: false });
        service.requireApproved(account);
        if (!builds) throw new PlaytestError(503, 'no_builds', 'Downloads are not switched on yet.');
        try {
          if (route === 'build/files') return send(res, 200, { files: await builds.list() });
          if (!fileLimit(account.id)) throw new PlaytestError(429, 'slow_down', 'Too many downloads. Please wait a few minutes.');
          const location = await builds.link(query.get('name'));
          res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' });
          return res.end();
        } catch (error) {
          if (error instanceof PlaytestError) throw error;
          console.error('Playtest build source failed:', error.message);
          throw new PlaytestError(502, 'builds_down', 'The download server could not be reached. Please try again in a few minutes.');
        }
      }
      // "Link Discord": a trip to Discord's own consent page and back. Both
      // steps are plain page loads, so they answer with a redirect, never JSON.
      case 'GET discord/start':
      case 'GET discord/callback': {
        const back = (result) => { res.writeHead(302, { Location: `/playtest?discord=${result}`, 'Cache-Control': 'no-store' }); res.end(); };
        if (!service.discord) return back('off');
        if (!linkLimit(ip)) return back('slow');
        const token = tokenFromCookie(req.headers.cookie, cookieOptions);
        const account = await service.accountForToken(token);
        if (!account) return back('login');
        if (account.status !== 'approved') return back('no_place');
        const sessionKey = hashSession(token);
        if (route === 'discord/start') {
          res.writeHead(302, { Location: service.discord.authorizeUrl(sessionKey), 'Cache-Control': 'no-store' });
          return res.end();
        }
        if (!service.discord.stateOk(sessionKey, query.get('state'))) return back('expired');
        if (query.get('error')) return back('cancelled');
        try {
          const user = await service.discord.identify(query.get('code'));
          const result = await service.linkDiscord(account, user);
          return back(result.state === 'not_in_server' ? 'join' : 'linked');
        } catch (error) {
          if (error instanceof PlaytestError && error.code === 'discord_taken') return back('taken');
          console.error('Discord link failed:', error.message);
          return back('failed');
        }
      }
      case 'POST discord/unlink': {
        const { account } = await signedIn(req, { needOrigin: true });
        return send(res, 200, { ok: true, ...(await service.unlinkDiscord(account)) });
      }
      case 'POST admin/discord-setup': {
        const { account } = await signedIn(req, { needOrigin: true });
        return send(res, 200, await service.adminDiscordSetup(account));
      }
      case 'POST admin/discord-block': {
        const { account } = await signedIn(req, { needOrigin: true });
        const body = await readJson(req);
        return send(res, 200, await service.adminDiscordBlock(account, body.id, body.blocked));
      }
      case 'GET admin/overview': {
        const { account } = await signedIn(req, { needOrigin: false });
        return send(res, 200, await service.adminOverview(account));
      }
      case 'POST admin/status': {
        const { account } = await signedIn(req, { needOrigin: true });
        const body = await readJson(req);
        return send(res, 200, await service.adminSetStatus(account, body.id, body.status));
      }
      case 'POST admin/open-entry': {
        const { account } = await signedIn(req, { needOrigin: true });
        return send(res, 200, await service.adminSetOpenEntry(account, (await readJson(req)).open));
      }
      default:
        return send(res, 404, { error: 'not_found', message: 'Not found.' });
    }
  }

  return async function handle(req, res) {
    const url = new URL(req.url, 'http://local');
    const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/$/, '') : url.pathname;
    if (pathname.startsWith('/api/playtest/')) {
      try {
        await api(req, res, pathname.slice('/api/playtest/'.length), url.searchParams);
      } catch (error) {
        if (error instanceof PlaytestError) send(res, error.status, { error: error.code, message: error.message });
        else {
          console.error('Playtest API error:', error);
          send(res, 500, { error: 'server', message: 'Something went wrong on our side. Please try again.' });
        }
      }
      return true;
    }
    const file = PAGES[pathname];
    if (file && (req.method === 'GET' || req.method === 'HEAD')) {
      const body = fs.readFileSync(path.join(publicDir, file));
      res.writeHead(200, {
        'Content-Type': TYPES[path.extname(file)], 'Cache-Control': 'no-cache',
        'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'same-origin', 'X-Robots-Tag': preview ? 'noindex' : 'all'
      });
      res.end(req.method === 'HEAD' ? undefined : body);
      return true;
    }
    return false;
  };
}
