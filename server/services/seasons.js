"use strict";

// Weather and seasons (roadmap #44). SEASONS_ENABLED=1.
//
// The island turns through four seasons, one per week (Monday 00:00 Brisbane
// to the next Monday), in a fixed order so the forecast is always known. Each
// season sets the server's growth speed and AI density, which the game can
// change live (the same console actions staff already use), and says whether
// The Isle's own dynamic weather (rain, fog and storms) should be on.
//
// What the game allows: The Isle has no command to start a storm on demand.
// Its dynamic weather can only be switched on or off in Game.ini
// (bServerDynamicWeather), which applies at the next restart, so the forecast
// shows "storms possible" for seasons with weather on rather than exact times.
//
// At each season change the website queues the new settings, announces the
// season in game and, if SEASONS_DISCORD_WEBHOOK_URL is set, posts it to
// Discord. Staff can edit each season's numbers in the console.
const { db } = require("../db");

db.exec(`
  CREATE TABLE IF NOT EXISTS season_profiles (
    id TEXT PRIMARY KEY,
    position INTEGER NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL,
    growth REAL NOT NULL,
    ai_density REAL NOT NULL,
    weather INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS season_applied (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    week_start_ms INTEGER NOT NULL,
    profile_id TEXT NOT NULL,
    applied_at_ms INTEGER NOT NULL,
    result TEXT
  );
`);
const DEFAULTS = [
  ["bloom", 0, "Bloom", "Plants are plentiful and hatchlings grow fast. Calm skies.", 2.5, 1.0, 0],
  ["dry", 1, "Dry Season", "Water runs short, herds bunch up at the rivers and AI hunts harder.", 2.0, 1.3, 0],
  ["storm", 2, "Storm Season", "Rain and storms roll in. Growth is steady and the wild is quieter.", 2.0, 0.8, 1],
  ["cold", 3, "Cold Snap", "A harsh week: slower growth and fewer AI. Only the tough thrive.", 1.5, 0.7, 1],
];
const insert = db.prepare("INSERT OR IGNORE INTO season_profiles (id, position, name, description, growth, ai_density, weather) VALUES (?,?,?,?,?,?,?)");
for (const row of DEFAULTS) insert.run(...row);

const BRISBANE_OFFSET_MS = 10 * 3600_000;
const WEEK_MS = 7 * 86_400_000;
// 5 Jan 2026 was a Monday; weeks are counted from that Monday, 00:00 Brisbane.
const EPOCH_MS = Date.UTC(2026, 0, 5) - BRISBANE_OFFSET_MS;

function enabled(env = process.env) { return env.SEASONS_ENABLED === "1"; }
function reject(message, status = 400) { throw Object.assign(new Error(message), { status }); }
function profiles() { return db.prepare("SELECT * FROM season_profiles ORDER BY position").all(); }

function weekStart(now) { return EPOCH_MS + Math.floor((now - EPOCH_MS) / WEEK_MS) * WEEK_MS; }
function seasonFor(now, list = profiles()) {
  const index = Math.floor((now - EPOCH_MS) / WEEK_MS);
  return list[((index % list.length) + list.length) % list.length];
}
function publicProfile(p, start) {
  return {
    id: p.id, name: p.name, description: p.description, growth: p.growth, aiDensity: p.ai_density,
    weather: p.weather === 1 ? "Rain, fog and storms possible" : "Clear, no storms",
    startsAt: new Date(start).toISOString(), endsAt: new Date(start + WEEK_MS).toISOString(),
  };
}

function forecast(now = Date.now(), weeks = 5, { env = process.env } = {}) {
  const list = profiles();
  const start = weekStart(now);
  return {
    enabled: enabled(env),
    current: publicProfile(seasonFor(now, list), start),
    upcoming: Array.from({ length: weeks - 1 }, (_, i) => publicProfile(seasonFor(start + (i + 1) * WEEK_MS, list), start + (i + 1) * WEEK_MS)),
    applied: db.prepare("SELECT * FROM season_applied WHERE id=1").get() || null,
    note: "The Isle can't start a storm on demand: storm seasons switch the game's own dynamic weather on from the next restart.",
  };
}

