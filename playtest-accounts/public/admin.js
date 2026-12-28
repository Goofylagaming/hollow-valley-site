// Studio page: every account, its place and its play stats. All values from
// the server are written with textContent.
(() => {
  const $ = (id) => document.getElementById(id);
  let data = null;
  let sortKey = 'createdAt';
  let sortDown = true;

  async function call(method, route, body) {
    const response = await fetch(`/api/playtest/${route}`, {
      method, credentials: 'same-origin',
      headers: body ? { 'Content-Type': 'application/json' } : {},
      body: body ? JSON.stringify(body) : undefined
    });
    let json = {};
    try { json = await response.json(); } catch { /* empty */ }
    if (!response.ok) throw Object.assign(new Error(json.message || 'Something went wrong.'), { status: response.status });
    return json;
  }
  const day = (value) => value ? new Date(value).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '';
  const hours = (seconds) => (seconds / 3600).toFixed(1);
  const value = (account, key) => {
    const p = account.progress;
    const s = p ? p.summary : {};
    switch (key) {
      case 'lastSeen': return p ? Date.parse(p.lastSeenAt) : 0;
      case 'createdAt': return Date.parse(account.createdAt);
      case 'hours': return p ? p.playSeconds : -1;
      case 'sessions': return p ? p.sessions : -1;
      case 'stage': return s.stage ?? -1;
      case 'level': return s.hunterLevel ?? -1;
      case 'quests': return s.questsDone ?? -1;
      case 'bosses': return s.bossesBeaten ?? -1;
      case 'crashes': return p ? p.crashes : -1;
      case 'build': return p ? p.build : -1;
      default: return String(account[key] || '').toLowerCase();
    }
  };
  function cell(row, text, numeric = false) {
    const td = document.createElement('td');
    td.textContent = text;
    if (numeric) td.className = 'num';
    row.append(td);
    return td;
  }
  function statBox(list, label, text) {
    const box = document.createElement('div');
    const dt = document.createElement('dt'); dt.textContent = label;
    const dd = document.createElement('dd'); dd.textContent = text;
    box.append(dt, dd); list.append(box);
  }
  function action(label, id, status, danger = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `small ${danger ? 'danger' : 'quiet'}`;
    button.textContent = label;
    button.addEventListener('click', async () => {
      button.disabled = true;
      try { await call('POST', 'admin/status', { id, status }); await load(); }
      catch (error) { $('msg').textContent = error.message; button.disabled = false; }
    });
    return button;
  }

  function render() {
    const accounts = data.accounts;
    const played = accounts.filter((a) => a.progress);
    const week = Date.now() - 7 * 86400000;
    const active = played.filter((a) => Date.parse(a.progress.lastSeenAt) >= week);
    const waiting = accounts.filter((a) => a.status === 'waiting');
    $('summary').textContent = `${accounts.length} ${accounts.length === 1 ? "account" : "accounts"}, ${waiting.length} waiting for a place, ${active.length} played in the last 7 days.`;

    const totals = $('totals');
    totals.replaceChildren();
    statBox(totals, 'Accounts', String(accounts.length));
    statBox(totals, 'With a place', String(accounts.filter((a) => a.status === 'approved').length));
    statBox(totals, 'Waiting', String(waiting.length));
    statBox(totals, 'Have played', String(played.length));
    statBox(totals, 'Played this week', String(active.length));
    statBox(totals, 'Hours played', hours(played.reduce((sum, a) => sum + a.progress.playSeconds, 0)));

    $('entry-note').textContent = data.openEntry
      ? 'Open: everyone who signs up gets a place straight away.'
      : 'Closed: new sign-ups wait until you give them a place.';
    $('entry-toggle').textContent = data.openEntry ? 'Switch to approving each person' : 'Let everyone in';

    const reach = $('reach');
    reach.replaceChildren();
    const most = Math.max(1, played.length);
    data.stageReach.forEach(({ stage, testers }) => {
      const line = document.createElement('div'); line.className = 'bar';
      const label = document.createElement('span'); label.textContent = `Stage ${stage}`;
      const track = document.createElement('span'); track.className = 'track';
      const fill = document.createElement('span'); fill.className = 'fill';
      fill.style.width = `${Math.round((testers / most) * 100)}%`;
      track.append(fill);
      const count = document.createElement('span'); count.textContent = String(testers);
      line.append(label, track, count); reach.append(line);
    });

    const rows = $('rows');
    rows.replaceChildren();
    const onlyWaiting = $('only-waiting').checked;
    const sorted = accounts.filter((a) => !onlyWaiting || a.status === 'waiting').sort((a, b) => {
      const left = value(a, sortKey), right = value(b, sortKey);
      const order = left < right ? -1 : left > right ? 1 : 0;
      return sortDown ? -order : order;
    });
    for (const account of sorted) {
      const p = account.progress;
      const s = p ? p.summary : {};
      const row = document.createElement('tr');
      if (p && Date.parse(p.lastSeenAt) < week) row.className = 'quiet';
      cell(row, account.hunterName);
      cell(row, account.email);
      const place = cell(row, '');
      const badge = document.createElement('span');
      badge.className = `status ${account.status}`;
      badge.textContent = account.status === 'approved' ? 'Has a place' : account.status === 'waiting' ? 'Waiting' : 'Removed';
      place.append(badge);
      cell(row, day(account.createdAt));
      cell(row, p ? day(p.lastSeenAt) : 'Never');
      cell(row, p ? `${hours(p.playSeconds)} h` : '', true);
      cell(row, p ? String(p.sessions) : '', true);
      cell(row, s.stage !== undefined ? String(s.stage) : '', true);
      cell(row, s.hunterLevel !== undefined ? String(s.hunterLevel) : '', true);
      cell(row, s.questsDone !== undefined ? String(s.questsDone) : '', true);
      cell(row, s.bossesBeaten !== undefined ? String(s.bossesBeaten) : '', true);
      cell(row, p ? String(p.crashes) : '', true);
      cell(row, p && p.build ? String(p.build) : '', true);
      const actions = cell(row, '');
      if (account.status !== 'approved') actions.append(action('Give a place', account.id, 'approved'));
      if (account.status === 'approved') actions.append(action('Take place away', account.id, 'removed', true));
      rows.append(row);
    }
    $('content').hidden = false;
  }

  document.querySelectorAll('th[data-sort]').forEach((th) => th.addEventListener('click', () => {
    if (sortKey === th.dataset.sort) sortDown = !sortDown; else { sortKey = th.dataset.sort; sortDown = true; }
    render();
  }));
  $('only-waiting').addEventListener('change', render);
  $('entry-toggle').addEventListener('click', async () => {
    try { await call('POST', 'admin/open-entry', { open: !data.openEntry }); await load(); }
    catch (error) { $('msg').textContent = error.message; }
  });

  async function load() {
    try {
      data = await call('GET', 'admin/overview');
      $('msg').textContent = '';
      render();
    } catch (error) {
      $('summary').textContent = '';
      $('msg').textContent = error.status === 401 ? 'Please log in on the playtest page first, then come back here.' : error.message;
    }
  }
  load();
})();
