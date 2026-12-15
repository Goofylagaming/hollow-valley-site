"use strict";
// Territory Wars tab of the Hollow Valley Companion (app 1.7.0).
//
// One read that tells a player exactly what the war runtime sees: which zones
// exist, who holds them, any attack and its timers, and whether *their own*
// dinosaur is inside a claim zone and counting. Presence is worked out with the
// same functions tickHolding() uses (characters(), positionOf(), presence(),
// classifyWorldPosition()), from the same server snapshot, so the app never
// says "you count" when the war runtime doesn't.
//
// Privacy: the player's own position and their own side's fighter count only.
// The other side's count is never sent; the control direction (which side is
// gaining) is public on the bar anyway.
const { db } = require("../db");
const redesign = require("./territoryRedesign");
const zones = require("./territoryZones");
const warWindow = require("./territoryWindow");
const { classifyWorldPosition } = require("./territoryGeometry");
const { controlRatePerMinute, normalizeControlScore, withCaptureFloor } = require("./territoryControl");
const { project, BOUNDS } = require("../evrimaMap");

const PRESENCE_CACHE_MS = 3000;
let presenceCache = { at: 0, byZone: new Map() };

function parse(value) {
  const ms = Date.parse(value || "");
  return Number.isFinite(ms) ? ms : null;
}
const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

// The end of the war window that is open now (describe() only gives the start).
function windowInfo(nowMs) {
  const d = warWindow.describe(nowMs);
  let currentEnd = null;
  if (d.open && d.currentStart) {
    const startMs = Date.parse(d.currentStart);
    const parts = warWindow.zonedParts(new Date(startMs), d.timeZone);
    const hit = (d.windows || []).find((w) => w.day === parts.weekday && w.startMinutes === parts.minutes);
    if (hit) currentEnd = iso(startMs + (hit.endMinutes - hit.startMinutes) * 60000);
  }
  return { open: d.open, label: d.label, summary: d.summary, timeZone: d.timeZone, currentStart: d.currentStart, currentEnd, nextStart: d.nextStart };
}

// Map geometry as fractions of the map image, like the live map and minimap.
function mapShape(zone) {
  const g = zone.geometry;
  if (!g?.center) return null;
  const pos = project(g.center.lat * 1000, g.center.long * 1000);
  if (!pos) return null;
  const width = BOUNDS.maxY - BOUNDS.minY;
  return {
    left: pos.left,
    top: pos.top,
    claimRadius: (g.claimRadius * 1000) / width,
    battlefieldRadius: (g.battlefieldRadius * 1000) / width,
  };
}

// Attackers/defenders seen in each claim zone, as the runtime counts them.
// Cached for a few seconds: every open companion polls this.
function zonePresence(zone, attack, nowMs) {
  if (nowMs - presenceCache.at > PRESENCE_CACHE_MS) presenceCache = { at: nowMs, byZone: new Map() };
  const key = `${zone.key}:${attack ? attack.id : 0}`;
  if (!presenceCache.byZone.has(key)) {
    let seen = null;
    try { seen = redesign.internals.presence(zone, attack, nowMs); } catch { seen = null; }
    presenceCache.byZone.set(key, seen);
  }
  return presenceCache.byZone.get(key);
}

function lineupFor(zoneKey, groupId, nowMs) {
  if (!groupId) return [];
  return db.prepare(`
    SELECT l.steam_id AS steamId, l.active_from AS activeFrom, COALESCE(u.username, 'Steam player') AS username
    FROM territory_holding_lineups l LEFT JOIN users u ON u.steam_id = l.steam_id
    WHERE l.territory_key = ? AND l.hv_group_id = ?
  `).all(String(zoneKey), Number(groupId)).map((row) => {
    const from = parse(row.activeFrom);
    return { steamId: row.steamId, name: row.username, activeFrom: row.activeFrom, active: from !== null && from <= nowMs };
  });
}

