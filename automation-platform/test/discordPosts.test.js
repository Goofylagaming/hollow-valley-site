const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

process.env.AUTOMATION_DB_PATH = ':memory:';
process.env.HERBYBOT_AUTOMATION_TOKEN = 'herbybot-posts-test-token';
process.env.HOLLOW_VALLEY_API_TOKEN = 'website-posts-test-token';

const GUILD = '1540359454627725382';
const post = (id, extra = {}) => ({ id, channelId: '1540360927470424065', channel: 'announcements', title: `Post ${id}`, text: 'Hello\n\n\n\nworld', postedAt: '2026-12-24T10:00:00Z', ...extra });

test('Discord posts mirror the full list: edits and deletions follow', async (t) => {
  const app = express();
  app.use(express.json());
  app.use('/api/herbybot', require('../src/routes/herbyBotRoutes'));
  app.use('/api/website', require('../src/routes/websiteRoutes'));
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const send = (body, token = 'herbybot-posts-test-token') => fetch(`${base}/api/herbybot/posts/sync`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  });
  const read = async () => (await (await fetch(`${base}/api/website/discord-posts`, { headers: { Authorization: 'Bearer website-posts-test-token' } })).json()).posts;

  assert.equal((await send({ guildId: GUILD, posts: [] }, 'wrong')).status, 401);
  assert.deepEqual(await read(), []);
  const newer = post('1540360927470424099', { postedAt: '2026-12-24T12:00:00Z' });
  assert.equal((await send({ guildId: GUILD, posts: [post('1540360927470424098'), newer] })).status, 200);
  let posts = await read();
  assert.deepEqual(posts.map((p) => p.id), ['1540360927470424099', '1540360927470424098']);
  assert.equal(posts[0].text, 'Hello\n\nworld');
  assert.equal(posts[0].url, `https://discord.com/channels/${GUILD}/1540360927470424065/1540360927470424099`);

  assert.equal((await send({ guildId: GUILD, posts: [{ ...newer, title: 'Edited' }] })).status, 200);
  posts = await read();
  assert.deepEqual(posts.map((p) => p.title), ['Edited']);

  assert.equal((await send({ guildId: GUILD, posts: [], syncedAt: '2026-01-01T00:00:00Z' })).status, 409);
  assert.equal((await send({ guildId: GUILD, posts: [post('nope')] })).status, 400);
  assert.equal((await send({ guildId: GUILD, posts: [newer, newer] })).status, 400);
  assert.equal((await read()).length, 1);
});
