// Playtest accounts: sign-up, email-code login, sessions, the game pass,
// play stats and the owner's admin actions. Talks to Postgres through a pool.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  APP_SESSION_DAYS, CODE_MAX_ATTEMPTS, CODE_MINUTES, CODES_PER_HOUR, WEB_SESSION_DAYS,
  cleanCode, cleanEmail, cleanHunterName, cleanReport, hashCode, hashSession,
  newAccountId, newCode, newSessionToken, sameHash, signPass, readPass
} from './core.mjs';
import { milestoneFor } from './discord.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

export class PlaytestError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const fail = (status, code, message) => { throw new PlaytestError(status, code, message); };

const publicAccount = (row, isAdmin) => ({
  id: row.id,
  email: row.email,
  hunterName: row.hunter_name,
  status: row.status,
  newsOptIn: row.news_opt_in,
  createdAt: row.created_at,
  admin: isAdmin
});

export class PlaytestService {
  /**
   * @param {object} options
   * @param {import('pg').Pool} options.pool
   * @param {string} options.secret        keyed-hash secret for login codes
   * @param {object} options.passKey       from loadPassKey()
   * @param {{sendCode:(email:string,code:string)=>Promise<void>}} options.mailer
   * @param {string[]} [options.adminEmails]
   * @param {number} [options.dailyMailCap] login emails allowed per UTC day
   */
  constructor({ pool, secret, passKey, mailer, adminEmails = [], dailyMailCap = 90, openByDefault = false, discord = null, now = () => Date.now() }) {
    this.discord = discord;  // DiscordRoles, or null while the Discord link is not switched on
    this.openByDefault = openByDefault === true;  // used until the studio page's switch is pressed
    if (!secret || secret.length < 32) throw new Error('PLAYTEST_SECRET must be at least 32 characters.');
    this.pool = pool;
    this.secret = secret;
    this.passKey = passKey;
    this.mailer = mailer;
    this.adminEmails = new Set(adminEmails.map((email) => email.trim().toLowerCase()).filter(Boolean));
    this.dailyMailCap = dailyMailCap;
    this.now = now;
  }

  async init() {
    await this.pool.query(fs.readFileSync(path.join(here, 'schema.sql'), 'utf8'));
  }

  isAdmin(emailLower) { return this.adminEmails.has(emailLower); }
  date() { return new Date(this.now()); }

  async openEntry() {
    const { rows } = await this.pool.query("SELECT value FROM pt_settings WHERE key='open_entry'");
    return rows.length ? rows[0].value === true : this.openByDefault;
  }