// Why the player's dinosaur does or doesn't move the bar in this zone.
function standing({ zoneView, attack, side, mine, me, windowOpen, minFighters, mySideCount, nowMs }) {
  const zoneProtected = zoneView.protected;
  const lineupActive = Boolean(mine && mine.active);
  const inClaim = Boolean(me && me.inClaim);
  let counting = false;
  let reason;
  if (!me) reason = "The server can't see your dinosaur. Join the game, then wait for the next position check.";
  else if (!side) reason = "Your group isn't part of a fight here.";
  else if (!mine) reason = "You're not in your group's lineup for this zone.";
  else if (!lineupActive) reason = "Your lineup spot starts soon. Players added during a live fight wait 10 minutes.";
  else if (!windowOpen) reason = "Control only moves during a war window.";
  else if (zoneProtected) reason = "This zone is protected after its last fight.";
  else if (!inClaim) reason = me.distanceMetres !== null
    ? `Move ${Math.max(0, me.distanceMetres - zoneView.claimRadiusMetres)} m closer to stand in the claim circle.`
    : "Move into the claim circle.";
  else if (side === "claimant" || (attack && attack.status === "active")) {
    counting = true;
    reason = side === "defender" ? "You're inside and counting for the defence." : "You're inside and counting.";
  } else if (attack && attack.status === "warning") reason = "You're inside. The attack starts when the 5 minute warning ends.";
  else reason = "You're inside the claim circle.";
  const needMore = side && side !== "defender" && counting && mySideCount !== null && mySideCount < minFighters;
  if (needMore) reason = `You're inside, but your side needs ${minFighters} fighters in the circle for control to move (${mySideCount} now).`;
  return { counting: counting && !needMore, inClaim, reason };
}

