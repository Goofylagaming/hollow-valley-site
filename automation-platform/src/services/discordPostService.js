// Mirror of the newest posts in the public news channels on Discord
// (#announcements and #isle-news). HerbyBot sends the complete list each time,
// so a post edited or deleted on Discord changes or leaves the website too.
const store = require('./automationStore');

const STATE_KEY = 'discord:news-posts';
const MAX_POSTS = 20;

function cleanLine(value, max) {
  return String(value ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanText(value, max) {
  return String(value ?? '').replace(/\r/g, '').replace(/[\x00-\x09\x0b-\x1f\x7f]/g, ' ')
    .replace(/[ ]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
}

function snowflake(value, label) {
  const id = String(value ?? '').trim();
  if (!/^\d{10,24}$/.test(id)) throw new Error(`${label} must be a Discord snowflake`);
  return id;
}

function normalizePost(raw, guildId) {
  const id = snowflake(raw?.id, 'Post ID');
  const channelId = snowflake(raw?.channelId, 'Channel ID');
  const title = cleanLine(raw?.title, 120);
  if (!title) throw new Error('Post title is required');
  const postedAt = new Date(raw?.postedAt);
  if (!Number.isFinite(postedAt.getTime())) throw new Error('Post time is invalid');
  return {
    id,
    channel: cleanLine(raw?.channel, 100) || 'announcements',
    title,
    text: cleanText(raw?.text, 600),
    postedAt: postedAt.toISOString(),
    url: `https://discord.com/channels/${guildId}/${channelId}/${id}`,
  };
}

function syncPosts({ guildId, posts, syncedAt = new Date().toISOString() } = {}) {
  const guild = snowflake(guildId, 'Guild ID');
  if (!Array.isArray(posts)) throw new Error('Posts must be an array');
  if (posts.length > MAX_POSTS) throw new Error(`Post sync exceeds ${MAX_POSTS} posts`);
  const synced = new Date(syncedAt);
  if (!Number.isFinite(synced.getTime()) || synced.getTime() > Date.now() + 60000) throw new Error('Sync time is invalid');
  const normalized = posts.map((post) => normalizePost(post, guild))
    .sort((a, b) => b.postedAt.localeCompare(a.postedAt) || b.id.localeCompare(a.id));
  if (new Set(normalized.map((post) => post.id)).size !== normalized.length) throw new Error('Duplicate post ID');
  store.mutateState(STATE_KEY, (previous) => {
    if (Date.parse(previous?.syncedAt) > synced.getTime()) {
      throw Object.assign(new Error('Post snapshot is older than the accepted snapshot'), { status: 409 });
    }
    return { posts: normalized, syncedAt: synced.toISOString() };
  });
  return { postCount: normalized.length, syncedAt: synced.toISOString() };
}

function getPosts() {
  const value = store.getState(STATE_KEY, null)?.value;
  return { posts: Array.isArray(value?.posts) ? value.posts : [], syncedAt: value?.syncedAt || null };
}

module.exports = { MAX_POSTS, normalizePost, syncPosts, getPosts };