  // Step 1 of both sign-up and login. The answer is the same whether or not
  // the email has an account, so the form cannot be used to look people up.
  async requestCode({ email, signup = null }) {
    const address = cleanEmail(email);
    if (!address) fail(400, 'bad_email', 'That email address does not look right.');
    let pending = null;
    if (signup) {
      const hunterName = cleanHunterName(signup.hunterName);
      if (!hunterName) fail(400, 'bad_name', 'Hunter names are 3 to 24 letters, numbers, spaces, dashes or underscores, starting with a letter.');
      if (signup.ageOk !== true) fail(400, 'age', 'Please confirm the age rule to sign up.');
      pending = { hunterName, newsOptIn: signup.newsOptIn === true };
    }
    if (this.mailer.kind === 'off') fail(503, 'mail_off', 'Login emails are not switched on yet. Please come back soon.');
    const now = this.date();
    const account = (await this.pool.query('SELECT id,status FROM pt_accounts WHERE email_lower=$1', [address.lower])).rows[0];
    if (account?.status === 'removed') return { sent: false };
    // Said plainly: a silent "sent" left people waiting for an email that never came.
    if (!account && !pending) fail(404, 'no_account', 'No playtest account uses this email yet. Choose Sign up first.');
    if (account) pending = null;

    const existing = (await this.pool.query(
      'SELECT sent_in_window,window_started_at FROM pt_login_codes WHERE email_lower=$1', [address.lower])).rows[0];
    const windowOpen = existing && now - existing.window_started_at < 3600_000;
    if (windowOpen && existing.sent_in_window >= CODES_PER_HOUR) {
      fail(429, 'too_many_codes', 'Too many codes were sent to this email. Please try again in an hour.');
    }
    const slot = await this.pool.query(
      `INSERT INTO pt_mail_days(day,sent) VALUES ($1::date,1)
       ON CONFLICT (day) DO UPDATE SET sent=pt_mail_days.sent+1 WHERE pt_mail_days.sent<$2 RETURNING sent`,
      [now.toISOString().slice(0, 10), this.dailyMailCap]);
    if (!slot.rowCount) fail(503, 'mail_full', 'We have sent all the login emails we can today. Please try again tomorrow.');

    const code = newCode();
    await this.pool.query(
      `INSERT INTO pt_login_codes(email_lower,code_hash,expires_at,attempts,sent_in_window,window_started_at,pending_signup)
       VALUES ($1,$2,$3,0,1,$4,$5)
       ON CONFLICT (email_lower) DO UPDATE SET code_hash=$2,expires_at=$3,attempts=0,pending_signup=$5,
         sent_in_window=CASE WHEN $6 THEN pt_login_codes.sent_in_window+1 ELSE 1 END,
         window_started_at=CASE WHEN $6 THEN pt_login_codes.window_started_at ELSE $4 END`,
      [address.lower, hashCode(this.secret, address.lower, code), new Date(now.getTime() + CODE_MINUTES * 60_000),
        now, pending ? JSON.stringify({ ...pending, email: address.email }) : null, Boolean(windowOpen)]);
    try {
      await this.mailer.sendCode(address.email, code);
    } catch (error) {
      console.error('Playtest login email failed:', error.message);
      fail(502, 'mail_failed', 'The login email could not be sent. Please try again in a few minutes.');
    }
    return { sent: true };
  }

