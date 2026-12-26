// Shared dinosaur info and map-layer drawing for the companion dashboard and the
// in-game overlay (/overlay). Ported from an admin's "Hollow Valley Overlay V2":
// species portraits, diet, growth stage, survival bars and the Gateway map layers.
// Map layers come from /api/mapdata (the same data the live map uses).
(function () {
  "use strict";

  const DIET = {
    carnivore: ["allosaurus", "austroraptor", "carnotaurus", "ceratosaurus", "deinosuchus", "dilophosaurus", "herrerasaurus", "omniraptor", "pteranodon", "troodon", "tyrannosaurus"],
    herbivore: ["diabloceratops", "dryosaurus", "hypsilophodon", "kentrosaurus", "maiasaura", "pachycephalosaurus", "stegosaurus", "tenontosaurus", "triceratops"],
    omnivore: ["beipiaosaurus", "gallimimus"],
  };
  const ALIASES = { rex: "tyrannosaurus", trex: "tyrannosaurus", tyrannosaurusrex: "tyrannosaurus", maiasaurus: "maiasaura", pachy: "pachycephalosaurus", hypsi: "hypsilophodon", tenonto: "tenontosaurus", diablo: "diabloceratops", stego: "stegosaurus", galli: "gallimimus", beipi: "beipiaosaurus", cerato: "ceratosaurus", carno: "carnotaurus", herrera: "herrerasaurus", dilo: "dilophosaurus", deino: "deinosuchus", ptera: "pteranodon", trike: "triceratops", allo: "allosaurus", austro: "austroraptor", kentro: "kentrosaurus", dryo: "dryosaurus", omni: "omniraptor" };
  const ALL = [...DIET.carnivore, ...DIET.herbivore, ...DIET.omnivore];

  // "BP_Carnotaurus_C", "Carnotaurus", "T-Rex" -> "carnotaurus" / "tyrannosaurus".
  function speciesKey(species) {
    const n = String(species || "").toLowerCase().replace(/^bp_|_c$/g, "").replace(/[^a-z]/g, "");
    if (!n) return null;
    if (ALIASES[n]) return ALIASES[n];
    return ALL.find((s) => n.includes(s)) || null;
  }
  function diet(species) {
    const key = speciesKey(species);
    if (!key) return null;
    return Object.keys(DIET).find((d) => DIET[d].includes(key)) || null;
  }
  function portrait(species) {
    const key = speciesKey(species);
    return key ? `/assets/dinos/${key}.webp?v=1` : null;
  }
  // Growth arrives as 0..1 from the server; accept 0..100 too.
  function growthPct(g) {
    const n = Number(g);
    if (!Number.isFinite(n)) return null;
    return Math.max(0, Math.min(100, Math.round(n <= 1.5 ? n * 100 : n)));
  }
  function growthStage(growth, isPrime) {
    const p = growthPct(growth);
    if (p == null) return null;
    if (p >= 100) return isPrime ? "Prime elder" : "Adult";
    if (p >= 75) return "Sub-adult";
    if (p >= 50) return "Juvenile";
    if (p >= 25) return "Young juvenile";
    return "Hatchling";
  }
  function statPct(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return null;
    return Math.max(0, Math.min(100, Math.round(n <= 1.5 ? n * 100 : n)));
  }
  const STATS = [
    ["health", "Health"], ["stamina", "Stamina"], ["hunger", "Hunger"], ["thirst", "Thirst"],
  ];
  // Bars as DOM nodes. Returns null when the server sent no stats.
  function statBars(me, className = "hv-stats") {
    const rows = STATS.map(([key, label]) => [key, label, statPct(me?.[key])]).filter(([, , p]) => p != null);
    if (!rows.length) return null;
    const box = document.createElement("div");
    box.className = className;
    for (const [key, label, p] of rows) {
      const row = document.createElement("div");
      row.className = `hv-stat hv-stat-${key}${p <= 25 ? " low" : ""}`;
      row.innerHTML = `<span class="hv-stat-label"></span><span class="hv-stat-track"><span class="hv-stat-fill"></span></span><span class="hv-stat-value"></span>`;
      row.children[0].textContent = label;
      row.querySelector(".hv-stat-fill").style.width = p + "%";
      row.children[2].textContent = p + "%";
      box.append(row);
    }
    return box;
  }

  // ---- Map layers --------------------------------------------------------
  const LAYERS = [
    ["migrations", "Migration zones"], ["sanctuaries", "Sanctuaries"], ["patrolZones", "Patrol zones"], ["saltLicks", "Salt licks"],
  ];
  const PREFS_KEY = "hv-overlay-prefs";
  const DEFAULT_PREFS = { stats: true, follow: true, quest: true, voice: true, territory: true, pins: true, compass: true, migrations: true, sanctuaries: true, patrolZones: false, saltLicks: false };
  function prefs() {
    try { return { ...DEFAULT_PREFS, ...JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") }; } catch { return { ...DEFAULT_PREFS }; }
  }
  function setPrefs(patch) {
    const next = { ...prefs(), ...patch };
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(next)); } catch { /* private mode */ }
    return next;
  }
  let mapDataPromise = null;
  function mapData() {
    if (!mapDataPromise) {
      mapDataPromise = fetch("/api/mapdata", { credentials: "same-origin" })
        .then((r) => (r.ok ? r.json() : null)).catch(() => null)
        .then((d) => { if (!d) mapDataPromise = null; return d; });
    }
    return mapDataPromise;
  }
  const u = (n) => (n * 1000).toFixed(1);
  // SVG in a 0..1000 viewBox; layer positions are 0..1 fractions of the map image.
  function layersSvg(data, p = prefs()) {
    const NS = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(NS, "svg");
    svg.setAttribute("viewBox", "0 0 1000 1000");
    svg.setAttribute("preserveAspectRatio", "none");
    svg.setAttribute("class", "hv-layers");
    svg.setAttribute("aria-hidden", "true");
    if (!data?.layers) return svg;
    const parts = [];
    for (const key of ["migrations", "sanctuaries", "patrolZones"]) {
      if (!p[key]) continue;
      for (const z of data.layers[key] || []) {
        if (z.shape === "ellipse") {
          const rot = z.rotation ? ` transform="rotate(${Number(z.rotation)} ${u(z.left)} ${u(z.top)})"` : "";
          parts.push(`<ellipse class="z ${key}" cx="${u(z.left)}" cy="${u(z.top)}" rx="${u(z.rx)}" ry="${u(z.ry)}"${rot}/>`);
        } else if (Array.isArray(z.points)) {
          parts.push(`<polygon class="z ${key}" points="${z.points.map(([l, t]) => `${u(l)},${u(t)}`).join(" ")}"/>`);
        }
      }
    }
    if (p.saltLicks) for (const s of data.layers.saltLicks || []) parts.push(`<circle class="salt" cx="${u(s.left)}" cy="${u(s.top)}" r="5"/>`);
    svg.innerHTML = parts.join("");
    return svg;
  }

  // ---- Pins, distance and direction ----------------------------------------
  // Private pins are dropped on the Live Map page and kept only in this browser
  // (or in the companion, whose map tab and overlay share the same storage).
  const PINS_PREFIX = "hollow-valley-map-target-pins:v1:";
  function pins(identity) {
    try {
      const saved = JSON.parse(localStorage.getItem(PINS_PREFIX + (identity || "browser")) || "[]");
      return (Array.isArray(saved) ? saved : []).slice(-20)
        .map((p, i) => ({ name: `Pin ${i + 1}`, left: Number(p?.left), top: Number(p?.top) }))
        .filter((p) => Number.isFinite(p.left) && Number.isFinite(p.top));
    } catch { return []; }
  }
  const POINTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
  const compassPoint = (degrees) => POINTS[Math.round((((degrees % 360) + 360) % 360) / 45) % 8];
  // Metres and compass bearing (0 = up the map) between two map positions.
  // Bounds are the game's own units, centimetres: left runs along Y, top along X.
  function guide(from, to, bounds) {
    const across = (to.left - from.left) * (bounds.maxY - bounds.minY) / 100;
    const down = (to.top - from.top) * (bounds.maxX - bounds.minX) / 100;
    return { metres: Math.hypot(across, down), bearing: ((Math.atan2(across, -down) * 180) / Math.PI + 360) % 360 };
  }
  const distanceText = (metres) => (metres < 1000 ? `${Math.round(metres / 10) * 10} m` : `${(metres / 1000).toFixed(1)} km`);
  // The server doesn't send which way a dinosaur faces, so the heading is the way
  // it last moved: at least 5 metres, and dropped after 20 seconds of standing.
  function headingTracker() {
    let anchor = null, heading = null, movedAt = 0;
    return (position, bounds, now = Date.now()) => {
      if (!position || !bounds) { anchor = null; heading = null; return null; }
      if (!anchor) anchor = position;
      const step = guide(anchor, position, bounds);
      if (step.metres > 500) { heading = null; anchor = position; } // moved by staff, or a new dinosaur
      else if (step.metres >= 5) { heading = step.bearing; anchor = position; movedAt = now; }
      return heading !== null && now - movedAt <= 20000 ? heading : null;
    };
  }

  // Quest progress as [current, target], for any quest or challenge shape.
  function questProgress(q) {
    if (Number.isFinite(q.thresholdSeconds)) return [Number(q.progressSeconds) || 0, q.thresholdSeconds];
    const cur = Number(q.progressCount ?? q.progressSeconds ?? q.progressGrowth ?? q.progressValue) || 0;
    const tgt = Number(q.targetCount ?? q.targetSeconds ?? q.targetGrowth ?? q.targetValue) || 1;
    return [cur, tgt];
  }
  // The unfinished quest closest to done, for the overlay's quest tracker.
  function nextQuest(data) {
    const all = [...(data?.quests || []), ...(data?.challenges || [])].filter((q) => q && !q.completed);
    let best = null;
    for (const q of all) {
      const [cur, tgt] = questProgress(q);
      const pct = Math.max(0, Math.min(1, cur / (tgt || 1)));
      if (!best || pct > best.pct) best = { title: String(q.title || q.name || "Quest"), pct };
    }
    return best;
  }

  window.HVDino = { pins, PINS_PREFIX, compassPoint, guide, distanceText, headingTracker, questProgress, nextQuest, speciesKey, diet, portrait, growthPct, growthStage, statPct, statBars, LAYERS, prefs, setPrefs, PREFS_KEY, mapData, layersSvg };
})();
