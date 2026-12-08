"use strict";

// Full server settings editor (roadmap #40). SETTINGS_EDITOR_ENABLED=1.
//
// The VPS agent (v0.9) reports every Game.ini line with each heartbeat, with
// passwords, tokens and webhooks hidden. The console shows them all, grouped
// by section, lets staff with settings.all change, add or remove lines, shows
// a before-and-after view, and sends the change as one set_game_ini job. The
// agent backs Game.ini up first and only applies the change if the file still
// matches what the console showed (its hash), so two editors can't overwrite
// each other. Each change is kept here with the backup it made, and "Undo"
// sends restore_game_ini for that backup. Most settings apply at the next
// restart.
const { db } = require("../db");
const management = require("./serverManagement");

db.exec(`
  CREATE TABLE IF NOT EXISTS game_ini_changes (
    job_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK (kind IN ('edit','undo')),
    by_steam_id TEXT NOT NULL,
    at_ms INTEGER NOT NULL,
    diff_json TEXT NOT NULL
  );
`);

function enabled(env = process.env) { return env.SETTINGS_EDITOR_ENABLED === "1"; }
function reject(message, status = 400) { throw Object.assign(new Error(message), { status }); }

// Current settings from the latest heartbeat, grouped by section, with each
// key's occurrence number (some keys repeat, like VIPs= and AdminsSteamIDs=).
function current() {
  const hb = management.heartbeat();
  const ini = hb.snapshot?.gameIni || null;
  if (!ini) return { available: false, connected: hb.connected, agentVersion: hb.snapshot?.agentVersion || null };
  const sections = [];
  const seen = new Map();
  for (const l of ini.lines) {
    let s = sections.find((x) => x.name === l.section);
    if (!s) { s = { name: l.section, lines: [] }; sections.push(s); }
    const k = `${l.section}\n${l.key}`;
    const occurrence = seen.get(k) || 0;
    seen.set(k, occurrence + 1);
    s.lines.push({ key: l.key, value: l.value, occurrence, secret: l.value === "[hidden]" });
  }
  return { available: true, connected: hb.connected, hash: ini.hash, sections, backups: ini.backups, receivedAt: hb.receivedAt };
}

// Before-and-after rows for a list of changes, against the current settings.
function diff(changes) {
  const now = current();
  if (!now.available) reject("The VPS agent hasn't reported Game.ini yet (needs agent v0.9).", 409);
  return (Array.isArray(changes) ? changes : []).map((c) => {
    const line = now.sections.find((s) => s.name === c.section)?.lines.find((l) => l.key === c.key && l.occurrence === Number(c.occurrence ?? 0));
    return {
      section: c.section, key: c.key, occurrence: Number(c.occurrence ?? 0),
      before: Number(c.occurrence) === -1 ? null : line ? line.value : null,
      after: c.remove === true ? null : String(c.value ?? ""),
    };
  });
}

function save({ changes, expectHash, confirmation, by }) {
  const rows = diff(changes);
  const job = management.queueConsoleAction({ action: "set_game_ini", params: { changes, expectHash }, confirmation, ownerSteamId: by });
  db.prepare("INSERT INTO game_ini_changes (job_id, kind, by_steam_id, at_ms, diff_json) VALUES (?,?,?,?,?)").run(job.id, "edit", String(by), Date.now(), JSON.stringify(rows));
  return { job, diff: rows };
}

function undo({ jobId, confirmation, by }) {
  const row = db.prepare("SELECT * FROM game_ini_changes WHERE job_id=?").get(String(jobId));
  if (!row) reject("Unknown change.", 404);
  const job = management.getJob(row.job_id);
  const backup = backupOf(job);
  if (!backup) reject("That change has no backup to go back to (it may not have run).", 409);
  const next = management.queueConsoleAction({ action: "restore_game_ini", params: { backup }, confirmation, ownerSteamId: by });
  db.prepare("INSERT INTO game_ini_changes (job_id, kind, by_steam_id, at_ms, diff_json) VALUES (?,?,?,?,?)").run(next.id, "undo", String(by), Date.now(), JSON.stringify({ backup, undoes: row.job_id }));
  return { job: next, backup };
}

function backupOf(job) {
  if (!job || job.state !== "succeeded") return null;
  const m = /backup (Game\.ini\.\d{8}-\d{6}\.bak)/.exec(String(job.result || ""));
  return m ? m[1] : null;
}

function history(limit = 30) {
  return db.prepare("SELECT * FROM game_ini_changes ORDER BY at_ms DESC LIMIT ?").all(limit).map((r) => {
    let job = null;
    try { job = management.getJob(r.job_id); } catch { job = null; }
    return {
      jobId: r.job_id, kind: r.kind, by: r.by_steam_id, at: new Date(r.at_ms).toISOString(),
      diff: JSON.parse(r.diff_json), state: job?.state || "unknown", result: job?.result ?? null,
      backup: r.kind === "edit" ? backupOf(job) : null,
    };
  });
}

module.exports = { enabled, current, diff, save, undo, history, backupOf };
