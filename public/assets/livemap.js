const { api, escapeHtml } = window.HDS;

const ACTIVE_REFRESH_MS = 3_000;
const HIDDEN_REFRESH_MS = 30_000;
// Signed-out visitors get a 401 on every poll; check again only once a minute.
const SIGNED_OUT_REFRESH_MS = 60_000;
let mapSignedOut = false;
let mapRefreshTimer = null;
let mapLoadInFlight = false;

// Static Gateway layer data - fetched once, then re-rendered locally whenever a
// layer toggle changes.
let mapData = null;
let activityHistory = null;
let lastMapState = null;
let primeMapState = null;
let primeMapLoading = false;

const primeChecks = [
  { key: "growth", label: "Reached 100% growth", help: "Automatically observed from the latest tracked growth sample." },
  { key: "diet", label: "Reached a perfect diet", help: "Confirm all three nutrients in your in-game status." },
  { key: "sanctuary", label: "Visited a sanctuary", help: "Automatically observed when a position sample lands inside a mapped sanctuary." },
  { key: "migration", label: "Completed migration objectives", help: "Map footprints show visits, but only the game confirms objective completion." },
  { key: "patrol", label: "Completed patrol objectives", help: "Map footprints show visits, but only the game confirms objective completion." },
  { key: "nesting", label: "Completed nesting objectives", help: "If applicable, confirm the in-game objective." },
  { key: "healthy", label: "Checked health and fertility", help: "Check the in-game status for muscle spasms and infertility." },
];

function primeCheckStorageKey(lifeId) {
  return `hollow-valley-prime-checks:${lifeId}`;
}

function readPrimeChecks(lifeId) {
  try {
    const saved = JSON.parse(localStorage.getItem(primeCheckStorageKey(lifeId)) || "{}");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  } catch { return {}; }
}

function renderPrimeChecklist(state) {
  const container = document.getElementById("prime-map-checklist");
  if (!container) return;
  if (!state?.enabled) {
    container.innerHTML = `<div class="panel prime-tracker-panel"><p class="overline green">PRIME CHECKLIST</p><p class="section-intro">Prime tracking is not enabled on the automation feed yet.</p></div>`;
    return;
  }
  const life = state.activeLife;
  if (!life) {
    container.innerHTML = `<div class="panel prime-tracker-panel"><p class="overline green">PRIME CHECKLIST</p><p class="section-intro">Spawn in-game to start a checklist for this dinosaur life.</p></div>`;
    return;
  }

  const saved = readPrimeChecks(life.id);
  const visits = state.progress || {};
  const auto = {
    growth: Number(life.growth) >= 0.999,
    sanctuary: Number(visits.sanctuariesVisited) > 0,
  };
  const visitHints = {
    migration: `${Number(visits.migrationZonesVisited) || 0} mapped migration footprint(s) observed`,
    patrol: `${Number(visits.patrolZonesVisited) || 0} mapped patrol footprint(s) observed`,
  };
  const sampledAt = new Date(life.lastSeenAt);
  const sampleLabel = Number.isFinite(sampledAt.getTime()) ? sampledAt.toLocaleString() : "unknown";
  container.innerHTML = `<section class="panel prime-tracker-panel prime-checklist" aria-label="Prime preparation checklist">
    <div class="prime-tracker-heading">
      <div><p class="overline green">PRIME CHECKLIST · LIVE MAP</p><h3>${escapeHtml(life.species || "Dinosaur")}</h3>
        <small>Tracked life · last position sample ${escapeHtml(sampleLabel)}</small></div>
      <span class="prime-tracker-status ${life.isPrime ? "is-prime" : ""}">${life.isPrime ? "● PRIME FLAG OBSERVED" : "○ PRIME NOT OBSERVED"}</span>
    </div>
    <p>Map checks fill from observed samples. Other checks need your in-game confirmation. A mapped zone visit does not prove an in-game objective completed or grant Prime.</p>
    <ul class="prime-map-list">${primeChecks.map(({ key, label, help }) => {
      const observed = auto[key] === true;
      const checked = observed || saved[key] === true;
      const badge = observed ? "AUTO OBSERVED" : checked ? "YOU CONFIRMED" : "NEEDS CHECK";
      return `<li class="prime-map-item ${observed ? "is-observed" : ""}">
        <label class="prime-check-item">
          <input type="checkbox" data-prime-check="${key}" ${checked ? "checked" : ""} ${observed ? "disabled" : ""}>
          <span><strong>${escapeHtml(label)}</strong><small>${escapeHtml(help)}</small>${visitHints[key] ? `<small>${escapeHtml(visitHints[key])}</small>` : ""}</span>
        </label><span class="prime-map-badge">${badge}</span>
      </li>`;
    }).join("")}</ul>
    <p class="prime-map-footnote">Manual checks are saved in this browser for this dinosaur life. Short zone visits between samples can be missed; confirm Prime progress in game.</p>
  </section>`;
}

