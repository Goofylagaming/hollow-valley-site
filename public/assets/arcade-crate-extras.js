'use strict';
// Crate shop, monthly supporter crate and earned-crate progress on the Arcade
// page. Hidden unless the automation service reports a feature switched on.
(() => {
  const host = document.getElementById('arcade-crates');
  if (!host) return;
  const names = { valley: 'Valley', alpha: 'Alpha', prime: 'Prime', event: 'Event' };
  const coin = (n) => Number(n || 0).toLocaleString() + ' VC';
  const keys = new Map();
  const keyFor = (action) => {
    if (!keys.has(action)) keys.set(action, 'crate-' + (crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(16).slice(2)));
    return keys.get(action);
  };

  const panel = document.createElement('div');
  panel.id = 'arcade-crate-extras';
  panel.className = 'arcade-crate-extras';
  panel.hidden = true;
  panel.style.cssText = 'display:grid;gap:14px;margin:12px 0 18px';
  const grid = document.getElementById('crates');
  host.insertBefore(panel, grid || null);

  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  async function call(path, body) {
    const response = await fetch('/api/arcade' + path, body ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    } : {});
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Crates are unavailable right now.');
    return data;
  }

  function say(message) {
    const status = document.getElementById('arcade-status');
    if (status) status.textContent = message;
  }

  function action(label, task) {
    const button = el('button', label, 'arcade-button');
    button.type = 'button';
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        say(await task());
        setTimeout(() => window.location.reload(), 1200);
      } catch (error) {
        say(error.message);
        button.disabled = false;
      }
    });
    return button;
  }

  function updateDisclaimer(state) {
    const note = document.querySelector('.arcade-disclaimer');
    if (!note || !(state.shop.enabled || state.supporter.enabled)) return;
    note.textContent = 'Crates can be earned, or bought with earned Valley Coin. Valley Coin cannot be bought with money. ' +
      'Odds are shown before you open, and supporters get exactly the same odds. No stakes, trading or cash-out.';
  }

  function render(state) {
    panel.replaceChildren();
    const anything = state.shop.enabled || state.supporter.enabled || state.earn.enabled;
    panel.hidden = !anything;
    if (!anything) return;
    updateDisclaimer(state);

    if (state.supporter.enabled && state.supporter.tier) {
      const box = el('div', null, 'arcade-crate-extra');
      box.append(el('h3', 'Supporter crate'));
      box.append(el('p', state.supporter.claimed
        ? `You have claimed this month's ${names[state.supporter.family]} crate. Next one on the 1st (Brisbane).`
        : `One free ${names[state.supporter.family]} crate a month while you support Hollow Valley.`));
      if (!state.supporter.claimed) {
        box.append(action('Claim supporter crate', async () => {
          await call('/crates/supporter', {});
          return 'Supporter crate added. Open it below.';
        }));
      }
      panel.append(box);
    }

    if (state.shop.enabled) {
      const box = el('div', null, 'arcade-crate-extra');
      box.append(el('h3', 'Crate shop'));
      box.append(el('p', `Bought today: ${state.shop.boughtToday} of ${state.shop.dailyLimit}. Odds for each crate are listed below.`));
      const row = el('div', null, 'arcade-crate-shop');
      row.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px';
      for (const [family, price] of Object.entries(state.shop.prices)) {
        row.append(action(`${names[family] || family} crate · ${coin(price)}`, async () => {
          if (!window.confirm(`Buy a ${names[family] || family} crate for ${coin(price)}?`)) throw new Error('Purchase cancelled.');
          const result = await call('/crates/buy', { family, requestKey: keyFor('buy:' + family) });
          keys.delete('buy:' + family);
          return `Bought a ${names[family] || family} crate. Balance ${coin(result.balance)}.`;
        }));
      }
      box.append(row);
      panel.append(box);
    }

    if (state.earn.enabled) {
      const box = el('div', null, 'arcade-crate-extra');
      box.append(el('h3', 'Earn crates in-game'));
      box.append(el('p', `A ${names[state.earn.family]} crate for every ${state.earn.playtimeHours} hours online ` +
        `(${Math.floor(state.earn.playtimeProgressMinutes / 60)}h ${state.earn.playtimeProgressMinutes % 60}m so far) and every ` +
        `${state.earn.killsPerCrate} kills (${state.earn.killProgress} so far).`));
      panel.append(box);
    }
  }

  call('/crates').then(render).catch(() => { panel.hidden = true; });
})();
