"use strict";
// Skin contests: players enter a Skin Studio design, everyone votes, and the
// best three win Valley Coin.
//
// Staff set the theme, dates and prizes. An entry is a copy of the colours at
// the time it was entered, so editing the design later changes nothing here.
// Names are written by players, so staff approve every entry before others see
// it. Vote counts stay hidden until voting ends.
//
// Each player gets one entry and one vote per contest, and can't vote for their
// own. Accounts made after voting opened can't vote.
//
// Off unless SKIN_CONTESTS_ENABLED=1. Prizes also need the automation service
// to know the "skincontest" reward key, so update that service first.
const { randomUUID } = require("node:crypto");
const { db } = require("../db");

const STEAM_ID = /^\d{17}$/;
const DAY_MS = 86_400_000;
const PLACES = 3;
const MAX_PRIZE = 20_000;
const MAX_ENTRIES = 200;
const ZONES = ["body", "markings", "flank", "underbelly", "detail1", "eyes", "teeth", "mouth", "claws", "maleDisplay"];

db.exec(`
  CREATE TABLE IF NOT EXISTS skin_contests (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    theme TEXT NOT NULL DEFAULT '',
    species TEXT,
    prizes TEXT NOT NULL,
    entries_end_ms INTEGER NOT NULL,
    voting_end_ms INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('running','finished','cancelled')),
    created_by TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS skin_contest_entries (
    id TEXT PRIMARY KEY,
    contest_id TEXT NOT NULL REFERENCES skin_contests(id),
    steam_id TEXT NOT NULL,
    author TEXT NOT NULL,
    preset_id TEXT NOT NULL,
    name TEXT NOT NULL,
    species TEXT NOT NULL,
    colours TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending','approved','rejected')),
    entered_at_ms INTEGER NOT NULL,
    reviewed_by TEXT,
    place INTEGER,
    votes INTEGER,
    prize INTEGER,
    reward_status TEXT CHECK (reward_status IN ('pending','paid','failed')),
    reward_error TEXT,
    UNIQUE (contest_id, steam_id)
  );
  CREATE TABLE IF NOT EXISTS skin_contest_votes (
    contest_id TEXT NOT NULL,
    steam_id TEXT NOT NULL,
    entry_id TEXT NOT NULL,
    voted_at_ms INTEGER NOT NULL,
    PRIMARY KEY (contest_id, steam_id)
  );
  CREATE INDEX IF NOT EXISTS idx_skin_contest_votes_entry ON skin_contest_votes (entry_id);
`);

const enabled = (env = process.env) => env.SKIN_CONTESTS_ENABLED === "1";
function reject(message, status = 400) { throw Object.assign(new Error(message), { status }); }
function needEnabled(env) { if (!enabled(env)) reject("Skin contests aren't open yet.", 503); }
function player(steamId) {
  const id = String(steamId || "");
  if (!STEAM_ID.test(id)) reject("Sign in with Steam first.", 403);
  return id;
}
function clean(value, max, label, { required = true } = {}) {
  const text = String(value ?? "").replace(/[\x00-\x1f\x7f]/g, " ").trim();
  if (required && !text) reject(`${label} is required.`);
  if (text.length > max) reject(`${label} can be up to ${max} characters.`);
  return text;
}
function transaction(fn) {
  db.exec("BEGIN IMMEDIATE");
  try { const result = fn(); db.exec("COMMIT"); return result; }
  catch (error) { db.exec("ROLLBACK"); throw error; }
}
const contestRow = (id) => db.prepare("SELECT * FROM skin_contests WHERE id=?").get(String(id || "")) || reject("That contest doesn't exist.", 404);
function phase(row, now) {
  if (row.status !== "running") return row.status;
  if (now < row.entries_end_ms) return "entries";
  return now < row.voting_end_ms ? "voting" : "counting";
}

function hex(colour) {
  const channel = (v) => Math.max(0, Math.min(255, Math.round((Number(v) || 0) * 255))).toString(16).padStart(2, "0");
  return `#${channel(colour?.r)}${channel(colour?.g)}${channel(colour?.b)}`;
}