async function loadPrimeChecklist() {
  if (primeMapLoading || !document.getElementById("prime-map-checklist")) return;
  primeMapLoading = true;
  try {
    primeMapState = await api("/api/mydinos/prime-tracker");
    renderPrimeChecklist(primeMapState);
  } catch (error) {
    primeMapState = null;
    document.getElementById("prime-map-checklist").innerHTML = `<div class="panel prime-tracker-panel"><p class="overline green">PRIME CHECKLIST</p><p class="section-intro">${error.status === 401 ? "Sign in with Steam to see your Prime checklist." : escapeHtml(error.message || "Prime tracker unavailable.")}</p></div>`;
  } finally {
    primeMapLoading = false;
  }
}

window.addEventListener("hv-prime-zones-reset", () => { loadPrimeChecklist(); });

document.getElementById("prime-map-checklist")?.addEventListener("change", (event) => {
  const checkbox = event.target.closest("[data-prime-check]");
  const lifeId = primeMapState?.activeLife?.id;
  if (!checkbox || checkbox.disabled || !lifeId || !primeChecks.some(({ key }) => key === checkbox.dataset.primeCheck)) return;
  try {
    const saved = readPrimeChecks(lifeId);
    saved[checkbox.dataset.primeCheck] = checkbox.checked;
    localStorage.setItem(primeCheckStorageKey(lifeId), JSON.stringify(saved));
  } catch { /* Keep the current selection when browser storage is unavailable. */ }
  renderPrimeChecklist(primeMapState);
});

// Point layers render as dots with a hover label; label layers render as plain
// text on the map; path layers render as SVG polylines.
const POINT_LAYERS = ["saltLicks", "water", "wallows"];
const LABEL_LAYERS = ["areas", "landmarks"];
// Zones are filled areas (ellipses or polygons); caves stay open outlines.
const ZONE_LAYERS = ["migrations", "patrolZones", "sanctuaries"];
const PATH_LAYERS = ["caves"];
const ALL_LAYERS = [...POINT_LAYERS, ...LABEL_LAYERS, ...PATH_LAYERS, ...ZONE_LAYERS, "roads", "wildlife", "players"];
const WILDLIFE_ENABLED_KEY = "hollow-valley-map-wildlife-enabled";
const WILDLIFE_SPECIES_KEY = "hollow-valley-map-wildlife-species";
const WILDLIFE_MODE_KEY = "hollow-valley-map-wildlife-mode";

function pct(n) {
  return `${(n * 100).toFixed(2)}%`;
}

function isLayerOn(key) {
  const input = document.getElementById(`layer-${key}`);
  return Boolean(input && input.checked);
}

function statBar(label, value) {
  if (!Number.isFinite(value)) return "";
  const percent = Math.round(value * 100);
  const low = percent <= 25 ? " low" : "";
  return `<div class="vital"><span class="vital-label">${escapeHtml(label)}</span>
    <span class="vital-track"><span class="vital-fill${low}" style="width:${percent}%"></span></span>
    <span class="vital-value">${percent}%</span></div>`;
}

// Shapes are drawn into a 0..1000 viewBox with preserveAspectRatio="none", so
// projected fractions map straight onto it regardless of the rendered size.
function svgUnits(n) {
  return (n * 1000).toFixed(1);
}

function zoneElement(key, zone) {
  const title = `<title>${escapeHtml(zone.name)}</title>`;

  if (zone.shape === "ellipse") {
    const cx = svgUnits(zone.left);
    const cy = svgUnits(zone.top);
    // Vulnona stores a rotation for each zone ellipse; without it the larger
    // migration zones sit at visibly the wrong angle against the terrain.
    const rotate = zone.rotation
      ? ` transform="rotate(${zone.rotation} ${cx} ${cy})"`
      : "";
    return `<ellipse class="zone ${key}" cx="${cx}" cy="${cy}" rx="${svgUnits(zone.rx)}" ry="${svgUnits(zone.ry)}"${rotate}>${title}</ellipse>`;
  }

  const points = zone.points.map(([l, t]) => `${svgUnits(l)},${svgUnits(t)}`).join(" ");
  return `<polygon class="zone ${key}" points="${points}">${title}</polygon>`;
}

function renderShapes() {
  const svg = document.getElementById("tracker-shapes");
  if (!svg) return;
  if (!mapData) {
    svg.innerHTML = "";
    return;
  }

  const parts = [];

  for (const key of ZONE_LAYERS) {
    if (!isLayerOn(key)) continue;
    for (const zone of mapData.layers[key] || []) {
      parts.push(zoneElement(key, zone));
    }
  }

  for (const key of PATH_LAYERS) {
    if (!isLayerOn(key)) continue;
    for (const shape of mapData.layers[key] || []) {
      if (shape.points.length < 2) continue;
      const points = shape.points.map(([l, t]) => `${svgUnits(l)},${svgUnits(t)}`).join(" ");
      parts.push(`<polyline class="shape ${key}" points="${points}"><title>${escapeHtml(shape.name)}</title></polyline>`);
    }
  }

  svg.innerHTML = parts.join("");
}

function renderRoads() {
  const svg = document.getElementById("tracker-roads");
  if (!svg) return;
  if (!mapData || !isLayerOn("roads")) {
    svg.innerHTML = "";
    return;
  }

  svg.innerHTML = (mapData.layers.roads || []).map((road) => {
    if (!Array.isArray(road.points) || road.points.length < 2) return "";
    const points = road.points.map(([left, top]) => `${svgUnits(left)},${svgUnits(top)}`).join(" ");
    const kind = road.trail ? "trail-path" : "road-path";
    return `<polyline class="gateway-route ${kind}" points="${points}"><title>${escapeHtml(road.name)}</title></polyline>`;
  }).join("");
}

