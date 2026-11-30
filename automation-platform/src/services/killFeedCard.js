'use strict';

// Public kill cards are built from allowlisted fields only. Steam IDs,
// Discord IDs and map positions are never copied into the public object.

function cleanText(value, max) {
  const text = String(value || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().replace(/\s+/g, ' ');
  return text ? text.slice(0, max) : '';
}

function cleanName(value) {
  const name = cleanText(value, 80);
  if (!name || /\d{15,}/.test(name)) return null;
  return name;
}

function cleanSpeciesLabel(value) {
  const name = cleanText(value, 40);
  if (!/^[A-Za-z][A-Za-z0-9' _-]{0,39}$/.test(name)) return null;
  return name;
}

function titleSpecies(value) {
  const key = cleanText(value, 40).toLowerCase();
  if (!/^[a-z][a-z-]{1,39}$/.test(key)) return null;
  return key.charAt(0).toUpperCase() + key.slice(1);
}

function cleanGender(value) {
  const gender = cleanText(value, 16);
  return /^[A-Za-z]{3,16}$/.test(gender) ? gender : null;
}

function cleanGrowth(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 1.5) return null;
  return Math.round(number * 1e6) / 1e6;
}

function growthPercent(value) {
  const growth = cleanGrowth(value);
  if (growth === null) return null;
  const percent = Math.round(growth * 100);
  return percent >= 0 && percent <= 150 ? percent : null;
}

function cleanDiscordName(value) {
  const name = cleanText(value, 32);
  if (!name || /\d{15,}/.test(name) || /[<>@#]/.test(name)) return null;
  return name;
}

function escapeDiscord(value) {
  return String(value || '')
    .replaceAll('\\', '\\\\')
    .replaceAll('*', '\\*')
    .replaceAll('_', '\\_')
    .replaceAll('`', '\\`')
    .replaceAll('|', '\\|')
    .replaceAll('@', '@\u200b');
}

function isPlayerKill(row) {
  const killer = String(row?.killer_steam_id || '');
  const victim = String(row?.victim_steam_id || '');
  return /^\d{17}$/.test(killer) && /^\d{17}$/.test(victim) && killer !== victim;
}

function compactFighter(fighter) {
  const card = {};
  if (fighter.name) card.name = fighter.name;
  if (fighter.species) card.species = fighter.species;
  if (Number.isInteger(fighter.growthPercent)) card.growthPercent = fighter.growthPercent;
  if (fighter.discordName) card.discordName = fighter.discordName;
  return card;
}

function summaryText(killer, victim) {
  if (killer.name && victim.name) return `${killer.name} killed ${victim.name}.`;
  if (victim.name) return `${victim.name} was killed.`;
  if (killer.name) return `${killer.name} killed another player.`;
  return 'A player was killed.';
}

function finiteCoord(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function loggedPosition(row) {
  // Null coordinates must stay absent. Number(null) is 0, which would invent
  // a position at the map origin.
  const x = finiteCoord(row?.victim_x ?? row?.killer_x);
  const y = finiteCoord(row?.victim_y ?? row?.killer_y);
  const z = finiteCoord(row?.victim_z ?? row?.killer_z);
  if (x === null || y === null) return null;
  const position = { x, y };
  if (z !== null) position.z = z;
  return position;
}

function isPublicSafe(value) {
  const text = JSON.stringify(value);
  return !(/\d{15,}/.test(text) || /steamId|loggedPosition|"x"\s*:|"y"\s*:|"z"\s*:/i.test(text));
}

function buildStoredCards(row, names = {}) {
  if (!isPlayerKill(row)) return null;
  const occurredAt = new Date(row.occurred_at);
  if (!Number.isFinite(occurredAt.getTime())) return null;

  const killer = {
    name: cleanName(row.killer_name),
    species: cleanSpeciesLabel(row.killer_species_label),
    growthPercent: growthPercent(row.killer_growth),
    discordName: cleanDiscordName(names.killer),
  };
  const victim = {
    name: cleanName(row.victim_name),
    species: cleanSpeciesLabel(row.victim_species_label) || titleSpecies(row.victim_species),
    growthPercent: growthPercent(row.victim_growth),
    discordName: cleanDiscordName(names.victim),
  };
  const publicCard = {
    type: 'hollow-valley-kill-feed',
    version: 1,
    occurredAt: occurredAt.toISOString(),
    summary: summaryText(killer, victim),
    killer: compactFighter(killer),
    victim: compactFighter(victim),
  };
  if (!isPublicSafe(publicCard)) return null;

  const staffKiller = { ...publicCard.killer, steamId: String(row.killer_steam_id) };
  const staffVictim = { ...publicCard.victim, steamId: String(row.victim_steam_id) };
  const killerGender = cleanGender(row.killer_gender);
  const victimGender = cleanGender(row.victim_gender);
  if (killerGender) staffKiller.gender = killerGender;
  if (victimGender) staffVictim.gender = victimGender;
  const staffCard = {
    combatEventId: String(row.id),
    occurredAt: publicCard.occurredAt,
    summary: publicCard.summary,
    killer: staffKiller,
    victim: staffVictim,
  };
  const position = loggedPosition(row);
  if (position) staffCard.loggedPosition = position;
  return { publicCard, staffCard };
}

function fighterLines(fighter = {}) {
  const lines = [`**${escapeDiscord(fighter.name || 'Name not recorded')}**`];
  if (fighter.species) lines.push(escapeDiscord(fighter.species));
  if (Number.isInteger(fighter.growthPercent)) lines.push(`${fighter.growthPercent}% growth`);
  if (fighter.discordName) lines.push(`Discord: ${escapeDiscord(fighter.discordName)}`);
  return lines.join('\n').slice(0, 1000);
}

function buildDiscordEmbed(card) {
  if (!card || card.type !== 'hollow-valley-kill-feed' || card.version !== 1) return null;
  if (!isPublicSafe(card)) return null;
  const occurredAt = new Date(card.occurredAt);
  if (!Number.isFinite(occurredAt.getTime())) return null;
  const fields = [
    { name: 'Killer', value: fighterLines(card.killer), inline: true },
    { name: 'Victim', value: fighterLines(card.victim), inline: true },
  ];
  const unix = Math.floor(occurredAt.getTime() / 1000);
  if (Number.isFinite(unix)) fields.push({ name: 'Time', value: `<t:${unix}:F>`, inline: false });
  return {
    title: 'Hollow Valley kill',
    description: escapeDiscord(card.summary || 'A player was killed.').slice(0, 300),
    color: 0x1B4D3E,
    timestamp: occurredAt.toISOString(),
    footer: { text: 'Hollow Valley Isle' },
    fields,
  };
}

module.exports = {
  cleanName,
  cleanSpeciesLabel,
  cleanGender,
  cleanGrowth,
  cleanDiscordName,
  growthPercent,
  isPlayerKill,
  isPublicSafe,
  buildStoredCards,
  buildDiscordEmbed,
};