function create({ title, theme, species, prizes, entryDays, votingDays, by }, { now = Date.now(), env = process.env } = {}) {
  needEnabled(env);
  const days = (value, label) => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 30) reject(`${label} must be 1 to 30 days.`);
    return n * DAY_MS;
  };
  const list = Array.isArray(prizes) ? prizes.map(Number) : [];
  if (!list.length || list.length > PLACES || list.some((p) => !Number.isSafeInteger(p) || p < 0 || p > MAX_PRIZE)) {
    reject(`Set 1 to ${PLACES} prizes, each from 0 to ${MAX_PRIZE.toLocaleString("en-AU")} coins.`);
  }
  if (list.some((p, i) => i && p > list[i - 1])) reject("A lower place can't win more than a higher one.");
  const name = clean(title, 60, "Title");
  const about = clean(theme, 300, "Theme", { required: false });
  const only = clean(species, 40, "Species", { required: false }) || null;
  const entriesEnd = now + days(entryDays, "Entry time");
  const votingEnd = entriesEnd + days(votingDays, "Voting time");
  const id = randomUUID();
  db.prepare(`INSERT INTO skin_contests (id, title, theme, species, prizes, entries_end_ms, voting_end_ms, status, created_by, created_at_ms)
    VALUES (?,?,?,?,?,?,?,'running',?,?)`).run(id, name, about, only, JSON.stringify(list), entriesEnd, votingEnd, String(by || "staff"), now);
  return publicContest(contestRow(id), { now });
}

function cancel(id) {
  const row = contestRow(id);
  if (!db.prepare("UPDATE skin_contests SET status='cancelled' WHERE id=? AND status='running'").run(row.id).changes) reject("That contest is already over.", 409);
}

// presets: the player's own saved skins, read from the automation service.
function enter({ contestId, steamId, author, presetId, presets }, { now = Date.now(), env = process.env } = {}) {
  needEnabled(env);
  const id = player(steamId);
  const contest = contestRow(contestId);
  if (phase(contest, now) !== "entries") reject("Entries are closed for this contest.", 409);
  const preset = (Array.isArray(presets) ? presets : []).find((p) => String(p.id) === String(presetId));
  if (!preset || String(preset.owner_steam_id) !== id || preset.membershipPremium || preset.exclusive) reject("Choose a design you made yourself in Skin Studio.");
  const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
  if (contest.species && !same(preset.species, contest.species) && !same(preset.species, "universal")) reject(`This contest is for ${contest.species} skins.`);
  return transaction(() => {
    const old = db.prepare("SELECT id FROM skin_contest_entries WHERE contest_id=? AND steam_id=?").get(contest.id, id);
    if (!old && db.prepare("SELECT COUNT(*) AS n FROM skin_contest_entries WHERE contest_id=?").get(contest.id).n >= MAX_ENTRIES) reject("This contest is full.", 409);
    if (old) db.prepare("DELETE FROM skin_contest_entries WHERE id=?").run(old.id);
    const entryId = randomUUID();
    db.prepare(`INSERT INTO skin_contest_entries (id, contest_id, steam_id, author, preset_id, name, species, colours, status, entered_at_ms)
      VALUES (?,?,?,?,?,?,?,?,'pending',?)`).run(entryId, contest.id, id, clean(author || "A survivor", 200, "Name").slice(0, 40), String(preset.id),
      clean(preset.name || "Untitled", 200, "Skin name").slice(0, 60), contest.species || String(preset.species).slice(0, 40),
      JSON.stringify(Object.fromEntries(ZONES.map((z) => [z, hex(preset.skin?.[z])]))), now);
    return { id: entryId, status: "pending", replaced: Boolean(old) };
  });
}

function withdraw({ contestId, steamId }, { now = Date.now() } = {}) {
  const id = player(steamId);
  const contest = contestRow(contestId);
  if (!["entries", "voting"].includes(phase(contest, now))) reject("This contest is already over.", 409);
  transaction(() => {
    const entry = db.prepare("SELECT id FROM skin_contest_entries WHERE contest_id=? AND steam_id=?").get(contest.id, id);
    if (!entry) reject("You haven't entered this contest.", 404);
    db.prepare("DELETE FROM skin_contest_votes WHERE entry_id=?").run(entry.id);
    db.prepare("DELETE FROM skin_contest_entries WHERE id=?").run(entry.id);
  });
}