  // Step 2: check the code. A correct code logs in, and for a new email it
  // also creates the account from the details given at sign-up.
  async verifyCode({ email, code, kind = 'web' }) {
    const address = cleanEmail(email);
    const digits = cleanCode(code);
    const wrong = () => fail(401, 'bad_code', 'That code is not right or has run out. Ask for a new one.');
    if (!address || !digits) wrong();
    if (kind !== 'web' && kind !== 'app') fail(400, 'bad_kind', 'Unknown login kind.');
    const now = this.date();
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const row = (await client.query('SELECT * FROM pt_login_codes WHERE email_lower=$1 FOR UPDATE', [address.lower])).rows[0];
      const usable = row && row.expires_at > now && row.attempts < CODE_MAX_ATTEMPTS;
      if (!usable || !sameHash(row.code_hash.trim(), hashCode(this.secret, address.lower, digits))) {
        if (row) await client.query('UPDATE pt_login_codes SET attempts=attempts+1 WHERE email_lower=$1', [address.lower]);
        await client.query('COMMIT');
        wrong();
      }
      // Keep the hourly counter, but make the code itself unusable.
      await client.query("UPDATE pt_login_codes SET expires_at=$2,pending_signup=NULL WHERE email_lower=$1", [address.lower, now]);
      let account = (await client.query('SELECT * FROM pt_accounts WHERE email_lower=$1 FOR UPDATE', [address.lower])).rows[0];
      if (account?.status === 'removed') { await client.query('COMMIT'); wrong(); }
      if (!account) {
        const pending = row.pending_signup;
        if (!pending) { await client.query('COMMIT'); wrong(); }
        const setting = (await client.query("SELECT value FROM pt_settings WHERE key='open_entry'")).rows;
        const open = setting.length ? setting[0].value === true : this.openByDefault;
        const approved = open || this.isAdmin(address.lower);
        account = (await client.query(
          `INSERT INTO pt_accounts(id,email,email_lower,hunter_name,status,news_opt_in,age_confirmed_at,created_at,approved_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8) RETURNING *`,
          [newAccountId(), pending.email || address.email, address.lower, pending.hunterName,
            approved ? 'approved' : 'waiting', pending.newsOptIn === true, now, approved ? now : null])).rows[0];
      }
      const token = newSessionToken();
      const days = kind === 'app' ? APP_SESSION_DAYS : WEB_SESSION_DAYS;
      await client.query('INSERT INTO pt_sessions(token_hash,account_id,kind,expires_at,created_at) VALUES ($1,$2,$3,$4,$5)',
        [hashSession(token), account.id, kind, new Date(now.getTime() + days * 86400_000), now]);
      await client.query('UPDATE pt_accounts SET last_login_at=$2 WHERE id=$1', [account.id, now]);
      await client.query('COMMIT');
      return { token, days, account: publicAccount(account, this.isAdmin(account.email_lower)) };
    } catch (error) {
      if (!(error instanceof PlaytestError)) await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async accountForToken(token) {
    if (!token) return null;
    const { rows } = await this.pool.query(
      `SELECT a.*, s.kind AS session_kind FROM pt_sessions s JOIN pt_accounts a ON a.id=s.account_id
       WHERE s.token_hash=$1 AND s.expires_at>$2 AND a.status<>'removed'`, [hashSession(token), this.date()]);
    return rows[0] || null;
  }

  // The game holds no login, only the signed pass the tester app saved for it.
  async accountForPass(pass) {
    const payload = readPass(this.passKey, pass, this.now());
    if (!payload) return null;
    const { rows } = await this.pool.query(`SELECT * FROM pt_accounts WHERE id=$1 AND status<>'removed'`, [payload.sub]);
    return rows[0] || null;
  }

  describe(account) { return publicAccount(account, this.isAdmin(account.email_lower)); }

  async logout(token) {
    await this.pool.query('DELETE FROM pt_sessions WHERE token_hash=$1', [hashSession(token)]);
  }

  async setNews(account, newsOptIn) {
    await this.pool.query('UPDATE pt_accounts SET news_opt_in=$2 WHERE id=$1', [account.id, newsOptIn === true]);
  }

  // Removes the account, its logins and its play stats in one go.
  async deleteAccount(account) {
    await this.#dropDiscordRoles(account.id, 'Playtest account deleted');
    await this.pool.query('DELETE FROM pt_login_codes WHERE email_lower=$1', [account.email_lower]);
    await this.pool.query('DELETE FROM pt_accounts WHERE id=$1', [account.id]);
  }

  requireApproved(account) {
    if (account.status !== 'approved') fail(403, 'not_approved', 'This account does not have a playtest place yet.');
  }

  issuePass(account) {
    this.requireApproved(account);
    return signPass(this.passKey, { accountId: account.id, hunterName: account.hunter_name, now: this.now() });
  }

  async report(account, body) {
    this.requireApproved(account);
    const report = cleanReport(body);
    if (!report) fail(400, 'bad_report', 'That progress report could not be read.');
    const now = this.date();
    await this.pool.query(
      `INSERT INTO pt_progress(account_id,game_version,build,sessions,play_seconds,crashes,summary,first_seen_at,last_seen_at,best_stage)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9)
       ON CONFLICT (account_id) DO UPDATE SET
         game_version=CASE WHEN $2<>'' THEN $2 ELSE pt_progress.game_version END,
         build=GREATEST(pt_progress.build,$3),
         sessions=pt_progress.sessions+$4,
         play_seconds=pt_progress.play_seconds+$5,
         crashes=pt_progress.crashes+$6,
         summary=pt_progress.summary||$7::jsonb,
         best_stage=GREATEST(pt_progress.best_stage,$9),
         last_seen_at=$8`,
      [account.id, report.version, report.build, report.event === 'start' ? 1 : 0, report.playSeconds,
        report.event === 'crash' ? 1 : 0, JSON.stringify(report.summary), now, report.summary.stage || 0]);
    // A report is never refused because Discord is slow or down.
    await this.syncDiscord(account.id).catch((error) => console.error('Discord role sync failed:', error.message));
    return { saved: true };
  }

  async progressFor(account) {
    const { rows } = await this.pool.query('SELECT * FROM pt_progress WHERE account_id=$1', [account.id]);
    return rows[0] ? progressView(rows[0]) : null;
  }

  // ---- Owner's page ------------------------------------------------------
  requireAdmin(account) {
    if (!this.isAdmin(account.email_lower)) fail(403, 'not_admin', 'This page is for the studio only.');
  }

  async adminOverview(account) {
    this.requireAdmin(account);
    const { rows } = await this.pool.query(
      `SELECT a.id,a.email,a.hunter_name,a.status,a.news_opt_in,a.created_at,a.approved_at,a.last_login_at,
              p.game_version,p.build,p.sessions,p.play_seconds,p.crashes,p.summary,p.first_seen_at,p.last_seen_at,
              a.discord_roles_blocked,d.discord_name,d.sync_state,d.synced_role
       FROM pt_accounts a LEFT JOIN pt_progress p ON p.account_id=a.id
       LEFT JOIN pt_discord_links d ON d.account_id=a.id ORDER BY a.created_at DESC`);
    const roleIds = this.discord ? await this.discordRoleIds() : {};
    const roleName = (id) => this.discord?.milestones.find((m) => roleIds[m.stage] === id)?.name || '';
    const accounts = rows.map((row) => ({
      id: row.id, email: row.email, hunterName: row.hunter_name, status: row.status, newsOptIn: row.news_opt_in,
      createdAt: row.created_at, approvedAt: row.approved_at, lastLoginAt: row.last_login_at,
      progress: row.last_seen_at ? progressView(row) : null,
      discord: row.discord_name === null ? null : { name: row.discord_name, state: row.sync_state, role: roleName(row.synced_role) },
      discordRolesBlocked: row.discord_roles_blocked
    }));
    const discord = this.discord
      ? { on: true, milestones: this.discord.milestones.map((m) => ({ ...m, ready: Boolean(roleIds[m.stage]) })) }
      : { on: false, milestones: [] };
    return { openEntry: await this.openEntry(), accounts, stageReach: stageReach(accounts), discord };
  }

  async adminSetStatus(account, targetId, status) {
    this.requireAdmin(account);
    if (!['waiting', 'approved', 'removed'].includes(status)) fail(400, 'bad_status', 'Unknown status.');
    if (typeof targetId !== 'string' || !/^[0-9a-f-]{36}$/.test(targetId)) fail(400, 'bad_id', 'Unknown account.');
    if (targetId === account.id && status !== 'approved') fail(400, 'self', 'You cannot remove your own place.');
    const now = this.date();
    const result = await this.pool.query(
      `UPDATE pt_accounts SET status=$2, approved_at=CASE WHEN $2='approved' THEN COALESCE(approved_at,$3) ELSE approved_at END
       WHERE id=$1`, [targetId, status, now]);
    if (!result.rowCount) fail(404, 'bad_id', 'Unknown account.');
    // Taking a place away also signs the account out everywhere.
    if (status === 'removed') await this.pool.query('DELETE FROM pt_sessions WHERE account_id=$1', [targetId]);
    await this.syncDiscord(targetId, { force: true }).catch((error) => console.error('Discord role sync failed:', error.message));
    return { status };
  }

  async adminSetOpenEntry(account, open) {
    this.requireAdmin(account);
    await this.pool.query(
      `INSERT INTO pt_settings(key,value) VALUES ('open_entry',$1::jsonb)
       ON CONFLICT (key) DO UPDATE SET value=$1::jsonb`, [JSON.stringify(open === true)]);
    return { openEntry: open === true };
  }

  // ---- Discord stage roles ----------------------------------------------
  // Role ids by milestone stage, saved when the studio presses "Set up roles".
  async discordRoleIds() {
    const { rows } = await this.pool.query("SELECT value FROM pt_settings WHERE key='discord_roles'");
    const value = rows[0]?.value;
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  }

  async #discordRow(accountId) {
    const { rows } = await this.pool.query(
      `SELECT d.*, a.status, a.discord_roles_blocked,
              GREATEST(COALESCE(p.best_stage,0), COALESCE((p.summary->>'stage')::int,0)) AS frontier
       FROM pt_discord_links d JOIN pt_accounts a ON a.id=d.account_id
       LEFT JOIN pt_progress p ON p.account_id=d.account_id WHERE d.account_id=$1`, [accountId]);
    return rows[0] || null;
  }