function wildlifeStorageGet(key, fallback = "") {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value;
  } catch {
    return fallback;
  }
}

function wildlifeStorageSet(key, value) {
  try { localStorage.setItem(key, value); } catch {}
}

function populateWildlifeSpecies() {
  const select = document.getElementById("wildlife-species");
  const panel = document.getElementById("wildlife-filter");
  const toggle = document.getElementById("layer-wildlife");
  if (!select || !panel || !toggle || !mapData) return;

  const species = [...new Set((mapData.layers.wildlife || []).map((point) => point.species).filter(Boolean))]
    .sort((left, right) => left.localeCompare(right));

  const stored = wildlifeStorageGet(WILDLIFE_SPECIES_KEY, "Boar");
  const selected = species.includes(stored) ? stored : (species.includes("Boar") ? "Boar" : species[0] || "");
  select.innerHTML = species.map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join("");
  select.value = selected;
  panel.hidden = !toggle.checked;
}

function wildlifeDistance(a, b) {
  return Math.hypot(a.left - b.left, a.top - b.top);
}

function wildlifeClusterRadius(points) {
  if (points.length < 2) return 0.045;
  const nearest = points.map((point, index) => {
    let best = Infinity;
    for (let other = 0; other < points.length; other += 1) {
      if (other === index) continue;
      best = Math.min(best, wildlifeDistance(point, points[other]));
    }
    return best;
  }).filter(Number.isFinite).sort((a, b) => a - b);
  const median = nearest[Math.floor(nearest.length / 2)] || 0.035;
  return Math.max(0.025, Math.min(0.085, median * 2.25));
}

function clusterWildlifePoints(points) {
  if (!points.length) return { clusters: [], outliers: [], radius: 0.045 };
  if (points.length === 1) return { clusters: [], outliers: [points[0]], radius: 0.045 };

  const radius = wildlifeClusterRadius(points);
  const minPts = points.length < 6 ? 2 : 3;
  const visited = new Set();
  const assigned = new Set();
  const clusters = [];

  const neighbours = (index) => {
    const nearby = [];
    for (let other = 0; other < points.length; other += 1) {
      if (wildlifeDistance(points[index], points[other]) <= radius) nearby.push(other);
    }
    return nearby;
  };

  for (let index = 0; index < points.length; index += 1) {
    if (visited.has(index)) continue;
    visited.add(index);
    const nearby = neighbours(index);
    if (nearby.length < minPts) continue;

    const queue = [...nearby];
    const queued = new Set(queue);
    const cluster = [];
    while (queue.length) {
      const current = queue.shift();
      if (!visited.has(current)) {
        visited.add(current);
        const currentNearby = neighbours(current);
        if (currentNearby.length >= minPts) {
          for (const candidate of currentNearby) {
            if (!queued.has(candidate)) {
              queued.add(candidate);
              queue.push(candidate);
            }
          }
        }
      }
      if (!assigned.has(current)) {
        assigned.add(current);
        cluster.push(points[current]);
      }
    }
    if (cluster.length) clusters.push(cluster);
  }

  const outliers = points.filter((_point, index) => !assigned.has(index));
  return { clusters, outliers, radius };
}

function wildlifeHull(points) {
  const unique = [...new Map(points.map((point) => [`${point.left.toFixed(6)}:${point.top.toFixed(6)}`, point])).values()]
    .sort((a, b) => a.left - b.left || a.top - b.top);
  if (unique.length <= 2) return unique;

  const cross = (o, a, b) => (a.left - o.left) * (b.top - o.top) - (a.top - o.top) * (b.left - o.left);
  const lower = [];
  for (const point of unique) {
    while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), point) <= 0) lower.pop();
    lower.push(point);
  }
  const upper = [];
  for (let index = unique.length - 1; index >= 0; index -= 1) {
    const point = unique[index];
    while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), point) <= 0) upper.pop();
    upper.push(point);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

function expandedWildlifeHull(points, radius) {
  const hull = wildlifeHull(points);
  if (hull.length < 3) return hull;
  const center = hull.reduce((acc, point) => ({ left: acc.left + point.left, top: acc.top + point.top }), { left: 0, top: 0 });
  center.left /= hull.length;
  center.top /= hull.length;
  const padding = Math.max(0.006, radius * 0.18);
  return hull.map((point) => {
    const dx = point.left - center.left;
    const dy = point.top - center.top;
    const length = Math.hypot(dx, dy) || 1;
    return {
      left: Math.max(0, Math.min(1, point.left + dx / length * padding)),
      top: Math.max(0, Math.min(1, point.top + dy / length * padding)),
    };
  });
}

