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

  function render({ account, progress, appDownload }) {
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
    view('account');
  }

  $('acc-news').addEventListener('change', async (event) => {
    try { await call('POST', 'news', { newsOptIn: event.target.checked }); say('msg-account', 'Saved.', 'good'); }
    catch (error) { event.target.checked = !event.target.checked; say('msg-account', error.message, 'bad'); }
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

  async function load() {
    try { render(await call('GET', 'me')); }
    catch { view('entry'); }
  }
  call('GET', 'health').then((health) => show('preview', health.preview === true)).catch(() => {});
  load();
})();
