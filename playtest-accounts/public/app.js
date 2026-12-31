// Sign-up, login and account page. Every value from the server is written
// with textContent, never as HTML.
(() => {
  const $ = (id) => document.getElementById(id);
  const show = (id, on = true) => { $(id).hidden = !on; };
  const sections = ['entry', 'code', 'account'];
  const view = (name) => sections.forEach((s) => show(s, s === name));
  let pendingEmail = '';

  async function call(method, route, body) {
    const response = await fetch(`/api/playtest/${route}`, {
      method, credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined
    });
    let data = {};
    try { data = await response.json(); } catch { /* empty */ }
    if (!response.ok) throw Object.assign(new Error(data.message || 'Something went wrong. Please try again.'), { code: data.error });
    return data;
  }
  function say(id, text, kind = '') { const el = $(id); el.textContent = text; el.className = `msg ${kind}`; }
  async function busy(form, work) {
    const buttons = form.querySelectorAll('button');
    buttons.forEach((b) => { b.disabled = true; });
    try { await work(); } finally { buttons.forEach((b) => { b.disabled = false; }); }
  }

  function tab(which) {
    $('tab-signup').setAttribute('aria-selected', String(which === 'signup'));
    $('tab-login').setAttribute('aria-selected', String(which === 'login'));
    show('form-signup', which === 'signup');
    show('form-login', which === 'login');
  }
  $('tab-signup').addEventListener('click', () => tab('signup'));
  $('tab-login').addEventListener('click', () => tab('login'));

  function toCode(email, data) {
    pendingEmail = email;
    $('code-email').textContent = email;
    $('code-input').value = '';
    say('msg-code', data.previewCode ? `Preview code: ${data.previewCode}` : '', 'good');
    view('code');
    $('code-input').focus();
  }

  $('form-signup').addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    busy(form, async () => {
      say('msg-signup', '');
      if (!$('su-age').checked) return say('msg-signup', 'Please tick the age box to sign up.', 'bad');
      const email = $('su-email').value.trim();
      try {
        const data = await call('POST', 'signup', {
          email, hunterName: $('su-name').value, ageOk: true, newsOptIn: $('su-news').checked
        });
        toCode(email, data);
      } catch (error) { say('msg-signup', error.message, 'bad'); }
    });
  });

  $('form-login').addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    busy(form, async () => {
      say('msg-login', '');
      const email = $('li-email').value.trim();
      try { toCode(email, await call('POST', 'login', { email })); }
      catch (error) { say('msg-login', error.message, 'bad'); }
    });
  });

  $('form-code').addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    busy(form, async () => {
      try {
        await call('POST', 'verify', { email: pendingEmail, code: $('code-input').value, kind: 'web' });
        await load();
      } catch (error) { say('msg-code', error.message, 'bad'); }
    });
  });
  $('code-back').addEventListener('click', () => view('entry'));

  const hours = (seconds) => {
    const h = seconds / 3600;
    return h >= 10 ? `${Math.round(h)} h` : h >= 1 ? `${h.toFixed(1)} h` : `${Math.round(seconds / 60)} min`;
  };
  function stat(list, label, value) {
    const box = document.createElement('div');
    const dt = document.createElement('dt'); dt.textContent = label;
    const dd = document.createElement('dd'); dd.textContent = value;
    box.append(dt, dd); list.append(box);
  }

  // What came back from the trip to Discord, said once and then cleared from the address bar.
  const DISCORD_RESULTS = {
    linked: ['Discord linked. Your stage role is up to date.', 'good'],
    join: ['Discord linked. Join the Primalbound Discord and your role will follow within a few minutes of playing.', 'good'],
    cancelled: ['Linking was cancelled. Nothing was changed.', ''],
    expired: ['That link ran out. Please press Link Discord again.', 'bad'],
    taken: ['That Discord account is already linked to another playtest account.', 'bad'],
    login: ['Please log in here first, then link Discord.', 'bad'],
    no_place: ['Discord roles are for accounts with a playtest place.', 'bad'],
    slow: ['Too many tries. Please wait a few minutes.', 'bad'],
    off: ['The Discord link is not switched on yet.', 'bad'],
    failed: ['Discord could not confirm the link. Please try again in a few minutes.', 'bad']
  };
  const discordResult = DISCORD_RESULTS[new URLSearchParams(location.search).get('discord')] || null;
  if (location.search) history.replaceState(null, '', location.pathname);

  function renderDiscord(d, approved) {
    const on = Boolean(d && d.available && approved);
    show('acc-discord', on);
    if (!on) return;
    show('dc-link', !d.linked);
    show('dc-unlink', d.linked);
    show('dc-join', d.linked && d.state === 'not_in_server');
    const next = d.nextStage ? `Next role: ${d.nextName}, at ${d.nextStage} stages cleared.` : 'You hold the highest stage role there is.';
    if (!d.linked) {
      $('dc-text').textContent = 'Link your Discord account to show how far you have got with a role in the Primalbound Discord, such as "Completed Stage 1000".';
      $('dc-note').textContent = 'We only learn your Discord name and id. We cannot read your messages or see your other servers.';
    } else {
      $('dc-text').textContent = `Linked as ${d.name || 'your Discord account'}. Stages cleared: ${d.stagesCleared}.`;
      $('dc-note').textContent = d.blocked ? 'Stage roles are switched off for this account. Ask the studio in Discord if you think this is a mistake.'
        : d.state === 'not_in_server' ? 'You are not in the Primalbound Discord yet. Join it and your role will follow within a few minutes of playing.'
        : d.earned ? `Your role: ${d.earned}. ${next}` : next;
    }
    if (discordResult) say('msg-discord', discordResult[0], discordResult[1]);
  }

  function render({ account, progress, appDownload, discord }) {
    $('acc-name').textContent = account.hunterName;
    $('acc-email').textContent = account.email;
    const status = $('acc-status');
    status.textContent = account.status === 'approved' ? 'Place confirmed' : 'On the waiting list';
    status.className = `status ${account.status}`;
    show('acc-waiting', account.status === 'waiting');
    show('acc-approved', account.status === 'approved');
    show('acc-download', appDownload === true);
    show('acc-download-help', appDownload === true);
    show('acc-download-note', appDownload !== true);
    show('acc-admin', account.admin === true);
    $('acc-news').checked = account.newsOptIn === true;
    show('acc-progress', Boolean(progress));
    if (progress) {
      const list = $('acc-stats');
      list.replaceChildren();
      const s = progress.summary || {};
      stat(list, 'Time played', hours(progress.playSeconds));
      stat(list, 'Sessions', String(progress.sessions));
      if (s.stage !== undefined) stat(list, 'Next stage to clear', String(s.stage));
      if (s.hunterLevel !== undefined) stat(list, 'Hunter level', String(s.hunterLevel));
      if (s.questsDone !== undefined) stat(list, 'Quests done', String(s.questsDone));
      if (s.bossesBeaten !== undefined) stat(list, 'Bosses beaten', String(s.bossesBeaten));
      $('acc-last').textContent = `Last played ${new Date(progress.lastSeenAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}`
        + (progress.build ? ` on build ${progress.build}.` : '.');
    }
    renderDiscord(discord, account.status === 'approved');
    view('account');
  }

  $('acc-news').addEventListener('change', async (event) => {
    try { await call('POST', 'news', { newsOptIn: event.target.checked }); say('msg-account', 'Saved.', 'good'); }
    catch (error) { event.target.checked = !event.target.checked; say('msg-account', error.message, 'bad'); }
  });
  $('dc-unlink').addEventListener('click', async () => {
    try { await call('POST', 'discord/unlink'); await load(); say('msg-discord', 'Discord unlinked and your stage role removed.', 'good'); }
    catch (error) { say('msg-discord', error.message, 'bad'); }
  });
  $('acc-logout').addEventListener('click', async () => {
    try { await call('POST', 'logout'); } catch { /* already signed out */ }
    view('entry');
  });
  $('acc-delete').addEventListener('click', () => show('acc-confirm', true));
  $('acc-delete-no').addEventListener('click', () => show('acc-confirm', false));
  $('acc-delete-yes').addEventListener('click', async () => {
    try {
      await call('DELETE', 'account');
      show('acc-confirm', false);
      view('entry');
      say('msg-signup', 'Your account and everything in it has been deleted.', 'good');
    } catch (error) { say('msg-account', error.message, 'bad'); }
  });

  // Only a clear "signed out" answer shows the login form. While the server wakes up or the
  // line drops, keep trying, so a logged-in player is not asked for a new code.
  async function load() {
    const waits = [2, 3, 5, 10, 15, 25];
    for (let attempt = 0; ; attempt += 1) {
      try { show('loading', false); render(await call('GET', 'me')); return; }
      catch (error) {
        if (error.code === 'signed_out' || attempt >= waits.length) break;
        show('loading', true);
        await new Promise((done) => setTimeout(done, waits[attempt] * 1000));
      }
    }
    show('loading', false);
    view('entry');
    if (discordResult) say('msg-login', discordResult[0], discordResult[1]);
  }
  call('GET', 'health').then((health) => show('preview', health.preview === true)).catch(() => {});
  load();
})();