function renderWildlifeDensity(points, species, mode) {
  const svg = document.getElementById("tracker-wildlife-density");
  if (!svg) return 0;
  if (mode !== "density" && mode !== "both") {
    svg.innerHTML = "";
    return { areas: 0, isolated: 0 };
  }

  const { clusters, outliers, radius } = clusterWildlifePoints(points);
  const maxCluster = Math.max(1, ...clusters.map((cluster) => cluster.length));
  const parts = [];
  for (const cluster of clusters) {
    const category = cluster[0]?.category === "aquatic" ? "aquatic" : "terrestrial";
    const opacity = Math.min(0.28, 0.09 + 0.18 * Math.sqrt(cluster.length / maxCluster));
    const hull = expandedWildlifeHull(cluster, radius);
    if (hull.length >= 3) {
      const polygon = hull.map((point) => `${svgUnits(point.left)},${svgUnits(point.top)}`).join(" ");
      parts.push(`<polygon class="wildlife-density ${category}" points="${polygon}" style="--wildlife-density-opacity:${opacity.toFixed(3)}"><title>${escapeHtml(species)} density · ${cluster.length} observations</title></polygon>`);
    } else {
      const center = cluster.reduce((acc, point) => ({ left: acc.left + point.left, top: acc.top + point.top }), { left: 0, top: 0 });
      center.left /= cluster.length;
      center.top /= cluster.length;
      const r = Math.max(8, radius * 1000 * 0.48);
      parts.push(`<circle class="wildlife-density ${category}" cx="${svgUnits(center.left)}" cy="${svgUnits(center.top)}" r="${r.toFixed(1)}" style="--wildlife-density-opacity:${opacity.toFixed(3)}"><title>${escapeHtml(species)} density · ${cluster.length} observations</title></circle>`);
    }
  }

  for (const point of outliers) {
    const category = point.category === "aquatic" ? "aquatic" : "terrestrial";
    parts.push(`<circle class="wildlife-density-outlier ${category}" cx="${svgUnits(point.left)}" cy="${svgUnits(point.top)}" r="7"><title>${escapeHtml(species)} isolated observation</title></circle>`);
  }

  svg.innerHTML = parts.join("");
  return { areas: clusters.length, isolated: outliers.length };
}

function renderWildlife() {
  const layer = document.getElementById("tracker-wildlife");
  const densityLayer = document.getElementById("tracker-wildlife-density");
  const select = document.getElementById("wildlife-species");
  const modeSelect = document.getElementById("wildlife-display-mode");
  const note = document.getElementById("wildlife-note");
  if (!layer) return;

  if (!mapData || !isLayerOn("wildlife") || !select?.value) {
    layer.innerHTML = "";
    if (densityLayer) densityLayer.innerHTML = "";
    if (note && mapData) note.textContent = "Community-observed points; density areas are approximate, not game spawn boundaries.";
    return;
  }

  const selected = select.value;
  const mode = ["points", "density", "both"].includes(modeSelect?.value) ? modeSelect.value : "points";
  const points = (mapData.layers.wildlife || []).filter((point) => point.species === selected);
  const showPoints = mode === "points" || mode === "both";

  layer.innerHTML = showPoints ? points.map((point) => {
    const observed = point.observedOn ? ` · observed ${escapeHtml(point.observedOn)}` : "";
    const category = point.category === "aquatic" ? "aquatic" : "terrestrial";
    return `<span class="wildlife-point ${category}" style="left:${pct(point.left)};top:${pct(point.top)}"><span class="wildlife-label">${escapeHtml(point.species)}${observed}</span></span>`;
  }).join("") : "";

  const density = renderWildlifeDensity(points, selected, mode);
  if (note) {
    const densityText = mode === "points"
      ? ""
      : ` · ${density.areas} density area${density.areas === 1 ? "" : "s"} · ${density.isolated} isolated`;
    note.textContent = `${points.length} dated community ${selected} observations${densityText} · approximate only, not game spawn boundaries.`;
  }
}

function renderPois() {
  const layer = document.getElementById("tracker-pois");
  const labels = document.getElementById("tracker-labels");
  if (!layer || !labels) return;
  if (!mapData) {
    layer.innerHTML = "";
    labels.innerHTML = "";
    return;
  }

  const dots = [];
  for (const key of POINT_LAYERS) {
    if (!isLayerOn(key)) continue;
    for (const poi of mapData.layers[key] || []) {
      dots.push(
        `<span class="poi ${key}" style="left:${pct(poi.left)};top:${pct(poi.top)}"><span class="poi-label">${escapeHtml(poi.name)}</span></span>`
      );
    }
  }
  layer.innerHTML = dots.join("");

  const text = [];
  for (const key of LABEL_LAYERS) {
    if (!isLayerOn(key)) continue;
    for (const poi of mapData.layers[key] || []) {
      text.push(
        `<span class="map-label ${key}" style="left:${pct(poi.left)};top:${pct(poi.top)}">${escapeHtml(poi.name)}</span>`
      );
    }
  }
  labels.innerHTML = text.join("");
}

function renderMarkers(data) {
  const layer = document.getElementById("tracker-markers");
  if (!layer) return;
  if (!data || !isLayerOn("players")) {
    layer.innerHTML = "";
    return;
  }

  const markers = [];

  if (data.me && data.me.position) {
    markers.push(
      `<span class="marker me" style="left:${pct(data.me.position.left)};top:${pct(data.me.position.top)}" title="${escapeHtml(data.me.name)} - ${escapeHtml(data.me.species || "")}">
         <span class="marker-dot"></span><span class="marker-name">${escapeHtml(data.me.name)}</span></span>`
    );
  }

  // Only populated for admins; regular players never receive other positions.
  if (data.othersHavePositions) {
    for (const other of data.others) {
      if (!other.position) continue;
      markers.push(
        `<span class="marker other" style="left:${pct(other.position.left)};top:${pct(other.position.top)}" title="${escapeHtml(other.name)} - ${escapeHtml(other.species || "")}">
           <span class="marker-dot"></span></span>`
      );
    }
  }

  layer.innerHTML = markers.join("");
}

