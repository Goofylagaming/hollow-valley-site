"use strict";
// Friend-to-friend messages for the companion app and website (companion 1.5.0).
// Only friends can message each other, and a block on either side stops it.
// Messages are plain text, at most 500 characters, kept for 180 days.
const { db, areFriends, isFriendBlocked, getFriendUser, friendPresence } = require("../db");

const MAX_LENGTH = 500;
const KEEP_MS = 180 * 86400000;
const RATE_WINDOW_MS = 30000;
const RATE_MAX = 10;

db.exec(`
  CREATE TABLE IF NOT EXISTS direct_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sender_steam_id TEXT NOT NULL,
    receiver_steam_id TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at_ms INTEGER NOT NULL,
    read_at_ms INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_direct_messages_receiver ON direct_messages(receiver_steam_id, read_at_ms);
  CREATE INDEX IF NOT EXISTS idx_direct_messages_pair ON direct_messages(sender_steam_id, receiver_steam_id, id);
`);

const fail = (status, message, code) => { throw Object.assign(new Error(message), { status, code }); };
const steam = (v) => (/^\d{17}$/.test(String(v || "")) ? String(v) : null);
const sent = new Map(); // sender -> recent send times (rate limit)

function prune(now = Date.now()) {
  db.prepare("DELETE FROM direct_messages WHERE created_at_ms < ?").run(now - KEEP_MS);
}

function person(steamId, now = Date.now()) {
  const u = getFriendUser(steamId);
  if (!u) return null;
  const p = friendPresence(steamId, now);
  return { steamId: u.steam_id, username: u.username || "Player", avatar: u.avatar || null, online: p.online };
}

function row(r, me) {
  return { id: r.id, fromMe: r.sender_steam_id === me, body: r.body, at: new Date(r.created_at_ms).toISOString(), read: r.read_at_ms != null };
}

// Clean text: no control characters, collapse long runs of blank lines.
function cleanBody(body) {
  if (typeof body !== "string") fail(400, "Write a message first.");
  const text = body.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "").replace(/\n{3,}/g, "\n\n").trim();
  if (!text) fail(400, "Write a message first.");
  if (text.length > MAX_LENGTH) fail(400, `Keep it under ${MAX_LENGTH} characters.`);
  return text;
}

function canMessage(me, other) {
  if (!steam(other) || other === me) fail(400, "Choose a friend to message.");
  if (!getFriendUser(other)) fail(404, "That player was not found.");
  if (isFriendBlocked(me, other)) fail(409, "You can't message this player.");
  if (!areFriends(me, other)) fail(403, "You can only message friends.");
}

function conversations(me, now = Date.now()) {
  const rows = db.prepare(`
    SELECT CASE WHEN sender_steam_id = ? THEN receiver_steam_id ELSE sender_steam_id END AS other,
           MAX(id) AS last_id,
           SUM(CASE WHEN receiver_steam_id = ? AND read_at_ms IS NULL THEN 1 ELSE 0 END) AS unread
    FROM direct_messages
    WHERE (sender_steam_id = ? OR receiver_steam_id = ?) AND created_at_ms >= ?
    GROUP BY other ORDER BY last_id DESC LIMIT 50
  `).all(me, me, me, me, now - KEEP_MS);
  const lastStmt = db.prepare("SELECT * FROM direct_messages WHERE id = ?");
  const list = [];
  for (const r of rows) {
    if (isFriendBlocked(me, r.other)) continue;
    const friend = person(r.other, now);
    if (!friend) continue;
    list.push({ friend: { ...friend, isFriend: areFriends(me, r.other) }, last: row(lastStmt.get(r.last_id), me), unread: Number(r.unread || 0) });
  }
  return { conversations: list, unread: list.reduce((n, c) => n + c.unread, 0) };
}

function thread(me, other, { before = null, limit = 50, markRead = true, now = Date.now() } = {}) {
  if (!steam(other) || other === me) fail(400, "Choose a friend.");
  const friend = person(other, now);
  if (!friend) fail(404, "That player was not found.");
  const n = Math.max(1, Math.min(100, Number(limit) || 50));
  const params = [me, other, other, me];
  let where = "((sender_steam_id = ? AND receiver_steam_id = ?) OR (sender_steam_id = ? AND receiver_steam_id = ?))";
  if (Number.isSafeInteger(Number(before)) && Number(before) > 0) { where += " AND id < ?"; params.push(Number(before)); }
  const rows = db.prepare(`SELECT * FROM direct_messages WHERE ${where} ORDER BY id DESC LIMIT ?`).all(...params, n).reverse();
  if (markRead) db.prepare("UPDATE direct_messages SET read_at_ms = ? WHERE sender_steam_id = ? AND receiver_steam_id = ? AND read_at_ms IS NULL").run(now, other, me);
  const blocked = isFriendBlocked(me, other);
  return { friend: { ...friend, isFriend: areFriends(me, other) }, canReply: !blocked && areFriends(me, other), messages: rows.map((r) => row(r, me)), more: rows.length === n };
}

function send(me, other, body, now = Date.now()) {
  canMessage(me, other);
  const text = cleanBody(body);
  const times = (sent.get(me) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (times.length >= RATE_MAX) fail(429, "You're sending messages too fast. Wait a few seconds.");
  times.push(now); sent.set(me, times);
  const info = db.prepare("INSERT INTO direct_messages (sender_steam_id, receiver_steam_id, body, created_at_ms) VALUES (?,?,?,?)").run(me, other, text, now);
  if (Math.random() < 0.01) prune(now);
  return row(db.prepare("SELECT * FROM direct_messages WHERE id = ?").get(info.lastInsertRowid), me);
}

// For the companion summary and desktop alerts: unread messages from the last day.
function unreadSummary(me, now = Date.now()) {
  const rows = db.prepare(`SELECT id, sender_steam_id, body FROM direct_messages
    WHERE receiver_steam_id = ? AND read_at_ms IS NULL AND created_at_ms >= ? ORDER BY id DESC LIMIT 20`).all(me, now - 86400000);
  const total = db.prepare("SELECT COUNT(*) AS n FROM direct_messages WHERE receiver_steam_id = ? AND read_at_ms IS NULL").get(me).n;
  const latest = [];
  for (const r of rows) {
    if (isFriendBlocked(me, r.sender_steam_id)) continue;
    const u = getFriendUser(r.sender_steam_id);
    latest.push({ id: r.id, from: String(u?.username || "A friend").slice(0, 64), preview: r.body.length > 80 ? r.body.slice(0, 79) + "…" : r.body });
    if (latest.length >= 5) break;
  }
  return { unread: Number(total || 0), latest };
}

module.exports = { conversations, thread, send, unreadSummary, cleanBody, prune, MAX_LENGTH, _resetRate: () => sent.clear() };
