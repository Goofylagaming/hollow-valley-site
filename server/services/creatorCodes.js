"use strict";
// Creator codes: a word a creator shares, such as ROARWITHKIRI, that gives each
// player Valley Coin once. Staff set the coins, how many players can use it and
// when it ends, so the most a code can cost is known before it is shared.
//
// Off unless CREATOR_CODES_ENABLED=1. Payouts also need the automation service
// to know the "creatorcode" reward key, so update that service first.
const { randomUUID } = require("node:crypto");
const { db } = require("../db");

const STEAM_ID = /^\d{17}$/;
const CODE = /^[A-Z0-9]{4,24}$/;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MAX_AMOUNT = 5_000;
const MAX_USES = 1_000;
const MAX_WRONG_PER_HOUR = 10;

db.exec(`
  CREATE TABLE IF NOT EXISTS creator_codes (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    creator TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK (amount > 0),
    max_uses INTEGER NOT NULL CHECK (max_uses > 0),
    ends_at_ms INTEGER NOT NULL,
    stopped_at_ms INTEGER,
    created_by TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS creator_code_uses (
    id TEXT PRIMARY KEY,
    code_id TEXT NOT NULL REFERENCES creator_codes(id),
    steam_id TEXT NOT NULL,
    amount INTEGER NOT NULL,
    used_at_ms INTEGER NOT NULL,
    reward_status TEXT NOT NULL CHECK (reward_status IN ('pending','paid','failed')),
    reward_error TEXT,
    UNIQUE (code_id, steam_id)
  );
`);

const enabled = (env = process.env) => env.CREATOR_CODES_ENABLED === "1";
function reject(message, status = 400) { throw Object.assign(new Error(message), { status }); }
const clean = (code) => String(code || "").trim().toUpperCase();
const whole = (value, max) => Number.isSafeInteger(value) && value >= 1 && value <= max;

function create({ code, creator, amount, maxUses, days, by }, { now = Date.now(), env = process.env } = {}) {
  if (!enabled(env)) reject("Creator codes are off. Website setting needed: CREATOR_CODES_ENABLED=1.", 503);
  const word = clean(code);
  const name = String(creator || "").trim();
  if (!CODE.test(word)) reject("Use 4 to 24 letters and numbers for the code.");
  if (!name || name.length > 40) reject("Creator needs 1 to 40 characters.");
  if (!whole(amount, MAX_AMOUNT)) reject(`Coins for each player must be 1 to ${MAX_AMOUNT.toLocaleString("en-AU")}.`);
  if (!whole(maxUses, MAX_USES)) reject(`The number of players must be 1 to ${MAX_USES.toLocaleString("en-AU")}.`);
  if (!whole(days, 365)) reject("The code can run for 1 to 365 days.");
  if (db.prepare("SELECT 1 FROM creator_codes WHERE code=?").get(word)) reject("That code has been used before. Choose another.", 409);
  const id = randomUUID();
  db.prepare("INSERT INTO creator_codes (id, code, creator, amount, max_uses, ends_at_ms, created_by, created_at_ms) VALUES (?,?,?,?,?,?,?,?)")
    .run(id, word, name, amount, maxUses, now + days * DAY_MS, String(by || "staff"), now);
  return { id, code: word, creator: name, amount, maxUses };
}
function stop(id, { now = Date.now() } = {}) {
  if (!db.prepare("UPDATE creator_codes SET stopped_at_ms=? WHERE id=? AND stopped_at_ms IS NULL").run(now, String(id)).changes) reject("That code has already stopped.", 409);
}

// Wrong guesses per player, so codes can't be found by trying words.
const wrong = new Map();
function recentWrong(steamId, now) {
  const times = (wrong.get(steamId) || []).filter((t) => now - t < HOUR_MS);
  if (times.length) wrong.set(steamId, times); else wrong.delete(steamId);
  return times;
}
function redeem({ steamId, code }, { now = Date.now(), env = process.env } = {}) {
  if (!enabled(env)) reject("Creator codes aren't open yet.", 503);
  const player = String(steamId || "");
  if (!STEAM_ID.test(player)) reject("Sign in with Steam first.", 403);
  const tries = recentWrong(player, now);
  if (tries.length >= MAX_WRONG_PER_HOUR) reject("Too many wrong codes. Try again in an hour.", 429);
  db.exec("BEGIN IMMEDIATE");
  try {
    const row = db.prepare("SELECT * FROM creator_codes WHERE code=?").get(clean(code));
    if (!row) { wrong.set(player, [...tries, now]); reject("That code doesn't exist. Check the spelling.", 404); }
    if (db.prepare("SELECT 1 FROM creator_code_uses WHERE code_id=? AND steam_id=?").get(row.id, player)) reject("You've already used this code.", 409);
    if (row.stopped_at_ms || row.ends_at_ms <= now) reject("This code has ended.", 410);
    if (db.prepare("SELECT COUNT(*) AS n FROM creator_code_uses WHERE code_id=?").get(row.id).n >= row.max_uses) reject("Every use of this code has been claimed.", 410);
    db.prepare("INSERT INTO creator_code_uses (id, code_id, steam_id, amount, used_at_ms, reward_status) VALUES (?,?,?,?,?,'pending')")
      .run(randomUUID(), row.id, player, row.amount, now);
    db.exec("COMMIT");
    return { amount: row.amount, creator: row.creator };
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}

function staffList({ now = Date.now(), env = process.env } = {}) {
  const rows = db.prepare(`SELECT c.*, COUNT(u.id) AS uses, COALESCE(SUM(u.reward_status='paid'),0) AS paid, COALESCE(SUM(u.reward_status='failed'),0) AS failed
    FROM creator_codes c LEFT JOIN creator_code_uses u ON u.code_id=c.id GROUP BY c.id ORDER BY c.created_at_ms DESC LIMIT 50`).all();
  return {
    enabled: enabled(env),
    codes: rows.map((r) => ({
      id: r.id, code: r.code, creator: r.creator, amount: r.amount, uses: r.uses, maxUses: r.max_uses, paid: r.paid, failed: r.failed,
      endsAt: new Date(r.ends_at_ms).toISOString(),
      state: r.stopped_at_ms ? "stopped" : r.ends_at_ms <= now ? "ended" : r.uses >= r.max_uses ? "all used" : "running",
    })),
  };
}

// Pays new uses and retries failed ones. The reward key makes a repeat safe.
async function payPending(credit) {
  for (const u of db.prepare("SELECT id, steam_id, amount FROM creator_code_uses WHERE reward_status IN ('pending','failed') ORDER BY reward_status='failed', used_at_ms LIMIT 20").all()) {
    try {
      await credit({ steamId: u.steam_id, amount: u.amount, rewardKey: `creatorcode:${u.id}` });
      db.prepare("UPDATE creator_code_uses SET reward_status='paid', reward_error=NULL WHERE id=?").run(u.id);
    } catch (error) {
      db.prepare("UPDATE creator_code_uses SET reward_status='failed', reward_error=? WHERE id=?").run(String(error.message).slice(0, 200), u.id);
    }
  }
}
function start({ credit, intervalMs = 30_000, env = process.env } = {}) {
  if (!enabled(env)) return null;
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try { await payPending(credit); }
    catch (error) { console.warn("[creator-codes]", error.message); }
    finally { running = false; }
  }, intervalMs);
  timer.unref?.();
  return timer;
}

module.exports = { enabled, create, stop, redeem, staffList, payPending, start };
