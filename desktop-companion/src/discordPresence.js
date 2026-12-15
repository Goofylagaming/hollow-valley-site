"use strict";
// Discord Rich Presence over Discord's local IPC pipe (no extra packages).
// Shows "Playing on Hollow Valley Isle" (and the species, when known) on the
// player's Discord profile while The Isle is running. Does nothing if Discord
// isn't open, and gives up quietly on any error.
const net = require("net");
const path = require("path");
const os = require("os");

const OP = { HANDSHAKE: 0, FRAME: 1, CLOSE: 2 };

function pipePath(i) {
  if (process.platform === "win32") return `\\\\?\\pipe\\discord-ipc-${i}`;
  const dir = process.env.XDG_RUNTIME_DIR || process.env.TMPDIR || process.env.TMP || os.tmpdir();
  return path.join(dir, `discord-ipc-${i}`);
}

function encode(op, data) {
  const json = Buffer.from(JSON.stringify(data), "utf8");
  const head = Buffer.alloc(8);
  head.writeInt32LE(op, 0);
  head.writeInt32LE(json.length, 4);
  return Buffer.concat([head, json]);
}

// Build the activity Discord shows. Kept short: Discord cuts long strings.
function activityFor({ species, growthPct, startedAt, site }) {
  const a = {
    details: "Playing on Hollow Valley Isle",
    state: species ? `${species}${Number.isFinite(growthPct) ? ` · ${growthPct}% grown` : ""}`.slice(0, 120) : "The Isle: Evrima",
    instance: false,
  };
  if (startedAt) a.timestamps = { start: Math.floor(startedAt / 1000) };
  if (site) a.buttons = [{ label: "Join Hollow Valley", url: site }];
  return a;
}

function createPresence({ log = () => {} } = {}) {
  let sock = null, ready = false, clientId = null, pending = null, connecting = false, nonce = 0;

  function close() {
    ready = false;
    if (sock) { try { sock.destroy(); } catch { /* ignore */ } }
    sock = null;
  }

  function connect(i = 0) {
    if (connecting || ready || !clientId) return;
    if (i > 9) { connecting = false; return; }
    connecting = true;
    const s = net.createConnection(pipePath(i));
    let buf = Buffer.alloc(0);
    s.once("connect", () => {
      sock = s;
      s.write(encode(OP.HANDSHAKE, { v: 1, client_id: clientId }));
    });
    s.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 8) {
        const op = buf.readInt32LE(0), len = buf.readInt32LE(4);
        if (buf.length < 8 + len) break;
        let msg = null;
        try { msg = JSON.parse(buf.subarray(8, 8 + len).toString("utf8")); } catch { /* ignore */ }
        buf = buf.subarray(8 + len);
        if (op === OP.FRAME && msg && msg.evt === "READY") {
          ready = true; connecting = false;
          log("discord presence connected");
          if (pending !== undefined) send(pending);
        } else if (op === OP.CLOSE) { close(); }
      }
    });
    s.once("error", () => { s.destroy(); connecting = false; if (!sock) connect(i + 1); else close(); });
    s.once("close", () => { connecting = false; if (sock === s) close(); });
  }

  function send(activity) {
    if (!ready || !sock) return;
    try { sock.write(encode(OP.FRAME, { cmd: "SET_ACTIVITY", args: { pid: process.pid, activity: activity || null }, nonce: String(++nonce) })); }
    catch { close(); }
  }

  // activity: an object from activityFor(), or null to clear.
  function set(id, activity) {
    if (!id || !/^\d{17,20}$/.test(String(id))) { clear(); return; }
    if (clientId && clientId !== String(id)) close();
    clientId = String(id);
    pending = activity;
    if (ready) send(activity); else if (activity) connect();
  }
  function clear() { pending = null; if (ready) send(null); }

  return { set, clear, close, get ready() { return ready; } };
}

module.exports = { createPresence, activityFor, encode, pipePath };