function renderMe(data) {
  const panel = document.getElementById("tracker-character");
  if (!panel) return;

  if (!data.connected) {
    panel.innerHTML = data.sourceStatus === 'verified-offline'
      ? `<div class="empty-roster"><strong>Game reported offline</strong><span>No live positions are shown.</span></div>`
      : `<div class="empty-roster"><strong>Live positions unverified</strong><span>The current position source is unavailable or delayed. No player positions are inferred.</span></div>`;
    return;
  }
  if (!data.linked) {
    panel.innerHTML = `<div class="empty-roster"><strong>Steam account not linked</strong><span>Sign in with Steam so we can match your website account to your in-game character.</span></div>`;
    return;
  }
  if (!data.me) {
    panel.innerHTML = `<div class="empty-roster"><strong>Not currently in-game</strong><span>Join Hollow Valley and your character will appear after the next live server snapshot.</span></div>`;
    return;
  }

  const me = data.me;
  const growth = Number.isFinite(me.growth) ? `${Math.round(me.growth * 100)}%` : "—";
  const mutations = me.mutations && me.mutations.length
    ? me.mutations.map((m) => `<span class="mut-chip">${escapeHtml(m)}</span>`).join("")
    : `<span class="mut-none">No mutations</span>`;

  panel.innerHTML = `
    <div class="char-card">
      <div class="char-head">
        <div>
          <p class="overline green">YOUR CHARACTER</p>
          <h2>${escapeHtml(me.species || "Unknown")}${me.isPrime ? ` <span class="prime-tag">PRIME ELDER</span>` : ""}</h2>
          <p class="char-sub">${escapeHtml(me.name)}${me.gender ? ` &middot; ${escapeHtml(me.gender)}` : ""} &middot; Growth ${growth}</p>
        </div>
        <div class="char-loc">
          <span class="grid-ref">${escapeHtml(me.grid || "—")}</span>
          <span class="loc-region">${escapeHtml(me.region || "")}</span>
          <span class="loc-coords">Lat ${me.coords ? me.coords.lat : "—"} &middot; Long ${me.coords ? me.coords.long : "—"}</span>
        </div>
      </div>
      <div class="vitals">
        ${statBar("Health", me.health)}
        ${statBar("Stamina", me.stamina)}
        ${statBar("Hunger", me.hunger)}
        ${statBar("Thirst", me.thirst)}
      </div>
      <div class="mut-row">${mutations}</div>
    </div>`;
}

function renderOthers(data) {
  const list = document.getElementById("tracker-contacts");
  if (!list) return;

  if (!data.connected || !data.others.length) {
    list.innerHTML = `<div class="empty-roster"><strong>${data.connected ? "No other characters observed" : "Live roster unverified"}</strong><span>${
      data.connected ? "No other characters were included in this snapshot." : "Current player presence is not inferred from an unavailable position source."
    }</span></div>`;
    return;
  }

  list.innerHTML = data.others
    .map(
      (p) =>
        `<div><span>${escapeHtml(p.name)}${p.isPrime ? ` <em class="prime-inline">prime</em>` : ""}</span><b>${escapeHtml(p.species || "Unknown")}</b></div>`
    )
    .join("");
}

function formatVerifiedTime(value) {
  if (!value) return "No data";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "No data";
  return date.toLocaleString();
}

function renderActivityHistory(data) {
  activityHistory = data || null;
  const tracking = data?.trackingEnabled !== false;
  const samples = Number(data?.sampleCount || 0);
  const lastVerified = data?.lastVerifiedAt || null;

  const lastEl = document.getElementById("map-last-verified");
  const peakEl = document.getElementById("map-peak-online");
  const averageEl = document.getElementById("map-average-online");
  const uniqueEl = document.getElementById("map-unique-players");
  const note = document.getElementById("map-history-note");

  if (lastEl) lastEl.textContent = lastVerified ? formatVerifiedTime(lastVerified) : "No data";
  if (peakEl) peakEl.textContent = samples ? String(Number(data.peakConcurrent || 0)) : "—";
  if (averageEl) averageEl.textContent = samples ? String(Number(data.averageOnline || 0)) : "—";
  if (uniqueEl) uniqueEl.textContent = samples ? String(Number(data.uniquePlayers || 0)) : "—";

  if (note) {
    if (!tracking) {
      note.textContent = "Verified presence tracking is currently disabled. Static Gateway layers remain available.";
    } else if (!samples) {
      note.textContent = "No verified activity samples exist in the last 24 hours. No positions are inferred from missing data.";
    } else {
      const species = (data.topSpecies || []).slice(0, 3).map((item) => item.species).filter(Boolean);
      note.textContent = `Verified 24-hour activity · ${samples} samples${species.length ? ` · most observed species: ${species.join(", ")}` : ""}.`;
    }
  }

  if (lastMapState) renderConnectionStatus(lastMapState);
}

