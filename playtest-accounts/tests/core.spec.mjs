import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanCode, cleanEmail, cleanHunterName, cleanReport, hashCode, loadPassKey, loadPassKeyFromSeed, newCode, newPassKeyPair,
  rateLimiter, readPass, sessionCookie, signPass, tokenFromBearer, tokenFromCookie, newSessionToken
} from '../core.mjs';

test('emails are trimmed, kept as typed and compared in lower case', () => {
  assert.deepEqual(cleanEmail('  Josh@Example.com '), { email: 'Josh@Example.com', lower: 'josh@example.com' });
  for (const bad of ['', 'a@b', 'no-at.example.com', 'two@@example.com', 'a b@example.com', 'x@example..com', 5, null, 'a@example.com\nBcc: x@y.com']) {
    assert.equal(cleanEmail(bad), null, String(bad));
  }
});

test('hunter names allow plain names and refuse markup', () => {
  assert.equal(cleanHunterName('  Trail   Warden '), 'Trail Warden');
  for (const bad of ['ab', '1abc', '<b>x</b>', 'x'.repeat(25), 'name!', 'trail_']) assert.equal(cleanHunterName(bad), null, bad);
  assert.equal(cleanHunterName('Rex_99'), 'Rex_99');
});

test('codes are six digits and their hash is tied to the email', () => {
  for (let i = 0; i < 200; i += 1) assert.match(newCode(), /^\d{6}$/);
  assert.equal(cleanCode('123 456'), '123456');
  assert.equal(cleanCode('12345'), null);
  const secret = 's'.repeat(32);
  assert.notEqual(hashCode(secret, 'a@example.com', '123456'), hashCode(secret, 'b@example.com', '123456'));
  assert.equal(hashCode(secret, 'a@example.com', '123456').length, 64);
});

test('session tokens travel by cookie or bearer header', () => {
  const token = newSessionToken();
  assert.equal(tokenFromCookie(`other=1; ${sessionCookie(token).split(';')[0]}`), token);
  assert.match(sessionCookie(token), /HttpOnly; SameSite=Lax; Max-Age=\d+; Secure$/);
  assert.equal(tokenFromCookie('__Host-pt_session=short'), null);
  assert.equal(tokenFromBearer(`Bearer ${token}`), token);
  assert.equal(tokenFromBearer(token), null);
});

test('a game pass verifies with its key, and fails when changed, expired or signed by another key', () => {
  const key = loadPassKey(newPassKeyPair().privateKey);
  const now = Date.parse('2026-12-28T00:00:00Z');
  const { pass, expiresAt } = signPass(key, { accountId: 'acc-1', hunterName: 'Rex', now });
  assert.equal(expiresAt, '2027-01-11T00:00:00.000Z');
  assert.equal(readPass(key, pass, now).sub, 'acc-1');
  assert.equal(readPass(key, pass, now + 15 * 86400_000), null);
  const [body, signature] = pass.split('.');
  const forged = Buffer.from(JSON.stringify({ v: 1, sub: 'acc-2', exp: 9999999999 })).toString('base64url');
  assert.equal(readPass(key, `${forged}.${signature}`, now), null);
  assert.equal(readPass(loadPassKey(newPassKeyPair().privateKey), pass, now), null);
  assert.equal(readPass(key, `${body}.${signature}.x`, now), null);
  assert.equal(Buffer.from(key.publicKeyRaw, 'base64').length, 32);
});

test('play reports keep only known whole-number fields and cap the time added', () => {
  const report = cleanReport({
    event: 'tick', build: 64, version: '0.11.17', playSeconds: 99999,
    summary: { stage: 12, hunterLevel: 7.5, questsDone: -1, note: '<script>', bossesBeaten: 3 }
  });
  assert.deepEqual(report, { event: 'tick', build: 64, version: '0.11.17', playSeconds: 900, summary: { stage: 12, bossesBeaten: 3 } });
  assert.equal(cleanReport({ event: 'hack' }), null);
  assert.equal(cleanReport(null), null);
  assert.equal(cleanReport({ event: 'start', version: 'x'.repeat(40) }).version, '');
});

test('the address limiter blocks after the limit and opens again later', () => {
  const allow = rateLimiter(2, 1000);
  assert.equal(allow('a', 0), true);
  assert.equal(allow('a', 1), true);
  assert.equal(allow('a', 2), false);
  assert.equal(allow('b', 2), true);
  assert.equal(allow('a', 1001), true);
});

test('a pass key made from a seed is the same every start and differs per seed', () => {
  const a = loadPassKeyFromSeed('a'.repeat(40));
  const again = loadPassKeyFromSeed('a'.repeat(40));
  const b = loadPassKeyFromSeed('b'.repeat(40));
  assert.equal(a.publicKeyRaw, again.publicKeyRaw);
  assert.notEqual(a.publicKeyRaw, b.publicKeyRaw);
  const { pass } = signPass(a, { accountId: 'acc-1', hunterName: 'Rex' });
  assert.equal(readPass(again, pass).sub, 'acc-1');
  assert.equal(readPass(b, pass), null);
  assert.throws(() => loadPassKeyFromSeed('short'));
});