function review(entryId, decision, by, { now = Date.now() } = {}) {
  if (!["approved", "rejected"].includes(decision)) reject("Approve or reject the entry.");
  const entry = db.prepare("SELECT * FROM skin_contest_entries WHERE id=?").get(String(entryId || "")) || reject("That entry was withdrawn or replaced.", 404);
  if (!["entries", "voting"].includes(phase(contestRow(entry.contest_id), now))) reject("This contest is already over.", 409);
  transaction(() => {
    db.prepare("UPDATE skin_contest_entries SET status=?, reviewed_by=? WHERE id=?").run(decision, String(by || "staff"), entry.id);
    // Votes for a rejected entry are returned, so those players can choose again.
    if (decision === "rejected") db.prepare("DELETE FROM skin_contest_votes WHERE entry_id=?").run(entry.id);
  });
  return { id: entry.id, steamId: entry.steam_id, name: entry.name, status: decision };
}

function vote({ contestId, steamId, entryId }, { now = Date.now(), env = process.env } = {}) {
  needEnabled(env);
  const id = player(steamId);
  const contest = contestRow(contestId);
  if (phase(contest, now) !== "voting") reject("Voting isn't open for this contest.", 409);
  if (entryId === null) {
    db.prepare("DELETE FROM skin_contest_votes WHERE contest_id=? AND steam_id=?").run(contest.id, id);
    return { myVote: null };
  }
  const user = db.prepare("SELECT created_at FROM users WHERE steam_id=?").get(id);
  const joined = Date.parse(`${String(user?.created_at || "").replace(" ", "T")}Z`);
  if (!(joined < contest.entries_end_ms)) reject("Your account is newer than this vote. You can vote in the next contest.", 403);
  const entry = db.prepare("SELECT id, steam_id FROM skin_contest_entries WHERE id=? AND contest_id=? AND status='approved'").get(String(entryId || ""), contest.id);
  if (!entry) reject("That entry isn't in this contest.", 404);
  if (entry.steam_id === id) reject("You can't vote for your own skin.", 403);
  db.prepare(`INSERT INTO skin_contest_votes (contest_id, steam_id, entry_id, voted_at_ms) VALUES (?,?,?,?)
    ON CONFLICT (contest_id, steam_id) DO UPDATE SET entry_id=excluded.entry_id, voted_at_ms=excluded.voted_at_ms`).run(contest.id, id, entry.id, now);
  return { myVote: entry.id };
}

