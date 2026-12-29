// Discord side of the stage roles: the "Link Discord" sign-in (OAuth2, scope
// "identify" only) and the bot calls that give and take milestone roles.
// Nothing here touches the database. `fetch` can be swapped for tests.
import { createHmac, timingSafeEqual } from 'node:crypto';

const API = 'https://discord.com/api/v10';
const STATE_MINUTES = 10;
const UNKNOWN_MEMBER = 10007;

// "Stages cleared" needed for each role, lowest first. The game reports the
// stage a hunter stands before, so stages cleared = reported stage - 1.
export const DEFAULT_MILESTONES = [
  { stage: 50, name: 'Completed Stage 50' },
  { stage: 250, name: 'Completed Stage 250' },
  { stage: 500, name: 'Completed Stage 500' },
  { stage: 1000, name: 'Completed Stage 1000' },
  { stage: 2500, name: 'Completed Stage 2500' },
  { stage: 5000, name: 'Completed Stage 5000' },
  { stage: 11000, name: 'Completed Stage 11000' }
];

// "50:Completed Stage 50,1000:Island One Conqueror" -> sorted list. Bad input
// falls back to the defaults, so a typing slip cannot switch every role off.
export function parseMilestones(text) {
  if (typeof text !== 'string' || !text.trim()) return DEFAULT_MILESTONES;
  const seen = new Set();
  const list = [];
  for (const part of text.split(',')) {
    const at = part.indexOf(':');
    const stage = Number(part.slice(0, at).trim());
    const name = part.slice(at + 1).trim();
    if (at < 1 || !Number.isInteger(stage) || stage < 1 || stage > 100000 || !name || name.length > 100 || seen.has(stage)) return DEFAULT_MILESTONES;
    seen.add(stage);
    list.push({ stage, name });
  }
  return list.length && list.length <= 25 ? list.sort((a, b) => a.stage - b.stage) : DEFAULT_MILESTONES;
}

// The highest milestone at or below the number of stages cleared, or null.
export function milestoneFor(milestones, stagesCleared) {
  let best = null;
  for (const m of milestones) if (stagesCleared >= m.stage) best = m;
  return best;
}

export class DiscordError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

export class DiscordRoles {
  /**
   * @param {object} o
   * @param {string} o.clientId      the Discord application's id
   * @param {string} o.clientSecret  its OAuth2 secret
   * @param {string} o.botToken      its bot token (needs Manage Roles in the server)
   * @param {string} o.guildId       the Discord server
   * @param {string} o.publicUrl     this site's address, for the return link
   * @param {string} o.secret        keys the sign-in state
   */
  constructor({ clientId, clientSecret, botToken, guildId, publicUrl, secret, milestones = DEFAULT_MILESTONES, fetch: fetchImpl = fetch, now = () => Date.now() }) {
    for (const [name, value] of Object.entries({ clientId, clientSecret, botToken, guildId, publicUrl, secret })) {
      if (!value || typeof value !== 'string') throw new Error(`Discord roles: ${name} is missing.`);
    }
    if (!/^\d{5,25}$/.test(clientId) || !/^\d{5,25}$/.test(guildId)) throw new Error('Discord roles: the application id and server id must be numbers.');
    this.clientId = clientId;
    this.clientSecret = clientSecret;
    this.botToken = botToken;
    this.guildId = guildId;
    this.redirectUri = `${publicUrl.replace(/\/+$/, '')}/api/playtest/discord/callback`;
    this.secret = secret;
    this.milestones = milestones;
    this.fetch = fetchImpl;
    this.now = now;
  }

  // ---- Sign-in ----------------------------------------------------------
  // The state ties the trip to Discord and back to one login on this site,
  // so a link made by someone else cannot be dropped onto another account.
  state(sessionKey) {
    const expires = Math.floor(this.now() / 1000) + STATE_MINUTES * 60;
    return `${expires}.${this.#mac(sessionKey, expires)}`;
  }
  stateOk(sessionKey, state) {
    if (typeof state !== 'string') return false;
    const [expires, mac, extra] = state.split('.');
    if (!/^\d{9,12}$/.test(expires || '') || !mac || extra !== undefined) return false;
    if (Number(expires) * 1000 < this.now()) return false;
    const want = Buffer.from(this.#mac(sessionKey, Number(expires)));
    const got = Buffer.from(mac);
    return want.length === got.length && timingSafeEqual(want, got);
  }
  #mac(sessionKey, expires) {
    return createHmac('sha256', this.secret).update(`discord-link:${sessionKey}:${expires}`).digest('base64url');
  }

  authorizeUrl(sessionKey) {
    const query = new URLSearchParams({
      response_type: 'code', client_id: this.clientId, scope: 'identify',
      redirect_uri: this.redirectUri, state: this.state(sessionKey), prompt: 'consent'
    });
    return `https://discord.com/oauth2/authorize?${query}`;
  }

