// Pure helpers for playtest accounts: validation, codes, tokens and the signed
// game pass. Nothing here touches the network or the database.
import {
  createHash, createHmac, createPrivateKey, createPublicKey, generateKeyPairSync,
  randomBytes, randomInt, randomUUID, sign as cryptoSign, timingSafeEqual, verify as cryptoVerify
} from 'node:crypto';

export const CODE_MINUTES = 10;
export const CODE_MAX_ATTEMPTS = 5;
export const CODES_PER_HOUR = 5;
export const WEB_SESSION_DAYS = 30;
export const APP_SESSION_DAYS = 30;
export const PASS_DAYS = 14;
export const SESSION_COOKIE = '__Host-pt_session';
export const DEV_SESSION_COOKIE = 'pt_session';

const EMAIL_PATTERN = /^[^\s@<>()",;:\\]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;
const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9 _-]{1,22}[A-Za-z0-9]$/;

export function cleanEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim();
  if (email.length < 6 || email.length > 254 || !EMAIL_PATTERN.test(email)) return null;
  return { email, lower: email.toLowerCase() };
}

export function cleanHunterName(value) {
  if (typeof value !== 'string') return null;
  const name = value.trim().replace(/\s+/g, ' ');
  return NAME_PATTERN.test(name) ? name : null;
}

export function newAccountId() { return randomUUID(); }

export function newCode() { return String(randomInt(0, 1_000_000)).padStart(6, '0'); }

export function cleanCode(value) {
  if (typeof value !== 'string') return null;
  const digits = value.replace(/[\s-]/g, '');
  return /^\d{6}$/.test(digits) ? digits : null;
}

// Codes are stored only as a keyed hash tied to the email, so a database copy
// alone cannot be used to log in.
export function hashCode(secret, emailLower, code) {
  return createHmac('sha256', secret).update(`code:${emailLower}:${code}`).digest('hex');
}

export function sameHash(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

export function newSessionToken() { return randomBytes(32).toString('base64url'); }
export function hashSession(token) { return createHash('sha256').update(token).digest('hex'); }
export function validSessionToken(token) { return typeof token === 'string' && /^[A-Za-z0-9_-]{43}$/.test(token); }

export function sessionCookie(token, { secure = true, days = WEB_SESSION_DAYS } = {}) {
  const name = secure ? SESSION_COOKIE : DEV_SESSION_COOKIE;
  return `${name}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${days * 86400}${secure ? '; Secure' : ''}`;
}
export function clearedCookie({ secure = true } = {}) {
  const name = secure ? SESSION_COOKIE : DEV_SESSION_COOKIE;
  return `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}
export function tokenFromCookie(raw, { secure = true } = {}) {
  if (typeof raw !== 'string') return null;
  const prefix = `${secure ? SESSION_COOKIE : DEV_SESSION_COOKIE}=`;
  const entry = raw.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix));
  const token = entry ? entry.slice(prefix.length) : null;
  return validSessionToken(token) ? token : null;
}
export function tokenFromBearer(raw) {
  if (typeof raw !== 'string' || !raw.startsWith('Bearer ')) return null;
  const token = raw.slice(7).trim();
  return validSessionToken(token) ? token : null;
}

// ---- Game pass -----------------------------------------------------------
// A pass is `<base64url JSON>.<base64url Ed25519 signature>`. The game holds
// only the public key, so it can check a pass offline but cannot make one.

export function newPassKeyPair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privateKey: privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
  };
}

export function loadPassKey(privateKeyBase64) {
  const privateKey = createPrivateKey({ key: Buffer.from(privateKeyBase64, 'base64'), type: 'pkcs8', format: 'der' });
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('The pass key must be an Ed25519 key.');
  const publicKey = createPublicKey(privateKey);
  // The last 32 bytes of the SPKI form are the raw key the game embeds.
  const raw = publicKey.export({ type: 'spki', format: 'der' }).subarray(-32);
  return { privateKey, publicKey, publicKeyRaw: raw.toString('base64') };
}

// Builds the same kind of key from a secret seed, so a host that can only
// generate a random string (Render's generateValue) can still hold the key.
export function loadPassKeyFromSeed(seedText) {
  if (typeof seedText !== 'string' || seedText.length < 32) throw new Error('The pass seed must be at least 32 characters.');
  const seed = createHash('sha256').update(`primalbound-playtest-pass:${seedText}`).digest();
  const der = Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]);
  return loadPassKey(der.toString('base64'));
}

export function signPass(key, { accountId, hunterName, now = Date.now(), days = PASS_DAYS }) {
  const payload = {
    v: 1,
    sub: accountId,
    name: hunterName,
    iat: Math.floor(now / 1000),
    exp: Math.floor(now / 1000) + days * 86400
  };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = cryptoSign(null, Buffer.from(body), key.privateKey).toString('base64url');
  return { pass: `${body}.${signature}`, expiresAt: new Date(payload.exp * 1000).toISOString() };
}

export function readPass(key, pass, now = Date.now()) {
  if (typeof pass !== 'string') return null;
  const [body, signature, extra] = pass.split('.');
  if (!body || !signature || extra !== undefined) return null;
  let ok = false;
  try { ok = cryptoVerify(null, Buffer.from(body), key.publicKey, Buffer.from(signature, 'base64url')); } catch { return null; }
  if (!ok) return null;
  let payload;
  try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { return null; }
  if (payload?.v !== 1 || typeof payload.sub !== 'string' || !Number.isInteger(payload.exp)) return null;
  return payload.exp * 1000 > now ? payload : null;
}

// ---- Play stats ----------------------------------------------------------
// Only these fields are kept, each a whole number within its range. Anything
// else the game sends is dropped, so the table cannot fill with junk.
export const SUMMARY_FIELDS = {
  stage: 100000,
  worldTier: 100,
  island: 100,
  land: 100,
  hunterLevel: 1000,
  totalSkillLevel: 100000,
  questsDone: 10000,
  worldTasksDone: 10000,
  storyChapter: 100,
  bossesBeaten: 100000,
  companions: 1000,
  deaths: 1000000
};
export const REPORT_EVENTS = ['start', 'tick', 'exit', 'crash'];
export const MAX_SECONDS_PER_REPORT = 15 * 60;

export function cleanSummary(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  for (const [field, max] of Object.entries(SUMMARY_FIELDS)) {
    const value = input[field];
    if (Number.isInteger(value) && value >= 0 && value <= max) out[field] = value;
  }
  return out;
}

export function cleanReport(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  if (!REPORT_EVENTS.includes(input.event)) return null;
  const build = Number.isInteger(input.build) && input.build >= 0 && input.build < 1_000_000 ? input.build : 0;
  const version = typeof input.version === 'string' && /^[0-9A-Za-z.+-]{1,24}$/.test(input.version) ? input.version : '';
  const seconds = Number.isInteger(input.playSeconds) && input.playSeconds > 0
    ? Math.min(input.playSeconds, MAX_SECONDS_PER_REPORT) : 0;
  return { event: input.event, build, version, playSeconds: seconds, summary: cleanSummary(input.summary) };
}

// In-memory limiter for requests per network address. Good enough for one
// server; the per-email limits live in the database.
export function rateLimiter(max, windowMs) {
  const counts = new Map();
  return (key, now = Date.now()) => {
    if (counts.size > 5000) for (const [k, v] of counts) if (v.reset <= now) counts.delete(k);
    const entry = counts.get(key);
    if (!entry || entry.reset <= now) { counts.set(key, { n: 1, reset: now + windowMs }); return true; }
    entry.n += 1;
    return entry.n <= max;
  };
}