  // What the account page shows. Stages cleared = the stage the hunter stands before, minus one.
  async discordView(account) {
    if (!this.discord) return { available: false };
    const row = await this.#discordRow(account.id);
    const frontier = row ? row.frontier
      : (await this.pool.query(`SELECT GREATEST(best_stage, COALESCE((summary->>'stage')::int,0)) AS f FROM pt_progress WHERE account_id=$1`, [account.id])).rows[0]?.f || 0;
    const cleared = Math.max(0, frontier - 1);
    const earned = milestoneFor(this.discord.milestones, cleared);
    const next = this.discord.milestones.find((m) => m.stage > cleared) || null;
    return {
      available: true, linked: Boolean(row), name: row?.discord_name || '', state: row?.sync_state || null,
      stagesCleared: cleared, earned: earned?.name || null, nextStage: next?.stage || null, nextName: next?.name || null,
      blocked: account.discord_roles_blocked === true
    };
  }

  async linkDiscord(account, user) {
    if (!this.discord) fail(503, 'discord_off', 'The Discord link is not switched on yet.');
    this.requireApproved(account);
    const other = (await this.pool.query('SELECT account_id FROM pt_discord_links WHERE discord_id=$1', [user.id])).rows[0];
    if (other && other.account_id !== account.id) fail(409, 'discord_taken', 'That Discord account is already linked to another playtest account.');
    const mine = (await this.pool.query('SELECT discord_id FROM pt_discord_links WHERE account_id=$1', [account.id])).rows[0];
    if (mine && mine.discord_id !== user.id) await this.#dropDiscordRoles(account.id, 'Playtest account linked to another Discord');
    try {
      await this.pool.query(
        `INSERT INTO pt_discord_links(account_id,discord_id,discord_name,linked_at) VALUES ($1,$2,$3,$4)
         ON CONFLICT (account_id) DO UPDATE SET discord_id=$2,discord_name=$3,linked_at=$4,synced_role=NULL,sync_state='pending',last_try_at=NULL`,
        [account.id, user.id, user.name, this.date()]);
    } catch (error) {
      if (error.code === '23505') fail(409, 'discord_taken', 'That Discord account is already linked to another playtest account.');
      throw error;
    }
    return this.syncDiscord(account.id, { force: true });
  }