function publicEntry(e, { finished, viewer }) {
  return {
    id: e.id, name: e.name, author: e.author, species: e.species, colours: JSON.parse(e.colours),
    mine: Boolean(viewer) && e.steam_id === viewer,
    ...(finished ? { votes: e.votes || 0, place: e.place, prize: e.prize || 0 } : {}),
  };
}
function publicContest(row, { now, viewer = null }) {
  const at = phase(row, now);
  const finished = at === "finished";
  const rows = db.prepare("SELECT * FROM skin_contest_entries WHERE contest_id=? AND status='approved'").all(row.id);
  // Before the result, order by random id so entering early is no advantage.
  rows.sort(finished ? (a, b) => (b.votes || 0) - (a.votes || 0) || a.entered_at_ms - b.entered_at_ms : (a, b) => (a.id < b.id ? -1 : 1));
  const mine = viewer ? db.prepare("SELECT * FROM skin_contest_entries WHERE contest_id=? AND steam_id=?").get(row.id, viewer) : null;
  return {
    id: row.id, title: row.title, theme: row.theme, species: row.species, prizes: JSON.parse(row.prizes), phase: at,
    entriesEndAt: new Date(row.entries_end_ms).toISOString(), votingEndAt: new Date(row.voting_end_ms).toISOString(),
    entries: rows.map((e) => publicEntry(e, { finished, viewer })),
    myEntry: mine ? { id: mine.id, name: mine.name, species: mine.species, status: mine.status, colours: JSON.parse(mine.colours) } : null,
    myVote: viewer ? db.prepare("SELECT entry_id FROM skin_contest_votes WHERE contest_id=? AND steam_id=?").get(row.id, viewer)?.entry_id || null : null,
  };
}
function list(steamId, { now = Date.now(), env = process.env } = {}) {
  if (!enabled(env)) return { enabled: false, current: [], past: [] };
  const viewer = STEAM_ID.test(String(steamId || "")) ? String(steamId) : null;
  const view = (r) => publicContest(r, { now, viewer });
  return {
    enabled: true,
    current: db.prepare("SELECT * FROM skin_contests WHERE status='running' ORDER BY voting_end_ms").all().map(view),
    past: db.prepare("SELECT * FROM skin_contests WHERE status='finished' ORDER BY voting_end_ms DESC LIMIT 6").all().map(view),
  };
}
function staffList({ now = Date.now(), env = process.env } = {}) {
  const contests = db.prepare("SELECT * FROM skin_contests ORDER BY created_at_ms DESC LIMIT 10").all();
  return {
    enabled: enabled(env),
    contests: contests.map((row) => ({
      id: row.id, title: row.title, species: row.species, prizes: JSON.parse(row.prizes), phase: phase(row, now),
      entriesEndAt: new Date(row.entries_end_ms).toISOString(), votingEndAt: new Date(row.voting_end_ms).toISOString(),
      entries: db.prepare("SELECT * FROM skin_contest_entries WHERE contest_id=? ORDER BY entered_at_ms").all(row.id).map((e) => ({
        id: e.id, name: e.name, author: e.author, steamId: e.steam_id, species: e.species, colours: JSON.parse(e.colours), status: e.status,
        place: e.place, votes: e.votes, prize: e.prize, rewardStatus: e.reward_status, rewardError: e.reward_error,
      })),
    })),
  };
}

// Counts the votes once voting ends. An entry needs at least one vote to place;
// on a tie, whoever entered first is ahead.
function finish(now = Date.now()) {
  for (const row of db.prepare("SELECT * FROM skin_contests WHERE status='running' AND voting_end_ms<=?").all(now)) {
    transaction(() => {
      const prizes = JSON.parse(row.prizes);
      const entries = db.prepare(`SELECT e.id, COUNT(v.steam_id) AS votes FROM skin_contest_entries e
        LEFT JOIN skin_contest_votes v ON v.entry_id=e.id WHERE e.contest_id=? AND e.status='approved'
        GROUP BY e.id ORDER BY votes DESC, e.entered_at_ms, e.id`).all(row.id);
      entries.forEach((e, i) => {
        const place = e.votes > 0 && i < prizes.length ? i + 1 : null;
        const prize = place ? prizes[i] : 0;
        db.prepare("UPDATE skin_contest_entries SET votes=?, place=?, prize=?, reward_status=? WHERE id=?").run(e.votes, place, prize, prize > 0 ? "pending" : null, e.id);
      });
      db.prepare("UPDATE skin_contests SET status='finished' WHERE id=?").run(row.id);
    });
  }
}
// Pays prizes and retries failed ones. The reward key makes a repeat safe.
async function payPending(credit) {
  for (const e of db.prepare("SELECT id, steam_id, prize FROM skin_contest_entries WHERE reward_status IN ('pending','failed') LIMIT 20").all()) {
    try {
      await credit({ steamId: e.steam_id, amount: e.prize, rewardKey: `skincontest:${e.id}` });
      db.prepare("UPDATE skin_contest_entries SET reward_status='paid', reward_error=NULL WHERE id=?").run(e.id);
    } catch (error) {
      db.prepare("UPDATE skin_contest_entries SET reward_status='failed', reward_error=? WHERE id=?").run(String(error.message).slice(0, 200), e.id);
    }
  }
}

function start({ credit, intervalMs = 60_000, env = process.env } = {}) {
  if (!enabled(env)) return null;
  let running = false;
  const timer = setInterval(async () => {
    if (running) return;
    running = true;
    try { finish(); await payPending(credit); }
    catch (error) { console.warn("[skin-contests]", error.message); }
    finally { running = false; }
  }, intervalMs);
  timer.unref?.();
  return timer;
}

module.exports = { enabled, create, cancel, enter, withdraw, review, vote, list, staffList, finish, payPending, start };
