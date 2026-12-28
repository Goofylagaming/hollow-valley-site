// Posts new Primalbound World patch notes to the Discord "world updates" channel.
//
// Usage (the GitHub workflow runs this):
//   node brand-sites/post-world-notes-discord.mjs --before <old release-archive.json>
//       posts every World version that is in the current archive but not in the old one
//   node brand-sites/post-world-notes-discord.mjs --version 0.11.5
//       posts that one version again (manual run); --version all posts every Unreal version, oldest first
//   add --dry-run to print the messages instead of sending them
//
// The webhook URL comes from the DISCORD_WORLD_UPDATES_WEBHOOK environment variable
// (a GitHub Actions secret). The script checks that the webhook belongs to the
// world updates channel before it sends anything.
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

const CHANNEL_ID = '1578497104668664039';
const NOTES_URL = 'https://primalboundgame.com/world/patch-notes/';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const args = process.argv.slice(2);
const arg = name => {const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined;};
const dryRun = args.includes('--dry-run');

const archivePath = fileURLToPath(new URL('./wiki-source/release-archive.json', import.meta.url));
const current = JSON.parse(await readFile(archivePath, 'utf8')).world || [];

const rank = v => {const u = String(v).match(/^(\d+)\.(\d+)\.(\d+)$/); return u ? Number(u[1]) * 1e6 + Number(u[2]) * 1e3 + Number(u[3]) : -1;};
const slug = v => String(v).toLowerCase().replace(/[^a-z0-9]+/g, '-');
const niceDate = x => {const m = String(x || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? Number(m[3]) + ' ' + MONTHS[Number(m[2]) - 1] + ' ' + m[1] : '';};
const plain = x => String(x ?? '').replace(/\*\*/g, '').replace(/`/g, '').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');

let toPost;
if (String(arg('--version') || '').startsWith('file:')) {
  // Discord-only posts kept in their own file (not on the website), posted in file order.
  toPost = JSON.parse(await readFile(fileURLToPath(new URL('../' + arg('--version').slice(5), import.meta.url)), 'utf8'));
  toPost.forEach((e, i) => { e.order = i; e.noLink = true; });
} else if (arg('--version') === 'all') {
  // Every Unreal version, oldest first, so the newest ends up as the latest message.
  toPost = current.filter(e => rank(e.version) >= 0);
} else if (arg('--version')) {
  toPost = current.filter(e => e.version === arg('--version'));
  if (!toPost.length) throw Error('No World patch note for version ' + arg('--version'));
} else if (arg('--before')) {
  let before = [];
  try { before = JSON.parse(await readFile(arg('--before'), 'utf8')).world || []; }
  catch { console.log('No earlier archive to compare with: nothing posted.'); process.exit(0); }
  const old = new Set(before.map(e => e.version));
  // Only Unreal versions (x.y.z); the archived Godot notes are never posted.
  toPost = current.filter(e => rank(e.version) >= 0 && !old.has(e.version));
} else {
  throw Error('Pass --before <file> or --version <x.y.z>');
}
toPost.sort((a, b) => (a.order ?? rank(a.version)) - (b.order ?? rank(b.version)));
if (!toPost.length) { console.log('No new World patch notes.'); process.exit(0); }

function message(entry) {
  let description = entry.notes.map(n => '• ' + plain(n)).join('\n');
  if (description.length > 3900) description = description.slice(0, 3900).replace(/\n[^\n]*$/, '') + '\n…';
  const added = niceDate(entry.published);
  return {
    username: 'Primalbound World',
    allowed_mentions: {parse: []},
    embeds: [{
      title: plain(entry.title).slice(0, 250),
      ...(entry.noLink ? {} : {url: NOTES_URL + '#release-' + slug(entry.version)}),
      description,
      color: 0xd08a2c,
      footer: {text: (entry.label || 'Version ' + entry.version) + (added ? ' · Added ' + added : '')},
    }]
  };
}

if (dryRun) {
  for (const e of toPost) console.log(JSON.stringify(message(e), null, 2));
  process.exit(0);
}

const hook = process.env.DISCORD_WORLD_UPDATES_WEBHOOK || '';
if (!hook) {
  console.log('::warning::DISCORD_WORLD_UPDATES_WEBHOOK is not set, so ' + toPost.map(e => e.version).join(', ') + ' was not posted to Discord.');
  process.exit(0);
}
if (!/^https:\/\/(?:discord|discordapp)\.com\/api\/webhooks\/\d+\/[\w-]+$/.test(hook)) throw Error('DISCORD_WORLD_UPDATES_WEBHOOK is not a Discord webhook URL');

const info = await fetch(hook);
if (!info.ok) throw Error('Could not read the Discord webhook: HTTP ' + info.status);
const {channel_id} = await info.json();
if (channel_id !== CHANNEL_ID) throw Error('The webhook posts to channel ' + channel_id + ', not world updates (' + CHANNEL_ID + '). Nothing sent.');

for (const entry of toPost) {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch(hook + '?wait=true', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(message(entry))});
    if (res.ok) { const sent = await res.json().catch(() => ({})); console.log('Posted ' + entry.version + ' to Discord (message ' + (sent.id || '?') + ').'); break; }
    if (res.status === 429 && attempt < 4) {
      const wait = Number((await res.json().catch(() => ({}))).retry_after || 2);
      await new Promise(r => setTimeout(r, Math.ceil(wait * 1000) + 250));
      continue;
    }
    throw Error('Discord refused ' + entry.version + ': HTTP ' + res.status + ' ' + (await res.text()).slice(0, 300));
  }
  await new Promise(r => setTimeout(r, 1200));
}