function companionState(user, nowMs = Date.now()) {
  if (!redesign.enabled()) return { ok: true, enabled: false };
  redesign.ensureSchema();
  const steamId = String(user?.steam_id || "");
  const I = redesign.internals;
  const windowState = windowInfo(nowMs);
  const minFighters = redesign.minFighters();
  const group = /^\d{17}$/.test(steamId) ? I.groupForSteam(steamId) : null;
  const isOwner = Boolean(group && group.ownerSteamId === steamId);

  // The player's own dinosaur, from the same snapshot the war runtime reads.
  const live = I.characters();
  const mineRow = live.rows.find((c) => String(c.steamId || c.steam_id || "") === steamId) || null;
  const worldPos = mineRow ? I.positionOf(mineRow) : null;
  let checkedAt = null;
  try { checkedAt = require("./serverStatus").getState()?.lastChecked || null; } catch { /* optional */ }

  const out = [];
  for (const zone of zones.catalog()) {
    const view = I.decorateHolding(zone, nowMs);
    const attackRow = I.activeAttack(zone.key);
    const claimRadiusMetres = Math.round(zone.geometry.claimRadius * 10);
    const battlefieldRadiusMetres = Math.round(zone.geometry.battlefieldRadius * 10);
    const zoneView = { ...view, claimRadiusMetres };
    let me = null;
    if (worldPos) {
      const hit = classifyWorldPosition(worldPos.x, worldPos.y, zone.geometry);
      if (hit.valid) me = { inClaim: hit.inClaim, inBattlefield: hit.inBattlefield, distanceMetres: hit.distanceMetres };
    }
    let side = null;
    if (group) {
      if (attackRow && Number(attackRow.attacker_hv_group_id) === group.id) side = "attacker";
      else if (attackRow && Number(attackRow.defender_hv_group_id) === group.id) side = "defender";
      else if (!attackRow && !view.ownerGroupId) side = "claimant";
      else if (!attackRow && view.ownerGroupId === group.id) side = "holder";
    }
    const lineup = group ? lineupFor(zone.key, group.id, nowMs) : [];
    const mine = lineup.find((row) => row.steamId === steamId) || null;

    // Same presence numbers tickHolding() uses. Only this player's side is sent.
    let mySideCount = null;
    let direction = "steady";
    let ratePerMinute = null;
    const contestStartedMs = attackRow ? parse(attackRow.contest_started_at) : null;
    if (windowState.open && !view.protected && (attackRow || side === "claimant")) {
      const seen = zonePresence(zone, attackRow && attackRow.status === "active" ? attackRow : null, nowMs);
      if (seen && seen.usable) {
        if (side === "attacker") mySideCount = seen.attackers;
        else if (side === "defender") mySideCount = seen.defenders;
        else if (side === "claimant") mySideCount = seen.byGroup.get(group.id) || 0;
        if (attackRow && attackRow.status === "active" && contestStartedMs && nowMs - contestStartedMs >= I.CONTEST_ARM_MS) {
          let momentum = 0;
          try { momentum = I.momentumRate(zone.key, attackRow.id, nowMs); } catch { momentum = 0; }
          const rate = controlRatePerMinute({ attackers: seen.attackers, defenders: seen.defenders, momentumRate: momentum });
          const effective = withCaptureFloor(rate.rate);
          ratePerMinute = Math.round(effective * 10) / 10;
          direction = effective > 0 ? "attackers" : effective < 0 ? "defenders" : "steady";
        }
      }
    }
    const score = normalizeControlScore(view.controlScore, -100);
    const etaMinutes = ratePerMinute && ratePerMinute > 0 ? Math.ceil((100 - score) / ratePerMinute) : null;

    out.push({
      key: view.key,
      name: view.name,
      map: mapShape(zone),
      claimRadiusMetres,
      battlefieldRadiusMetres,
      holder: view.ownerGroupId ? { label: view.ownerLabel, tag: view.ownerTag, mine: Boolean(group && view.ownerGroupId === group.id) } : null,
      heldSince: view.heldSince,
      protectedUntil: view.protected ? view.protectionUntil : null,
      // Bar: 0 = holder keeps it, 100 = attacker takes it (-100..100 score).
      control: { score, challenger: view.challengerControl, holder: view.ownerControl },
      attack: attackRow ? {
        status: attackRow.status,
        attacker: view.attack?.attackerLabel || null,
        warningEndsAt: attackRow.status === "warning" ? attackRow.starts_at : null,
        contestStartedAt: contestStartedMs ? iso(contestStartedMs) : null,
        controlMovesAt: contestStartedMs ? iso(contestStartedMs + I.CONTEST_ARM_MS) : null,
        claim: !attackRow.defender_hv_group_id,
      } : null,
      side,
      mySideCount,
      direction,
      ratePerMinute,
      etaMinutes,
      lineup: lineup.map(({ steamId: id, ...rest }) => ({ ...rest, steamId: isOwner || id === steamId ? id : undefined, me: id === steamId })),
      inLineup: Boolean(mine),
      me,
      standing: standing({ zoneView, attack: attackRow, side, mine, me, windowOpen: windowState.open, minFighters, mySideCount, nowMs }),
      canDeclare: Boolean(isOwner && !attackRow && !view.protected && !(view.ownerGroupId && view.ownerGroupId === group.id) && view.ownerGroupId),
    });
  }

  return {
    ok: true,
    enabled: true,
    generatedAt: iso(nowMs),
    window: windowState,
    rules: {
      minFighters,
      lineupCap: redesign.LINEUP_CAP,
      warningMinutes: I.ATTACK_WARNING_MS / 60000,
      contestArmMinutes: I.CONTEST_ARM_MS / 60000,
      liveSubstitutionMinutes: I.LIVE_SUB_DELAY_MS / 60000,
    },
    position: {
      inGame: Boolean(mineRow),
      seen: Boolean(worldPos),
      map: worldPos ? project(worldPos.x, worldPos.y) : null,
      checkedAt,
      serverOnline: live.online,
    },
    group: group ? {
      name: group.name,
      tag: group.tag || null,
      owner: isOwner,
      tagReady: /^[A-Z0-9]{2,6}$/.test(String(group.tag || "")),
      members: isOwner ? group.members.map((m) => ({ steamId: m.steamId, name: m.username })) : group.members.map((m) => ({ name: m.username, me: m.steamId === steamId })),
    } : null,
    zones: out,
    log: recentLog(),
  };
}