function renderConnectionStatus(data) {
  const status = document.getElementById("tracker-status");
  if (!status || !data) return;

  if (!data.connected) {
    const lastVerified = activityHistory?.lastVerifiedAt;
    status.textContent = data.configured
      ? `${data.sourceStatus === 'verified-offline' ? 'Game reported offline' : 'Live position source unverified'} · no live positions shown${lastVerified ? ` · last verified activity ${formatVerifiedTime(lastVerified)}` : ""}`
      : "Server feed not configured · no live positions shown";
    status.classList.add("offline");
    return;
  }

  status.classList.remove("offline");
  status.textContent = `Live · ${data.playerCount}/${data.maxPlayers} online · positions from current server snapshot`;
}

async function loadActivityHistory() {
  try {
    const data = await api("/api/map/activity?hours=24");
    renderActivityHistory(data);
  } catch (err) {
    activityHistory = null;
    const note = document.getElementById("map-history-note");
    if (note) note.textContent = "Verified activity history is unavailable. Static Gateway layers remain available.";
    console.error("Failed to load map activity history", err);
  }
}

function renderMapSourceStatus(data, error = null) {
  const card = document.getElementById("map-source-card");
  const badge = document.getElementById("map-source-badge");
  const version = document.getElementById("map-source-version");
  const detail = document.getElementById("map-source-detail");
  const auditNode = document.getElementById("map-source-audit");
  if (!card || !badge || !version || !detail) return;

  if (error || !data) {
    card.dataset.state = "error";
    badge.textContent = "UNAVAILABLE";
    version.textContent = "Gateway cartography";
    detail.textContent = "Source verification failed. Existing map layers may still be available from cache.";
    if (auditNode) auditNode.textContent = "Geometry audit unavailable.";
    return;
  }

  const sourceStatus = data.sourceStatus || {};
  const mode = sourceStatus.mode || (String(data.mapVersion || "").includes("local-fallback") ? "local-fallback" : "network");
  const mapVersion = sourceStatus.version || data.mapVersion || "Unknown Gateway source";
  const isCurrentLive = mode === "network" && sourceStatus.validated !== false && sourceStatus.currentAlias === true;
  const when = (value) => {
    if (!value) return null;
    const date = new Date(value);
    return Number.isFinite(date.getTime()) ? date.toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : null;
  };

  version.textContent = mapVersion;
  if (mode === "local-fallback") {
    card.dataset.state = "fallback";
    badge.textContent = "FALLBACK";
    const saved = when(sourceStatus.savedAt);
    detail.textContent = saved
      ? `Live source unavailable · using last validated copy saved ${saved}.`
      : "Live source unavailable · using the last validated local copy.";
  } else if (isCurrentLive) {
    card.dataset.state = "current";
    badge.textContent = "VERIFIED CURRENT";
    const fetched = when(sourceStatus.fetchedAt || data.fetchedAt);
    detail.textContent = fetched
      ? `Validated from the current Gateway_v0.21 source · refreshed ${fetched}.`
      : "Validated from the current Gateway_v0.21 source.";
  } else {
    card.dataset.state = "network";
    badge.textContent = sourceStatus.validated === false ? "UNVERIFIED" : "LIVE SOURCE";
    const fetched = when(sourceStatus.fetchedAt || data.fetchedAt);
    detail.textContent = fetched
      ? `Operator-selected Gateway source · refreshed ${fetched}.`
      : "Operator-selected Gateway source.";
  }

  if (auditNode) {
    const audit = sourceStatus.geometryAudit;
    if (audit) {
      const zones = audit.zoneShapes || {};
      const rejected = Number(audit.rejectedCoordinates || 0);
      auditNode.textContent = `Geometry audit · ${zones.migrations ?? "—"} migration · ${zones.patrolZones ?? "—"} patrol · ${zones.sanctuaries ?? "—"} sanctuary shapes · ${rejected} rejected coords.`;
      card.dataset.geometry = rejected === 0 ? "checked" : "review";
    } else {
      auditNode.textContent = "Geometry audit unavailable for this source.";
      card.dataset.geometry = "unknown";
    }
  }
}

async function loadLayers() {
  const note = document.getElementById("layer-note");
  try {
    const data = await api("/api/mapdata");
    mapData = data;
    window.HVLiveMapData = data;
    window.dispatchEvent(new CustomEvent("hv:mapdata", { detail: data }));
    renderShapes();
    renderRoads();
    populateWildlifeSpecies();
    renderWildlife();
    renderPois();
    renderMapSourceStatus(data);
    if (note) {
      const counts = data.layers;
      note.textContent = `${counts.saltLicks.length} salt licks, ${counts.roads?.length || 0} road/trail segments, ${counts.wildlife?.length || 0} wildlife points, ${counts.migrations.length} migration zones, ${counts.patrolZones.length} patrol zones, ${counts.sanctuaries.length} sanctuaries (${data.mapVersion}).`;
    }
  } catch (err) {
    renderMapSourceStatus(null, err);
    if (note) note.textContent = "Map layer data is unavailable right now. Live player tracking still works.";
    console.error(err);
  }
}

