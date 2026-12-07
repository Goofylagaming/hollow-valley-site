// Run on the Hollow Valley game host next to the ServerFps UE4SS mod.
// Reads the mod's fps.json every 15 s and posts new samples to automation.
// Env: PRESENCE_FEED_URL and PRESENCE_FEED_TOKEN (same as the chat forwarder),
// optional SERVER_FPS_FEED_URL and SERVER_FPS_FILE.
const fs = require('node:fs/promises');

const DEFAULT_FILE = 'C:\\HollowValley\\TheIsleServer\\TheIsle\\Saved\\ServerFps\\fps.json';
const POLL_MS = 15000;

function feedUrl(env = process.env) {
  if (env.SERVER_FPS_FEED_URL) return env.SERVER_FPS_FEED_URL;
  return String(env.PRESENCE_FEED_URL || '').replace(/\/api\/presence-feed\/snapshot\/?$/, '/api/presence-feed/server-fps');
}

function parseSample(text) {
  let value;
  try { value = JSON.parse(text); } catch { return null; }
  if (!value || value.version !== 1 || typeof value.sampledAt !== 'string') return null;
  const numbers = [value.avgFps, value.minFps, value.maxFps];
  if (!numbers.every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
  return { sampledAt: value.sampledAt, windowSeconds: value.windowSeconds, avgFps: value.avgFps, minFps: value.minFps, maxFps: value.maxFps };
}

function createFeeder({ file = DEFAULT_FILE, url, token, readFile = fs.readFile, post = fetch, log = console } = {}) {
  let lastSent = null;
  async function tick() {
    let text;
    try { text = await readFile(file, 'utf8'); } catch { return 'no-file'; }
    const sample = parseSample(text);
    if (!sample) return 'invalid';
    if (sample.sampledAt === lastSent) return 'unchanged';
    const response = await post(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(sample),
    });
    if (!response.ok && response.status !== 400) throw new Error(`FPS feed returned ${response.status}`);
    lastSent = sample.sampledAt;
    if (response.status === 400) log.warn?.('[server-fps] sample rejected', sample.sampledAt);
    return 'sent';
  }
  return { tick };
}

if (require.main === module) {
  const url = feedUrl();
  const token = process.env.PRESENCE_FEED_TOKEN;
  if (!/^https:\/\//.test(url) || !token) throw new Error('Set HTTPS PRESENCE_FEED_URL (or SERVER_FPS_FEED_URL) and PRESENCE_FEED_TOKEN.');
  const feeder = createFeeder({ file: process.env.SERVER_FPS_FILE || DEFAULT_FILE, url, token });
  const run = () => feeder.tick().catch((error) => console.error('[server-fps]', error.message));
  run();
  setInterval(run, POLL_MS);
}

module.exports = { createFeeder, parseSample, feedUrl };
