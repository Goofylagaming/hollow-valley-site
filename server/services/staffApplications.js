"use strict";

// Staff applications (roadmap #58).
//
// Signed-in, Steam-linked players apply on /apply. Staff with
// applications.review read and decide them in the console. Accepting does not
// grant any access by itself: the owner still adds the person on the Staff
// Team page (#37) with the role they choose.
//
// One open application per player; after a decline they can apply again
// after STAFF_APPLICATION_COOLDOWN_DAYS (default 30).
//
// Off unless STAFF_APPLICATIONS_ENABLED=1.
const { randomUUID } = require("node:crypto");
const { db } = require("../db");

db.exec(`
  CREATE TABLE IF NOT EXISTS staff_applications (
    id TEXT PRIMARY KEY,
    steam_id TEXT NOT NULL,
    name TEXT NOT NULL,
    discord TEXT NOT NULL,
    timezone TEXT NOT NULL,
    hours_per_week INTEGER NOT NULL,
    adult INTEGER NOT NULL,
    experience TEXT NOT NULL,
    why TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('pending','accepted','declined','withdrawn')),
    created_at_ms INTEGER NOT NULL,
    reviewed_by TEXT,
    reviewed_at_ms INTEGER,
    review_note TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_staff_applications_steam ON staff_applications (steam_id, created_at_ms DESC);
  CREATE INDEX IF NOT EXISTS idx_staff_applications_status ON staff_applications (status, created_at_ms);
`);

function enabled(env = process.env) { return env.STAFF_APPLICATIONS_ENABLED === "1"; }
function cooldownDays(env = process.env) {
  const n = Number(env.STAFF_APPLICATION_COOLDOWN_DAYS);
  return Number.isSafeInteger(n) && n >= 0 && n <= 365 ? n : 30;
}
function reject(message, status = 400) { throw Object.assign(new Error(message), { status }); }
function text(value, label, min, max) {
  const t = String(value ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
  if (t.length < min || t.length > max) reject(`${label} must be ${min} to ${max} characters.`);
  return t;
}

const publicView = (r) => ({
  id: r.id, status: r.status, createdAt: new Date(r.created_at_ms).toISOString(),
  reviewedAt: r.reviewed_at_ms ? new Date(r.reviewed_at_ms).toISOString() : null,
});
const staffView = (r) => ({
  ...publicView(r), steamId: r.steam_id, name: r.name, discord: r.discord, timezone: r.timezone,
  hoursPerWeek: r.hours_per_week, adult: r.adult === 1, experience: r.experience, why: r.why,
  reviewedBy: r.reviewed_by, reviewNote: r.review_note,
});

function latest(steamId) {
  return db.prepare("SELECT * FROM staff_applications WHERE steam_id=? ORDER BY created_at_ms DESC LIMIT 1").get(String(steamId)) || null;
}

function mine(steamId, { env = process.env } = {}) {
  const row = latest(steamId);
  return { enabled: enabled(env), application: row ? publicView(row) : null };
}

function apply(steamId, input, { now = Date.now(), env = process.env } = {}) {
  if (!enabled(env)) reject("Staff applications are closed.", 404);
  if (!/^\d{17}$/.test(String(steamId || ""))) reject("Link your Steam account to apply.");
  const last = latest(steamId);
  if (last?.status === "pending") reject("You already have an application waiting for review.", 409);
  if (last?.status === "declined" && now - (last.reviewed_at_ms || last.created_at_ms) < cooldownDays(env) * 86_400_000) {
    reject(`You can apply again ${cooldownDays(env)} days after your last application was declined.`, 409);
  }
  const hours = Number(input?.hoursPerWeek);
  if (!Number.isSafeInteger(hours) || hours < 1 || hours > 80) reject("Hours per week must be 1 to 80.");
  if (input?.adult !== true) reject("Staff must be 18 or older.");
  const row = {
    id: randomUUID(),
    name: text(input?.name, "Name", 2, 40),
    discord: text(input?.discord, "Discord username", 2, 40),
    timezone: text(input?.timezone, "Time zone", 2, 40),
    experience: text(input?.experience, "Experience", 20, 1500),
    why: text(input?.why, "Why you want to join", 20, 1500),
  };
  db.prepare(`INSERT INTO staff_applications (id, steam_id, name, discord, timezone, hours_per_week, adult, experience, why, status, created_at_ms)
    VALUES (?,?,?,?,?,?,1,?,?,'pending',?)`).run(row.id, String(steamId), row.name, row.discord, row.timezone, hours, row.experience, row.why, now);
  return publicView(latest(steamId));
}

function withdraw(steamId) {
  const r = db.prepare("UPDATE staff_applications SET status='withdrawn' WHERE steam_id=? AND status='pending'").run(String(steamId));
  if (!r.changes) reject("You have no application waiting for review.", 404);
}

function list({ status = "pending", limit = 100 } = {}) {
  const ok = ["pending", "accepted", "declined", "withdrawn", "all"].includes(status) ? status : "pending";
  const n = Math.max(1, Math.min(300, Number(limit) || 100));
  const rows = ok === "all"
    ? db.prepare("SELECT * FROM staff_applications ORDER BY created_at_ms DESC LIMIT ?").all(n)
    : db.prepare("SELECT * FROM staff_applications WHERE status=? ORDER BY created_at_ms ASC LIMIT ?").all(ok, n);
  return rows.map(staffView);
}

function decide(id, decision, by, note = "", { now = Date.now() } = {}) {
  if (!["accepted", "declined"].includes(decision)) reject("Decision must be accepted or declined.");
  const cleanNote = String(note ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 500);
  const r = db.prepare("UPDATE staff_applications SET status=?, reviewed_by=?, reviewed_at_ms=?, review_note=? WHERE id=? AND status='pending'")
    .run(decision, String(by), now, cleanNote || null, String(id));
  if (!r.changes) reject("That application isn't waiting for review.", 404);
  return staffView(db.prepare("SELECT * FROM staff_applications WHERE id=?").get(String(id)));
}

module.exports = { enabled, mine, apply, withdraw, list, decide };