async function loadMap() {
  if (mapLoadInFlight) return;
  mapLoadInFlight = true;
  const status = document.getElementById("tracker-status");
  try {
    const data = window.HVLiveMapObservation.current(await api("/api/map/positions"));
    mapSignedOut = false;
    lastMapState = data;
    window.HVLiveMapState = data;
    window.dispatchEvent(new CustomEvent("hv:map-state", { detail: data }));

    if (!data.connected) {
      // An offline response is not a live snapshot. Explicitly clear all live markers.
      renderMarkers(null);
    } else {
      renderMarkers(data);
    }

    renderMe(data);
    renderOthers(data);
    renderConnectionStatus(data);
  } catch (err) {
    // Never leave an earlier successful snapshot painted as live after a failed refresh.
    renderMarkers(null);
    lastMapState = null;
    window.HVLiveMapState = null;
    window.dispatchEvent(new CustomEvent("hv:map-state", { detail: null }));
    renderMe({connected:false,sourceStatus:'unavailable'});

    if (err && err.status === 401) {
      mapSignedOut = true;
      if (status) status.textContent = "Sign in to see your character · no player positions are shown";
      const panel = document.getElementById("tracker-character");
      if (panel) {
        panel.innerHTML = `<div class="empty-roster"><strong>Sign in required</strong><span>Log in with Steam to track your current character. Static map layers and verified aggregate activity remain available.</span></div>`;
      }
      const contacts = document.getElementById("tracker-contacts");
      if (contacts) {
        contacts.innerHTML = `<div class="empty-roster"><strong>Live contacts hidden</strong><span>Sign in to load the current server snapshot.</span></div>`;
      }
      return;
    }

    if (status) status.textContent = "Live position feed unavailable · no player positions are shown";
    const contacts = document.getElementById("tracker-contacts");
    if (contacts) {
      contacts.innerHTML = `<div class="empty-roster"><strong>Live feed unavailable</strong><span>No stale player positions are displayed.</span></div>`;
    }
    console.error(err);
  } finally {
    mapLoadInFlight = false;
  }
}

function scheduleMapRefresh({ immediate = false } = {}) {
  if (mapRefreshTimer) clearTimeout(mapRefreshTimer);
  const delay = mapSignedOut ? SIGNED_OUT_REFRESH_MS : document.hidden ? HIDDEN_REFRESH_MS : ACTIVE_REFRESH_MS;
  if (immediate) loadMap();
  mapRefreshTimer = setTimeout(async function refreshMapLoop() {
    await loadMap();
    scheduleMapRefresh();
  }, delay);
}

document.addEventListener("visibilitychange", () => {
  scheduleMapRefresh({ immediate: !document.hidden });
  if (!document.hidden) loadPrimeChecklist();
});

for (const key of ALL_LAYERS) {
  const input = document.getElementById(`layer-${key}`);
  if (!input) continue;
  input.addEventListener("change", () => {
    if (key === "players") {
      loadMap();
    } else if (key === "roads") {
      renderRoads();
    } else if (key === "wildlife") {
      const panel = document.getElementById("wildlife-filter");
      if (panel) panel.hidden = !input.checked;
      wildlifeStorageSet(WILDLIFE_ENABLED_KEY, input.checked ? "1" : "0");
      renderWildlife();
    } else {
      renderShapes();
      renderPois();
    }
  });
}

const wildlifeToggle = document.getElementById("layer-wildlife");
const wildlifeSelect = document.getElementById("wildlife-species");
const wildlifeMode = document.getElementById("wildlife-display-mode");
if (wildlifeToggle) {
  wildlifeToggle.checked = wildlifeStorageGet(WILDLIFE_ENABLED_KEY, "0") === "1";
  const panel = document.getElementById("wildlife-filter");
  if (panel) panel.hidden = !wildlifeToggle.checked;
}
if (wildlifeSelect) {
  wildlifeSelect.addEventListener("change", () => {
    wildlifeStorageSet(WILDLIFE_SPECIES_KEY, wildlifeSelect.value);
    renderWildlife();
  });
}
if (wildlifeMode) {
  const storedMode = wildlifeStorageGet(WILDLIFE_MODE_KEY, "points");
  wildlifeMode.value = ["points", "density", "both"].includes(storedMode) ? storedMode : "points";
  wildlifeMode.addEventListener("change", () => {
    wildlifeStorageSet(WILDLIFE_MODE_KEY, wildlifeMode.value);
    renderWildlife();
  });
}

