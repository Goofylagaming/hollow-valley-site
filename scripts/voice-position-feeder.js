#!/usr/bin/env node
'use strict';

// Hollow Valley voice position feeder. Runs on the game VPS next to the Isle
// server. Holds one RCON connection, sends getplayerdata about once a second
// and posts only Steam IDs and X/Y/Z to https://hollowvalleyisle.com/api/voice/positions.
// It never writes files, never prints coordinates or Steam IDs, and does not
// touch the existing scanner or presence feed.
//
// Config: a JSON file passed with --config <path> (keep it in C:\HollowValley\Secrets),
// or environment variables of the same names:
//   RCON_HOST (default 127.0.0.1), RCON_PORT (default 8888), RCON_PASSWORD,
//   VOICE_FEED_URL (default https://hollowvalleyisle.com/api/voice/positions),
//   VOICE_FEED_TOKEN (must match the website's VOICE_FEED_TOKEN),
//   VOICE_FEED_INTERVAL_MS (default 1000, minimum 500).

const fs = require('node:fs');
const net = require('node:net');

const ENCODING = 'latin1';
const PLAYER_DATA_CODE = 0x77;
const PLAYER_DATA_END = 'PlayerDataEnd';
const QUIET_MS = 200;
const RESPONSE_TIMEOUT_MS = 3000;
const STEAM_ID = /^\d{17}$/;

function parsePlayerData(response) {
  const players = [];
  for (const rawLine of String(response).split('\n')) {
    const line = rawLine.trim();
    if (!line.startsWith('Name:')) continue;
    const id = /(?:^|,)\s*PlayerID:\s*(\d+)/.exec(line);
    const loc = /Location:\s*X=(-?[\d.]+)\s+Y=(-?[\d.]+)\s+Z=(-?[\d.]+)/.exec(line);
    if (!id || !loc || !STEAM_ID.test(id[1])) continue;
    const [x, y, z] = [Number(loc[1]), Number(loc[2]), Number(loc[3])];
    if (![x, y, z].every(Number.isFinite)) continue;
    players.push({ steamId: id[1], x, y, z });
  }
  return players;
}

function loadConfig(argv = process.argv.slice(2), env = process.env) {
  let file = {};
  const at = argv.indexOf('--config');
  if (at !== -1 && argv[at + 1]) file = JSON.parse(fs.readFileSync(argv[at + 1], 'utf8'));
  const pick = (key, fallback) => (file[key] ?? env[key] ?? fallback);
  const config = {
    host: String(pick('RCON_HOST', '127.0.0.1')),
    port: Number(pick('RCON_PORT', 8888)),
    password: String(pick('RCON_PASSWORD', '')),
    url: String(pick('VOICE_FEED_URL', 'https://hollowvalleyisle.com/api/voice/positions')),
    token: String(pick('VOICE_FEED_TOKEN', '')),
    intervalMs: Math.max(500, Number(pick('VOICE_FEED_INTERVAL_MS', 1000)) || 1000),
  };
  if (!config.password) throw new Error('RCON_PASSWORD is not set');
  if (config.token.length < 32) throw new Error('VOICE_FEED_TOKEN must be at least 32 characters');
  if (!/^https:\/\//.test(config.url) && !/^http:\/\/127\.0\.0\.1[:/]/.test(config.url)) throw new Error('VOICE_FEED_URL must be https');
  return config;
}

class Rcon {
  constructor({ host, port, password }) {
    Object.assign(this, { host, port, password, socket: null, buffer: '', onData: null });
  }

  connect() {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      const fail = (error) => { socket.destroy(); reject(error); };
      socket.setTimeout(RESPONSE_TIMEOUT_MS, () => fail(new Error('RCON connect timeout')));
      socket.once('error', fail);
      socket.once('connect', () => {
        socket.once('data', (chunk) => {
          socket.setTimeout(0);
          socket.removeListener('error', fail);
          if (!chunk.toString(ENCODING).includes('Password Accepted')) return fail(new Error('RCON authentication failed'));
          socket.on('data', (data) => { if (this.onData) this.onData(data.toString(ENCODING)); });
          socket.on('error', () => this.close());
          socket.on('close', () => { this.socket = null; });
          this.socket = socket;
          return resolve();
        });
        socket.write(`\x01${this.password}\x00`, ENCODING);
      });
    });
  }

  // Responses carry no length, so a reply is complete at PlayerDataEnd or
  // after QUIET_MS with no new bytes.
  playerData() {
    return new Promise((resolve, reject) => {
      if (!this.socket) return reject(new Error('RCON not connected'));
      let buffer = '';
      let quiet = 0;
      const done = (error) => {
        clearTimeout(quiet);
        clearTimeout(hard);
        this.onData = null;
        if (error) reject(error); else resolve(buffer);
      };
      const hard = setTimeout(() => done(buffer ? null : new Error('RCON response timeout')), RESPONSE_TIMEOUT_MS);
      this.onData = (text) => {
        buffer += text;
        clearTimeout(quiet);
        if (buffer.includes(PLAYER_DATA_END)) return done();
        quiet = setTimeout(() => done(), QUIET_MS);
        return undefined;
      };
      this.socket.write(`\x02${String.fromCharCode(PLAYER_DATA_CODE)}\x00`, ENCODING);
    });
  }

  close() {
    if (this.socket) this.socket.destroy();
    this.socket = null;
  }
}

async function postSample(config, players) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    const response = await fetch(config.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.token}` },
      body: JSON.stringify({ players }),
      signal: controller.signal,
    });
    return response.status;
  } finally {
    clearTimeout(timer);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function run(config) {
  const rcon = new Rcon(config);
  let backoff = 1000;
  let lastLog = 0;
  let sent = 0;
  let failures = 0;
  for (;;) {
    const started = Date.now();
    try {
      if (!rcon.socket) {
        await rcon.connect();
        console.log(`[voice-feeder] RCON connected ${new Date().toISOString()}`);
      }
      const players = parsePlayerData(await rcon.playerData());
      const status = await postSample(config, players);
      if (status !== 204) throw new Error(`website answered ${status}`);
      sent += 1;
      backoff = 1000;
    } catch (error) {
      failures += 1;
      rcon.close();
      console.warn(`[voice-feeder] ${new Date().toISOString()} ${error.message}; retrying in ${backoff} ms`);
      await sleep(backoff);
      backoff = Math.min(backoff * 2, 30000);
      continue;
    }
    if (Date.now() - lastLog > 60000) {
      console.log(`[voice-feeder] ${new Date().toISOString()} ok, ${sent} samples sent, ${failures} failures in the last minute`);
      lastLog = Date.now();
      sent = 0;
      failures = 0;
    }
    await sleep(Math.max(0, config.intervalMs - (Date.now() - started)));
  }
}

if (require.main === module) {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    console.error(`[voice-feeder] ${error.message}`);
    process.exit(1);
  }
  run(config);
}

module.exports = { parsePlayerData, loadConfig, Rcon };