  async unlinkDiscord(account) {
    await this.#dropDiscordRoles(account.id, 'Playtest account unlinked');
    await this.pool.query('DELETE FROM pt_discord_links WHERE account_id=$1', [account.id]);
    return { linked: false };
  }

  // Best effort: an account can always be unlinked or deleted, even when Discord is down.
  async #dropDiscordRoles(accountId, reason) {
    if (!this.discord) return;
    const row = (await this.pool.query('SELECT discord_id FROM pt_discord_links WHERE account_id=$1', [accountId])).rows[0];
    if (!row) return;
    try { await this.discord.setMilestoneRole(row.discord_id, null, Object.values(await this.discordRoleIds()), reason); }
    catch (error) { console.error('Discord role removal failed:', error.message); }
  }

  /**
   * Makes the linked Discord member hold the one role their progress has
   * earned. Talks to Discord only when something changed, or every 10
   * minutes while the last try did not work (not in the server yet, an error).
   */
  async syncDiscord(accountId, { force = false } = {}) {
    if (!this.discord) return { state: 'off' };
    const row = await this.#discordRow(accountId);
    if (!row) return { state: 'unlinked' };
    const roleIds = await this.discordRoleIds();
    const all = Object.values(roleIds);
    if (!all.length) return { state: 'pending' };   // the studio has not set the roles up yet
    const allowed = row.status === 'approved' && !row.discord_roles_blocked;
    const earned = allowed ? milestoneFor(this.discord.milestones.filter((m) => roleIds[m.stage]), row.frontier - 1) : null;
    const want = earned ? roleIds[earned.stage] : '';
    const now = this.date();
    if (!force) {
      if (row.sync_state === 'done' && row.synced_role === want) return { state: 'done', role: earned?.name || null };
      if (row.sync_state !== 'done' && row.last_try_at && now - row.last_try_at < 600_000) return { state: row.sync_state };
    }
    let state;
    try {
      state = await this.discord.setMilestoneRole(row.discord_id, want || null, all,
        earned ? `Primalbound playtest: ${earned.stage} stages cleared` : 'Primalbound playtest: no stage role');
    } catch (error) {
      console.error('Discord role sync failed:', error.message);
      state = 'error';
    }
    await this.pool.query('UPDATE pt_discord_links SET sync_state=$2,synced_role=CASE WHEN $2=\'done\' THEN $3 ELSE synced_role END,last_try_at=$4 WHERE account_id=$1',
      [accountId, state, want, now]);
    return { state, role: state === 'done' ? earned?.name || null : null };
  }

  // The studio's button: finds each milestone role by name in the server,
  // makes the ones that are missing, remembers their ids, then brings every
  // linked tester up to date. Safe to press again.
  async adminDiscordSetup(account) {
    this.requireAdmin(account);
    if (!this.discord) fail(503, 'discord_off', 'The Discord link is not switched on yet.');
    let existing;
    const ids = {};
    const made = [];
    try {
      existing = await this.discord.listRoles();
      for (const m of this.discord.milestones) {
        let role = existing.find((r) => r.name === m.name);
        if (!role) { role = await this.discord.createRole(m.name); made.push(m.name); }
        ids[m.stage] = role.id;
      }
    } catch (error) {
      console.error('Discord role setup failed:', error.message);
      fail(502, 'discord_failed', `Discord would not let the bot set up the roles: ${error.message}`);
    }
    await this.pool.query(
      `INSERT INTO pt_settings(key,value) VALUES ('discord_roles',$1::jsonb) ON CONFLICT (key) DO UPDATE SET value=$1::jsonb`, [JSON.stringify(ids)]);
    const { rows } = await this.pool.query('SELECT account_id FROM pt_discord_links');
    for (const row of rows) await this.syncDiscord(row.account_id, { force: true });
    return { made, roles: this.discord.milestones.map((m) => ({ ...m, ready: true })), synced: rows.length };
  }

  // For a tester whose numbers cannot be right: takes their stage role away and keeps it away.
  async adminDiscordBlock(account, targetId, blocked) {
    this.requireAdmin(account);
    if (typeof targetId !== 'string' || !/^[0-9a-f-]{36}$/.test(targetId)) fail(400, 'bad_id', 'Unknown account.');
    const result = await this.pool.query('UPDATE pt_accounts SET discord_roles_blocked=$2 WHERE id=$1', [targetId, blocked === true]);
    if (!result.rowCount) fail(404, 'bad_id', 'Unknown account.');
    await this.syncDiscord(targetId, { force: true });
    return { blocked: blocked === true };
  }

  async cleanup() {
    const now = this.date();
    await this.pool.query("DELETE FROM pt_login_codes WHERE expires_at<$1 AND window_started_at<$2", [now, new Date(now - 3600_000)]);
    await this.pool.query('DELETE FROM pt_sessions WHERE expires_at<$1', [now]);
    await this.pool.query("DELETE FROM pt_mail_days WHERE day<($1::date - 30)", [now.toISOString().slice(0, 10)]);
  }
}

function progressView(row) {
  return {
    version: row.game_version, build: row.build, sessions: row.sessions,
    playSeconds: Number(row.play_seconds), crashes: row.crashes, summary: row.summary || {},
    firstSeenAt: row.first_seen_at, lastSeenAt: row.last_seen_at
  };
}

// How many testers who have played reached each stage band, to show where people stop.
export const STAGE_BANDS = [1, 5, 10, 25, 50, 100, 200, 500, 1000];
export function stageReach(accounts) {
  const stages = accounts.filter((a) => a.progress).map((a) => a.progress.summary.stage || 0);
  return STAGE_BANDS.map((stage) => ({ stage, testers: stages.filter((s) => s >= stage).length }));
}