function initMapZoom() {
  const viewport = document.getElementById("map-viewport");
  const world = document.getElementById("map-world");
  const zoomLabel = document.getElementById("zoom-label");
  const zoomInBtn = document.getElementById("zoom-in");
  const zoomOutBtn = document.getElementById("zoom-out");
  const resetBtn = document.getElementById("zoom-reset");

  if (!viewport || !world) return;

  const MIN_ZOOM = 1;
  const MAX_ZOOM = 8;
  const STEP = 1.35;

  let scale = 1;
  let offsetX = 0;
  let offsetY = 0;
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let dragOriginX = 0;
  let dragOriginY = 0;

  let touchDist = 0;
  let touchMidX = 0;
  let touchMidY = 0;

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function constrain() {
    const vw = viewport.clientWidth;
    const vh = viewport.clientHeight;
    const ww = vw * scale;
    const wh = vh * scale;
    if (scale <= 1) {
      offsetX = (vw - ww) / 2;
      offsetY = (vh - wh) / 2;
    } else {
      offsetX = clamp(offsetX, vw - ww, 0);
      offsetY = clamp(offsetY, vh - wh, 0);
    }
  }

  function render() {
    constrain();
    world.style.transform = `translate(${offsetX.toFixed(2)}px, ${offsetY.toFixed(2)}px) scale(${scale.toFixed(4)})`;
    if (zoomLabel) {
      zoomLabel.textContent = `${Math.round(scale * 100)}%`;
    }
  }

  function zoomAt(clientX, clientY, factor) {
    const rect = viewport.getBoundingClientRect();
    const mouseX = clientX - rect.left;
    const mouseY = clientY - rect.top;
    const oldScale = scale;
    const newScale = clamp(scale * factor, MIN_ZOOM, MAX_ZOOM);
    if (newScale === oldScale) return;

    const worldX = (mouseX - offsetX) / oldScale;
    const worldY = (mouseY - offsetY) / oldScale;
    scale = newScale;
    offsetX = mouseX - worldX * scale;
    offsetY = mouseY - worldY * scale;
    render();
  }

  function resetMap() {
    scale = 1;
    offsetX = 0;
    offsetY = 0;
    render();
  }

  function focus(left, top, targetScale = 4) {
    const safeLeft = clamp(Number(left), 0, 1);
    const safeTop = clamp(Number(top), 0, 1);
    const requestedScale = Number(targetScale);
    scale = clamp(Number.isFinite(requestedScale) ? requestedScale : 4, MIN_ZOOM, MAX_ZOOM);
    const vw = viewport.clientWidth;
    const vh = viewport.clientHeight;
    offsetX = vw / 2 - safeLeft * vw * scale;
    offsetY = vh / 2 - safeTop * vh * scale;
    render();
  }

  window.HVLiveMapView = {
    focus,
    reset: resetMap,
    getState: () => ({ scale, offsetX, offsetY }),
  };

  if (zoomInBtn) {
    zoomInBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const rect = viewport.getBoundingClientRect();
      zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, STEP);
    });
  }

  if (zoomOutBtn) {
    zoomOutBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const rect = viewport.getBoundingClientRect();
      zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 1 / STEP);
    });
  }

  if (resetBtn) {
    resetBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      resetMap();
    });
  }

  viewport.addEventListener("wheel", (e) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? STEP : 1 / STEP;
    zoomAt(e.clientX, e.clientY, factor);
  }, { passive: false });

  viewport.addEventListener("dblclick", (e) => {
    if (e.shiftKey || e.target.closest(".map-controls, .map-navigator, .target-pin-button")) return;
    e.preventDefault();
    zoomAt(e.clientX, e.clientY, STEP);
  });

  viewport.addEventListener("pointerdown", (e) => {
    if (e.shiftKey || e.target.closest(".map-controls, .map-navigator, .target-pin-button")) return;
    dragging = true;
    viewport.classList.add("is-dragging");
    try { viewport.setPointerCapture(e.pointerId); } catch (_) {}
    startX = e.clientX;
    startY = e.clientY;
    dragOriginX = offsetX;
    dragOriginY = offsetY;
  });

  viewport.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    offsetX = dragOriginX + (e.clientX - startX);
    offsetY = dragOriginY + (e.clientY - startY);
    render();
  });

  function stopDrag(e) {
    if (!dragging) return;
    dragging = false;
    viewport.classList.remove("is-dragging");
    try { viewport.releasePointerCapture(e.pointerId); } catch (_) {}
  }

  viewport.addEventListener("pointerup", stopDrag);
  viewport.addEventListener("pointercancel", stopDrag);

  viewport.addEventListener("touchstart", (e) => {
    if (e.touches.length === 2) {
      dragging = false;
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      touchDist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
      touchMidX = (t1.clientX + t2.clientX) / 2;
      touchMidY = (t1.clientY + t2.clientY) / 2;
    }
  }, { passive: true });

  viewport.addEventListener("touchmove", (e) => {
    if (e.touches.length === 2 && touchDist > 0) {
      e.preventDefault();
      const t1 = e.touches[0];
      const t2 = e.touches[1];
      const newDist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
      const factor = newDist / touchDist;
      touchDist = newDist;
      touchMidX = (t1.clientX + t2.clientX) / 2;
      touchMidY = (t1.clientY + t2.clientY) / 2;
      zoomAt(touchMidX, touchMidY, factor);
    }
  }, { passive: false });

  viewport.addEventListener("touchend", () => {
    touchDist = 0;
  }, { passive: true });

  window.addEventListener("resize", render);

  resetMap();
}

initMapZoom();
loadLayers();
loadActivityHistory();
loadMap();
loadPrimeChecklist();
scheduleMapRefresh();
setInterval(loadActivityHistory, 5 * 60_000);
const primeChecklistRefresh = setInterval(() => {
  if (!document.hidden) loadPrimeChecklist();
}, 15_000);
window.addEventListener("pagehide", () => clearInterval(primeChecklistRefresh), { once: true });