function saveProfile(id, input) {
  const p = db.prepare("SELECT * FROM season_profiles WHERE id=?").get(String(id));
  if (!p) reject("Unknown season.", 404);
  const nameText = String(input.name ?? p.name).replace(/[\x00-\x1f\x7f]/g, " ").trim();
  const desc = String(input.description ?? p.description).replace(/[\x00-\x1f\x7f]/g, " ").trim();
  const growth = Number(input.growth ?? p.growth);
  const ai = Number(input.aiDensity ?? p.ai_density);
  const weather = input.weather === undefined ? p.weather : input.weather ? 1 : 0;
  if (nameText.length < 2 || nameText.length > 30) reject("Season name is 2 to 30 characters.");
  if (desc.length > 200) reject("Description is at most 200 characters.");
  // Same ranges and steps the console's live growth and AI controls accept.
  if (!(growth >= 1 && growth <= 5) || Math.round(growth * 2) !== growth * 2) reject("Growth is 1 to 5 in steps of 0.5.");
  if (!(ai >= 0 && ai <= 2) || Math.abs(Math.round(ai * 10) - ai * 10) > 1e-9) reject("AI density is 0 to 2 in steps of 0.1.");
  db.prepare("UPDATE season_profiles SET name=?, description=?, growth=?, ai_density=?, weather=? WHERE id=?").run(nameText, desc, growth, ai, weather, p.id);
  return profiles();
}

async function postDiscord(text, env) {
  const url = String(env.SEASONS_DISCORD_WEBHOOK_URL || "");
  if (!/^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\//.test(url)) return false;
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: text.slice(0, 1900), allowed_mentions: { parse: [] } }) });
  return res.ok;
}

// Apply the season for this week once. `queue` is serverManagement.queueConsoleAction.
async function applyIfDue({ now = Date.now(), env = process.env, queue, announce } = {}) {
  if (!enabled(env)) return null;
  const start = weekStart(now);
  const done = db.prepare("SELECT * FROM season_applied WHERE id=1").get();
  const p = seasonFor(now);
  if (done && done.week_start_ms === start && done.profile_id === p.id) return null;
  const results = [];
  const jobs = [
    { action: "set_growth", params: { value: p.growth } },
    { action: "set_ai_density", params: { value: p.ai_density } },
  ];
  for (const job of jobs) {
    try { queue({ ...job, system: true }); results.push(`${job.action} queued`); }
    catch (error) {
      // Agent offline or busy: try again on the next run, without announcing yet.
      if (!/pending|moments ago/.test(error.message)) return [`${job.action}: ${error.message}`];
      results.push(`${job.action}: ${error.message}`);
    }
  }
  // Dynamic weather is a Game.ini line (applies at restart); only queued when the agent can edit Game.ini.
  try {
    const hb = require("./serverManagement").heartbeat();
    const ini = hb.snapshot?.gameIni;
    if (ini?.hash) {
      const want = p.weather === 1 ? "true" : "false";
      const line = ini.lines.find((l) => l.key === "bServerDynamicWeather");
      if (!line || line.value.toLowerCase() !== want) {
        queue({ action: "set_game_ini", params: { expectHash: ini.hash, changes: [{ section: line?.section || "/Script/TheIsle.TIGameSession", key: "bServerDynamicWeather", occurrence: line ? 0 : -1, value: want }] }, system: true });
        results.push(`weather ${want} queued (next restart)`);
      }
    }
  } catch (error) { results.push(`weather: ${error.message}`); }
  const text = `A new season begins: ${p.name}. ${p.description} Growth ${p.growth}x.`;
  try { announce?.(text); } catch { /* announcing is best effort */ }
  try { if (await postDiscord(`**${p.name}** has begun on Hollow Valley. ${p.description} Growth ${p.growth}x, AI ${p.ai_density}.${p.weather ? " Storms possible." : ""}`, env)) results.push("discord posted"); }
  catch (error) { results.push(`discord: ${error.message}`); }
  db.prepare("INSERT INTO season_applied (id, week_start_ms, profile_id, applied_at_ms, result) VALUES (1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET week_start_ms=excluded.week_start_ms, profile_id=excluded.profile_id, applied_at_ms=excluded.applied_at_ms, result=excluded.result")
    .run(start, p.id, now, results.join("; ").slice(0, 500));
  return results;
}

function start({ queue, announce, intervalMs = 5 * 60_000, env = process.env } = {}) {
  if (!enabled(env)) return null;
  const run = () => applyIfDue({ queue, announce, env }).catch((e) => console.warn("[seasons]", e.message));
  run();
  const timer = setInterval(run, intervalMs);
  timer.unref?.();
  return timer;
}

module.exports = { enabled, profiles, forecast, saveProfile, applyIfDue, start, weekStart, seasonFor, EPOCH_MS, WEEK_MS };
