function parseUnrealUtcTimestamp(line) {
  const match = /^\[(\d{4})\.(\d{2})\.(\d{2})-(\d{2})\.(\d{2})\.(\d{2})(?::(\d{3}))?\]/.exec(String(line || '').trim());
  if (!match) return null;
  const [, year, month, day, hour, minute, second, millis = '000'] = match;
  const value = `${year}-${month}-${day}T${hour}:${minute}:${second}.${millis}Z`;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function parseIsleLocalTimestamp(value) {
  const match = /^(\d{4})\.(\d{2})\.(\d{2})-(\d{2})\.(\d{2})\.(\d{2})$/.exec(String(value || '').trim());
  if (!match) return null;
  const [, year, month, day, hour, minute, second] = match;
  // Historical fallback only. Normal combat parsing uses the outer Unreal UTC
  // timestamp so daylight-saving changes on the Windows host cannot skew events.
  const millis = Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}+10:00`);
  return Number.isFinite(millis) ? new Date(millis).toISOString() : null;
}

function cleanName(value) {
  const name = String(value || '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim()
    .replace(/\s+/g, ' ');
  return name ? name.slice(0, 80) : null;
}

function cleanSpeciesLabel(value) {
  const name = String(value || '').replace(/[\x00-\x1f\x7f]/g, '').trim().replace(/\s+/g, ' ');
  if (!/^[A-Za-z][A-Za-z0-9' _-]{0,39}$/.test(name)) return null;
  return name;
}

function cleanGender(value) {
  const gender = String(value || '').trim();
  return /^[A-Za-z]{3,16}$/.test(gender) ? gender : null;
}

function cleanGrowth(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 1) return null;
  return Math.round(number * 1e6) / 1e6;
}

function emptyDino() {
  return { species: null, gender: null, growth: null };
}

function dinoFromMatch(match) {
  if (!match) return emptyDino();
  return {
    species: cleanSpeciesLabel(match[1]),
    gender: cleanGender(match[2]),
    growth: cleanGrowth(match[3]),
  };
}

function parseActorDino(payload) {
  // The actor clause is "Dino: Species, Gender, 0.75 -". Growth is the third
  // field. It is not copied from the victim's labeled Growth value.
  return dinoFromMatch(/\[\d{17}\]\s+Dino:\s*([^,]+)\s*,\s*([^,]+)\s*,\s*([0-9]*\.?[0-9]+)\s+-\s+/.exec(String(payload || '')));
}

function parseVictimDino(outcome) {
  return dinoFromMatch(/Dino:\s*([^,]+)\s*,\s*Gender:\s*([^,]+)\s*,\s*Growth:\s*([0-9]*\.?[0-9]+)(?=\s*(?:,|$))/i.exec(String(outcome || '')));
}

function parseKillLocation(text) {
  // The Isle labels this the same way as RCON: X is east/west and Y is north/south.
  // territoryCombatSync swaps those axes before comparing them with the map.
  const match = /at:\s*X=([-+0-9.]+)\s+Y=([-+0-9.]+)\s+Z=([-+0-9.]+)/i.exec(String(text || ""));
  if (!match) return null;
  const x = Number(match[1]);
  const y = Number(match[2]);
  const z = Number(match[3]);
  if (![x, y, z].every(Number.isFinite)) return null;
  return { x, y, z };
}

function parseCombatLine(line) {
  const text = String(line || '');
  if (!text.includes('LogTheIsleKillData:')) return null;

  const payload = text.split('LogTheIsleKillData:').slice(1).join('LogTheIsleKillData:').trim();
  const actor = /^\[([^\]]+)\]\s*(.*?)\s*\[(\d{17})\]\s+Dino:\s*(.*?)\s+-\s+(.*)$/.exec(payload);
  if (!actor) return null;

  const [, rawTime, actorName, actorSteamId, , outcome] = actor;
  const occurredAt = parseUnrealUtcTimestamp(text) || parseIsleLocalTimestamp(rawTime);
  if (!occurredAt) return null;

  const actorDino = parseActorDino(payload);
  const kill = /^Killed the following player:\s*(.*?),\s*\[(\d{17})\],\s*Dino:/i.exec(outcome);
  if (kill) {
    const location = parseKillLocation(outcome) || parseKillLocation(text);
    const victimDino = parseVictimDino(outcome);
    const fallbackSpecies = outcome.slice(kill[0].length).split(',')[0].trim() || null;
    return {
      occurredAt,
      killerSteamId: actorSteamId,
      killerName: cleanName(actorName),
      killerSpecies: actorDino.species,
      killerGender: actorDino.gender,
      killerGrowth: actorDino.growth,
      victimSteamId: kill[2],
      victimName: cleanName(kill[1]),
      victimSpecies: victimDino.species || cleanSpeciesLabel(fallbackSpecies),
      victimGender: victimDino.gender,
      victimGrowth: victimDino.growth,
      eventLocation: parseEventLocation(outcome),
      killerLocation: location,
      victimLocation: location,
    };
  }

  if (/^Died from\b/i.test(outcome)) {
    return {
      occurredAt,
      killerSteamId: null,
      killerName: null,
      killerSpecies: null,
      killerGender: null,
      killerGrowth: null,
      victimSteamId: actorSteamId,
      victimName: cleanName(actorName),
      victimSpecies: actorDino.species,
      victimGender: actorDino.gender,
      victimGrowth: actorDino.growth,
    };
  }

  return null;
}

function parseGrowth(value) {
  if (typeof value !== 'string' || !/^(?:0(?:\.\d+)?|1(?:\.0+)?)$/.test(value.trim())) return null;
  return Number(value.trim());
}

function parseEventLocation(value) {
  const match = /\bat:\s*X=([+-]?\d+(?:\.\d+)?)\s+Y=([+-]?\d+(?:\.\d+)?)(?:\s|$)/i.exec(value);
  if (!match) return null;
  const x = Number(match[1]), y = Number(match[2]);
  if (![x, y].every(number => Number.isFinite(number) && Math.abs(number) <= 1e7)) return null;
  return { x, y };
}

module.exports = { parseUnrealUtcTimestamp, parseIsleLocalTimestamp, parseCombatLine, parseKillLocation };