function recentLog() {
  return db.prepare(`
    SELECT id, territory_key AS territoryKey, kind, message, created_at AS createdAt
    FROM territory_holding_log ORDER BY id DESC LIMIT 12
  `).all();
}

// A lineup fighter takes themselves out of a zone's lineup ("Sit out").
function leaveLineup(steamId, territoryKey) {
  if (!redesign.enabled()) { const e = new Error("Territory Wars is not running."); e.status = 404; throw e; }
  redesign.ensureSchema();
  const zone = zones.byKey(territoryKey);
  if (!zone) { const e = new Error("Unknown territory."); e.status = 400; throw e; }
  const group = redesign.internals.groupForSteam(steamId);
  if (!group) { const e = new Error("You're not in a group."); e.status = 403; throw e; }
  const result = db.prepare("DELETE FROM territory_holding_lineups WHERE territory_key = ? AND hv_group_id = ? AND steam_id = ?")
    .run(zone.key, group.id, String(steamId));
  return { ok: true, removed: result.changes > 0 };
}

// Small part of /api/companion/summary for desktop alerts (polled every 20 s by
// the app): who holds each zone and any attack, plus which side this player is on.
function summaryPart(steamId, nowMs = Date.now()) {
  if (!redesign.enabled()) return null;
  redesign.ensureSchema();
  const I = redesign.internals;
  const group = /^\d{17}$/.test(String(steamId || "")) ? I.groupForSteam(String(steamId)) : null;
  return {
    windowOpen: warWindow.isOpen(nowMs),
    nextStart: warWindow.describe(nowMs).nextStart,
    group: group ? { name: group.name } : null,
    zones: zones.catalog().map((zone) => {
      const view = I.decorateHolding(zone, nowMs);
      const attack = I.activeAttack(zone.key);
      let side = null;
      if (group && attack) side = Number(attack.attacker_hv_group_id) === group.id ? "attacker" : Number(attack.defender_hv_group_id) === group.id ? "defender" : null;
      return {
        key: zone.key,
        name: zone.name,
        holder: view.ownerLabel && view.ownerGroupId ? view.ownerLabel : null,
        mine: Boolean(group && view.ownerGroupId === group.id),
        attack: attack ? { id: attack.id, status: attack.status, attacker: view.attack?.attackerLabel || null, side } : null,
      };
    }),
  };
}

// War voice: during a fight (warning or active), each side's active lineup for
// that zone hears each other anywhere on the map, like pack voice. Switch off
// with TERRITORY_WARS_WAR_VOICE=0.
function warVoiceMates(steamId, nowMs = Date.now(), env = process.env) {
  const me = String(steamId || "");
  const mates = new Set();
  if (!redesign.enabled(env) || String(env.TERRITORY_WARS_WAR_VOICE ?? "1") === "0" || !/^\d{17}$/.test(me)) return mates;
  if (!warWindow.isOpen(nowMs, env)) return mates;
  redesign.ensureSchema();
  const I = redesign.internals;
  const group = I.groupForSteam(me);
  if (!group) return mates;
  for (const zone of zones.catalog()) {
    const attack = I.activeAttack(zone.key);
    if (!attack) continue;
    if (Number(attack.attacker_hv_group_id) !== group.id && Number(attack.defender_hv_group_id) !== group.id) continue;
    const rows = I.lineupRows(zone.key, group.id, nowMs);
    if (!rows.some((row) => row.steamId === me)) continue;
    for (const row of rows) if (row.steamId !== me) mates.add(row.steamId);
  }
  return mates;
}

module.exports = { companionState, summaryPart, leaveLineup, warVoiceMates, windowInfo, _resetCache: () => { presenceCache = { at: 0, byZone: new Map() }; } };