  // Swaps the one-time code for the person's Discord id and name, then hands
  // the access back to Discord straight away: nothing of it is kept.
  async identify(code) {
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(code)) throw new DiscordError(400, 'bad_code', 'Discord did not confirm the link.');
    const form = (fields) => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.clientId, client_secret: this.clientSecret, ...fields }).toString()
    });
    const granted = await this.fetch(`${API}/oauth2/token`, form({ grant_type: 'authorization_code', code, redirect_uri: this.redirectUri }));
    if (!granted.ok) throw new DiscordError(502, 'oauth', `Discord refused the link (${granted.status}).`);
    const token = (await granted.json()).access_token;
    if (typeof token !== 'string' || !token) throw new DiscordError(502, 'oauth', 'Discord sent no access.');
    try {
      const me = await this.fetch(`${API}/users/@me`, { headers: { Authorization: `Bearer ${token}` } });
      if (!me.ok) throw new DiscordError(502, 'oauth', `Discord would not say who linked (${me.status}).`);
      const user = await me.json();
      if (typeof user.id !== 'string' || !/^\d{5,25}$/.test(user.id)) throw new DiscordError(502, 'oauth', 'Discord sent no user id.');
      const name = String(user.global_name || user.username || '').slice(0, 64);
      return { id: user.id, name };
    } finally {
      await this.fetch(`${API}/oauth2/token/revoke`, form({ token, token_type_hint: 'access_token' })).catch(() => {});
    }
  }

  // ---- Bot calls --------------------------------------------------------
  async #bot(method, route, { body, reason } = {}) {
    const headers = { Authorization: `Bot ${this.botToken}` };
    if (body) headers['Content-Type'] = 'application/json';
    if (reason) headers['X-Audit-Log-Reason'] = encodeURIComponent(reason).slice(0, 500);
    for (let attempt = 0; ; attempt += 1) {
      const response = await this.fetch(`${API}${route}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
      if (response.status === 429 && attempt < 2) {
        let wait = 1;
        try { wait = Number((await response.json()).retry_after) || 1; } catch { /* keep 1 s */ }
        if (wait > 5) throw new DiscordError(429, 'busy', 'Discord asked us to slow down.');
        await new Promise((resolve) => setTimeout(resolve, Math.ceil(wait * 1000)));
        continue;
      }
      if (response.status === 204) return null;
      let data = null;
      try { data = await response.json(); } catch { /* no body */ }
      if (!response.ok) throw new DiscordError(response.status, data?.code ?? 'discord', data?.message || `Discord answered ${response.status}.`);
      return data;
    }
  }

  /** Role ids the member holds, or null when they are not in the server. */
  async memberRoles(userId) {
    try { return (await this.#bot('GET', `/guilds/${this.guildId}/members/${userId}`)).roles || []; }
    catch (error) { if (error.code === UNKNOWN_MEMBER || error.status === 404) return null; throw error; }
  }
  addRole(userId, roleId, reason) { return this.#bot('PUT', `/guilds/${this.guildId}/members/${userId}/roles/${roleId}`, { reason }); }
  removeRole(userId, roleId, reason) { return this.#bot('DELETE', `/guilds/${this.guildId}/members/${userId}/roles/${roleId}`, { reason }); }
  async listRoles() { return (await this.#bot('GET', `/guilds/${this.guildId}/roles`)).map((role) => ({ id: role.id, name: role.name })); }
  async createRole(name) {
    const role = await this.#bot('POST', `/guilds/${this.guildId}/roles`, {
      body: { name, permissions: '0', hoist: false, mentionable: false }, reason: 'Primalbound playtest stage roles'
    });
    return { id: role.id, name: role.name };
  }

  /**
   * Makes the member hold exactly `wantRoleId` out of `allRoleIds` (or none
   * of them when it is null). Returns 'done' or 'not_in_server'.
   */
  async setMilestoneRole(userId, wantRoleId, allRoleIds, reason) {
    const held = await this.memberRoles(userId);
    if (held === null) return 'not_in_server';
    for (const roleId of allRoleIds) {
      if (roleId !== wantRoleId && held.includes(roleId)) await this.removeRole(userId, roleId, reason);
    }
    if (wantRoleId && !held.includes(wantRoleId)) await this.addRole(userId, wantRoleId, reason);
    return 'done';
  }
}

/** Builds the Discord side from the environment, or null when it is not switched on. */
export function discordFromEnv(env, secret) {
  const keys = ['DISCORD_CLIENT_ID', 'DISCORD_CLIENT_SECRET', 'DISCORD_BOT_TOKEN', 'DISCORD_GUILD_ID', 'PLAYTEST_PUBLIC_URL'];
  const set = keys.filter((key) => env[key]);
  if (!set.length || (set.length === 1 && set[0] === 'PLAYTEST_PUBLIC_URL')) return null;
  if (set.length < keys.length) {
    console.warn(`Discord stage roles are off: still missing ${keys.filter((key) => !env[key]).join(', ')}.`);
    return null;
  }
  return new DiscordRoles({
    clientId: env.DISCORD_CLIENT_ID.trim(), clientSecret: env.DISCORD_CLIENT_SECRET.trim(), botToken: env.DISCORD_BOT_TOKEN.trim(),
    guildId: env.DISCORD_GUILD_ID.trim(), publicUrl: env.PLAYTEST_PUBLIC_URL.trim(), secret,
    milestones: parseMilestones(env.PLAYTEST_DISCORD_MILESTONES)
  });
}
