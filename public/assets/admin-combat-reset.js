const resetButton = document.getElementById('admin-combat-reset');
const resetStatus = document.getElementById('admin-combat-reset-status');

async function resetCombatStats() {
  const steamId = String(document.getElementById('admin-records-steam')?.value || '').trim();
  if (!/^\d{17}$/.test(steamId)) {
    if (resetStatus) resetStatus.textContent = 'Look up or select a player first.';
    return;
  }

  if (!confirm(`Reset all leaderboard kills, deaths and K:D for ${steamId}? Historical combat events will be retained for audit, but this player's leaderboard score will restart from zero.`)) return;

  if (resetButton) resetButton.disabled = true;
  if (resetStatus) resetStatus.textContent = 'Resetting combat stats…';

  try {
    const data = await window.HDS.api('/api/admin-combat/reset', {
      method: 'POST',
      body: JSON.stringify({ steamId, confirm: 'RESET COMBAT' }),
    });
    const reset = data?.reset || {};
    const name = reset.displayName || steamId;
    if (resetStatus) resetStatus.textContent = `${name}'s kills, deaths and K:D were reset.`;
  } catch (error) {
    if (resetStatus) resetStatus.textContent = error.message || 'Could not reset combat stats.';
  } finally {
    if (resetButton) resetButton.disabled = false;
  }
}

resetButton?.addEventListener('click', resetCombatStats);

const killStatus = document.getElementById('admin-kill-feed-status');
const killList = document.getElementById('admin-kill-feed-list');

function line(text) {
  const p = document.createElement('p');
  p.textContent = text;
  return p;
}

function fighterDetail(fighter, role) {
  if (!fighter) return `${role}: not recorded`;
  const bits = [fighter.name || 'Name not recorded'];
  if (fighter.species) bits.push(fighter.species);
  if (Number.isInteger(fighter.growthPercent)) bits.push(`${fighter.growthPercent}% growth`);
  if (fighter.gender) bits.push(fighter.gender);
  if (fighter.discordName) bits.push(`Discord ${fighter.discordName}`);
  if (fighter.steamId) bits.push(`Steam ${fighter.steamId}`);
  return `${role}: ${bits.join(' · ')}`;
}

async function loadKillFeed() {
  if (!killList || !killStatus) return;
  killStatus.textContent = 'Loading recorded kills…';
  killList.replaceChildren();
  try {
    const data = await window.HDS.api('/api/admin-combat/kills');
    const cards = Array.isArray(data?.cards) ? data.cards : [];
    if (!cards.length) {
      killStatus.textContent = data?.enabled
        ? 'No player kills have been recorded for the feed yet.'
        : 'The kill feed is turned off, so there is nothing to show.';
      return;
    }
    killStatus.textContent = 'Staff view. Steam IDs and the logged position stay on this page.';
    for (const card of cards) {
      const block = document.createElement('article');
      const when = card.occurredAt ? new Date(card.occurredAt).toLocaleString('en-AU', { timeZone: 'Australia/Brisbane' }) : 'Time not recorded';
      block.append(line(when));
      block.append(line(card.summary || 'A player was killed.'));
      block.append(line(fighterDetail(card.killer, 'Killer')));
      block.append(line(fighterDetail(card.victim, 'Victim')));
      const position = card.loggedPosition;
      if (position && Number.isFinite(Number(position.x)) && Number.isFinite(Number(position.y))) {
        const z = Number.isFinite(Number(position.z)) ? ` Z ${position.z}` : '';
        block.append(line(`Logged position: X ${position.x} Y ${position.y}${z}`));
      }
      killList.append(block);
    }
  } catch (error) {
    killStatus.textContent = error.message || 'Kill feed details are unavailable.';
  }
}

loadKillFeed();
