"use strict";
// Ban appeals. A banned player asks for their current ban to be changed, on a
// private support ticket. An administrator lifts, shortens or keeps the ban, and
// the player reads the answer in the same conversation.
//
// Needs both PLAYER_BANS_ENABLED=1 and HV_SUPPORT_TICKETS_ENABLED=true.
const { db } = require("../db");
const bans = require("./playerBans");
const tickets = require("./supportTickets");

const REAPPEAL_MS = 30 * 24 * 3600_000;
const STATUS = Object.freeze({ lift: "lifted", shorten: "shortened", deny: "denied" });

db.exec(`
  CREATE TABLE IF NOT EXISTS hv_ban_appeals (
    ticket_id TEXT PRIMARY KEY REFERENCES hv_support_tickets(id),
    ban_id TEXT NOT NULL,
    steam_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','lifted','shortened','denied')),
    created_at_ms INTEGER NOT NULL,
    decided_at_ms INTEGER,
    decided_by TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_hv_ban_appeals_ban ON hv_ban_appeals (ban_id, created_at_ms DESC);
`);

function fail(code, message) {
  return Object.assign(new Error(message), { code });
}

function enabled(env = process.env) {
  return bans.enabled(env) && env.HV_SUPPORT_TICKETS_ENABLED === "true";
}

function iso(ms) {
  return ms == null ? null : new Date(ms).toISOString();
}

function latestFor(banId) {
  return db.prepare("SELECT * FROM hv_ban_appeals WHERE ban_id=? ORDER BY created_at_ms DESC LIMIT 1").get(banId) || null;
}

function nextAppealAt(row) {
  if (!row) return 0;
  return row.status === "pending" ? Infinity : row.decided_at_ms + REAPPEAL_MS;
}

// What a player may know about their own ban. Never who banned them.
function mine(user, { now = Date.now() } = {}) {
  const ban = bans.enabled() && user?.steam_id ? bans.activeBan(user.steam_id, { now }) : null;
  if (!ban) return { ban: null, appeal: null, canAppeal: false, nextAppealAt: null };
  const row = latestFor(ban.id);
  const next = nextAppealAt(row);
  return {
    ban: { reason: ban.reason, createdAt: ban.createdAt, expiresAt: ban.expiresAt, permanent: ban.permanent },
    appeal: row && { ticketId: row.ticket_id, status: row.status, createdAt: iso(row.created_at_ms), decidedAt: iso(row.decided_at_ms) },
    canAppeal: enabled() && now >= next,
    nextAppealAt: row && Number.isFinite(next) ? iso(next) : null,
  };
}

function create(user, input, { now = Date.now() } = {}) {
  if (!enabled()) throw fail("TICKETS_DISABLED", "Appeals aren't open on the website yet. Contact staff on Discord.");
  const ban = user?.steam_id ? bans.activeBan(user.steam_id, { now }) : null;
  if (!ban) throw fail("APPEAL_NOT_AVAILABLE", "You don't have an active ban to appeal.");
  const row = latestFor(ban.id);
  if (row?.status === "pending") throw fail("APPEAL_NOT_AVAILABLE", "You already have an appeal waiting for staff.");
  if (now < nextAppealAt(row)) throw fail("APPEAL_NOT_AVAILABLE", "You can appeal this ban again 30 days after the last decision.");
  const created = tickets.create(user, {
    category: "ban-appeal",
    subject: `Ban appeal: ${ban.reason}`.slice(0, 110),
    body: input?.body,
    evidenceUrls: input?.evidenceUrls,
  }, { appeal: true });
  db.prepare("INSERT INTO hv_ban_appeals (ticket_id, ban_id, steam_id, created_at_ms) VALUES (?,?,?,?)")
    .run(created.ticket.id, ban.id, user.steam_id, now);
  return { ticket: created.ticket, ...mine(user, { now }) };
}

function requireAdminUser(user) {
  if (!user?.is_admin) throw fail("ADMIN_REQUIRED", "A website administrator is required.");
}

// Staff view of the ban behind a ticket, or null for an ordinary ticket.
function forTicket(user, ticketId) {
  requireAdminUser(user);
  const row = db.prepare("SELECT * FROM hv_ban_appeals WHERE ticket_id=?").get(String(ticketId || "").toLowerCase());
  if (!row) return null;
  const record = bans.playerRecord(row.steam_id);
  return {
    status: row.status,
    decidedAt: iso(row.decided_at_ms),
    decidedBy: row.decided_by,
    ban: bans.banById(row.ban_id),
    activeStrikes: record.activeStrikes,
    totalBans: record.bans.length,
  };
}

function decide(user, ticketId, input, { now = Date.now() } = {}) {
  requireAdminUser(user);
  const row = db.prepare("SELECT * FROM hv_ban_appeals WHERE ticket_id=?").get(String(ticketId || "").toLowerCase());
  if (!row) throw fail("NOT_FOUND", "That ticket is not a ban appeal.");
  if (row.status !== "pending") throw fail("APPEAL_NOT_AVAILABLE", "This appeal already has a decision.");
  const decision = String(input?.decision || "");
  if (!Object.hasOwn(STATUS, decision)) throw fail("INVALID_DECISION", "Choose to lift, shorten or keep the ban.");
  const note = String(input?.note ?? "").trim();
  if (note.length < 2 || note.length > 1000) throw fail("INVALID_DECISION", "Write the player a message of 2 to 1,000 characters.");
  const days = Number(input?.days);
  if (decision === "shorten" && (!Number.isInteger(days) || days < 1 || days > 365)) {
    throw fail("INVALID_DECISION", "Choose between 1 and 365 days.");
  }
  if (tickets.view(row.ticket_id, user).ticket.status === "closed") {
    throw fail("TICKET_CLOSED", "Reopen this ticket before deciding the appeal.");
  }

  // The ban changes first: if it can't, nothing is recorded and the player isn't told otherwise.
  const active = bans.banById(row.ban_id, { now })?.active === true;
  let headline = "Your ban stays in place.";
  if (decision === "lift") {
    if (active) bans.unban({ banId: row.ban_id, reason: "Appeal accepted", by: user.steam_id }, { now });
    headline = "Your ban has been lifted.";
  } else if (decision === "shorten") {
    bans.shorten({ banId: row.ban_id, minutes: days * 24 * 60 }, { now });
    headline = `Your ban now ends in ${days} day${days === 1 ? "" : "s"}.`;
  }
  db.prepare("UPDATE hv_ban_appeals SET status=?, decided_at_ms=?, decided_by=? WHERE ticket_id=?")
    .run(STATUS[decision], now, user.steam_id, row.ticket_id);

  // Lifting one ban can leave another in force; tell both sides so nobody is surprised by a kick.
  const other = decision === "lift" ? bans.activeBan(row.steam_id, { now }) : null;
  if (other) headline = "This ban has been lifted, but another ban still applies to your account.";
  tickets.reply(user, row.ticket_id, { body: `${headline}\n\n${note}` });
  tickets.setStatus(user, row.ticket_id, "resolved");
  return { ...tickets.view(row.ticket_id, user), appeal: forTicket(user, row.ticket_id), stillBanned: other && { reason: other.reason } };
}

module.exports = { enabled, mine, create, forTicket, decide };
