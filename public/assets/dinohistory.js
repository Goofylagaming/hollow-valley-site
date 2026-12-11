const { api, escapeHtml } = window.HDS;

function normalizedState(life, storageAvailable) {
  const state = String(life?.lifecycleState || "unknown").toLowerCase();
  if (["active", "parked", "entombed"].includes(state)) return state;
  if (state === "dead" && storageAvailable) return "dead";
  return "unknown";
}

function stateLabel(life, storageAvailable) {
  const state = normalizedState(life, storageAvailable);
  if (state === "active") return "ACTIVE";
  if (state === "parked") return "PARKED";
  if (state === "entombed") return "ENTOMBED";
  if (state === "dead") return "DEAD";
  return "UNKNOWN";
}

function stateNote(life, storageAvailable) {
  const state = normalizedState(life, storageAvailable);
  if (state === "active") return "Current tracked in-game life";
  if (state === "parked") return life?.parkedSlot
    ? `Matched DinoStorage slot ${life.parkedSlot}`
    : "Matched a Hollow Valley DinoStorage capture";
  if (state === "entombed") return "Near-100% same-species reset with no matching parked DinoStorage capture";
  if (state === "dead") return "Life ended with DinoStorage checked and no matching parked capture";
  return "Storage evidence unavailable — this life has not been classified as dead";
}

function growthPercent(value) {
  const growth = Number(value);
  if (!Number.isFinite(growth)) return 0;
  return Math.max(0, Math.min(100, Math.round(growth <= 1 ? growth * 100 : growth)));
}

function shortDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function infoDate(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "—";
  return date.toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

function lifeDuration(start, end) {
  return formatDuration(Date.parse(end || "") - Date.parse(start || ""));
}

function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} days ${hours % 24} h`;
}

function primeText(life) {
  if (!life?.isPrime) return "No";
  const seconds = Number(life.primeSeconds) || 0;
  if (seconds < 60) return "Yes";
  return `Yes, ${formatDuration(seconds * 1000)}`;
}

function endReasonText(reason) {
  const text = String(reason || "").replace(/[-_]+/g, " ").trim();
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : "—";
}

function countStates(history, storageAvailable) {
  const counts = { active: 0, parked: 0, entombed: 0, dead: 0, unknown: 0 };
  for (const life of history) {
    const state = normalizedState(life, storageAvailable);
    if (Object.prototype.hasOwnProperty.call(counts, state)) counts[state] += 1;
    else counts.unknown += 1;
  }
  return counts;
}

function renderHistory(state) {
  const card = document.getElementById("dinohistory-card");
  if (!card) return;

  const history = Array.isArray(state?.history) ? state.history : [];
  const storageAvailable = state?.storageEvidence?.available === true;
  const counts = countStates(history, storageAvailable);

  if (!history.length) {
    card.innerHTML = `
      <div class="prime-tracker-heading">
        <div><p class="overline green">DINO LIFE HISTORY</p><h3>No tracked dino lives yet.</h3></div>
        <span class="tag-pill">READY</span>
      </div>
      <p class="section-intro">Spawn in-game and verified presence tracking will begin building your dinosaur history.</p>`;
    return;
  }

  const rows = history.slice(0, 30).map((life) => {
    const state = normalizedState(life, storageAvailable);
    const label = stateLabel(life, storageAvailable);
    const inferred = life?.stateConfidence === "inferred" ? " (inferred)" : "";
    const whenShort = shortDate(life?.endedAt || life?.lastSeenAt || life?.startedAt);
    const facts = [
      ["Status", `${label}${inferred}`],
      ["Started", infoDate(life?.startedAt)],
      [life?.endedAt ? "Ended" : "Last seen", infoDate(life?.endedAt || life?.lastSeenAt)],
      ["Lived for", lifeDuration(life?.startedAt, life?.endedAt || life?.lastSeenAt)],
      ["Growth", `${growthPercent(life?.growth)}%`],
      ["Prime", primeText(life)],
    ];
    if (life?.endReason) facts.push(["End reason", endReasonText(life.endReason)]);
    if (life?.parkedSlot) facts.push(["Storage slot", String(life.parkedSlot)]);
    return `
      <details class="dh-life" data-state="${state}">
        <summary>
          <span class="dh-life-state">${escapeHtml(label)}</span>
          <strong class="dh-life-species">${escapeHtml(life?.species || "Unknown")}</strong>
          <span class="dh-life-growth">${growthPercent(life?.growth)}%</span>
          <span class="dh-life-when">${escapeHtml(whenShort)}</span>
          <span class="dh-life-chevron" aria-hidden="true"></span>
        </summary>
        <div class="dh-life-info">
          <dl>${facts.map(([k, v]) => `<div><dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd></div>`).join("")}</dl>
          <p>${escapeHtml(stateNote(life, storageAvailable))}</p>
        </div>
      </details>`;
  }).join("");
  const shown = Math.min(history.length, 30);

  const evidenceNote = storageAvailable
    ? "DinoStorage evidence loaded for this view."
    : "DinoStorage could not be verified for this view. Ended lives remain UNKNOWN rather than being incorrectly marked DEAD.";

  card.innerHTML = `
    <div class="prime-tracker-heading">
      <div>
        <p class="overline green">DINO LIFE HISTORY</p>
        <h3>${history.length} tracked ${history.length === 1 ? "life" : "lives"}</h3>
      </div>
      <span class="tag-pill">HISTORY</span>
    </div>

    <div class="prime-tracker-stats">
      <div><small>ACTIVE</small><b>${counts.active}</b><span>Current tracked life</span></div>
      <div><small>PARKED</small><b>${counts.parked}</b><span>Matched DinoStorage capture</span></div>
      <div><small>ENTOMBED</small><b>${counts.entombed}</b><span>Detected continuation reset</span></div>
      <div><small>DEAD</small><b>${counts.dead}</b><span>Storage checked, no parked match</span></div>
      <div><small>UNKNOWN</small><b>${counts.unknown}</b><span>Awaiting reliable storage evidence</span></div>
    </div>

    <details class="dh-lives" id="dh-lives">
      <summary>
        <span class="dh-lives-title">RECENT DINO LIVES</span>
        <small>${shown} newest first</small>
        <span class="dh-lives-toggle" aria-hidden="true"></span>
      </summary>
      <div class="dh-lives-list">${rows}</div>
    </details>

    <div class="prime-tracker-note">
      <strong>DINO HISTORY CLASSIFICATION</strong>
      <span>${escapeHtml(evidenceNote)} Parked is confirmed from DinoStorage. Entombed remains an inference when a near-100% life resets into the same species.</span>
    </div>`;
}

function wireAccordion(card) {
  card.addEventListener("toggle", (event) => {
    const opened = event.target;
    if (!opened.classList?.contains("dh-life") || !opened.open) return;
    card.querySelectorAll("details.dh-life[open]").forEach((other) => {
      if (other !== opened) other.open = false;
    });
  }, true);
}

async function init() {
  const me = await window.HDS.loadMe();
  const guard = document.getElementById("dinohistory-guard");
  const content = document.getElementById("dinohistory-content");

  if (!me.loggedIn) {
    guard.hidden = false;
    content.hidden = true;
    return;
  }

  guard.hidden = true;
  content.hidden = false;

  // Load DinoStorage first so lifecycle classification has authoritative parking evidence.
  // If storage fails, history still loads, but ended lives remain UNKNOWN rather than DEAD.
  try {
    await api("/api/mydinos");
  } catch (error) {
    console.warn("DinoStorage evidence unavailable for history", error);
  }

  try {
    renderHistory(await api("/api/mydinos/prime-tracker"));
    wireAccordion(document.getElementById("dinohistory-card"));
  } catch (error) {
    document.getElementById("dinohistory-card").innerHTML = `
      <div class="prime-tracker-heading">
        <div><p class="overline green">DINO LIFE HISTORY</p><h3>History unavailable.</h3></div>
      </div>
      <p class="section-intro">${escapeHtml(error.message || "Could not load tracked dinosaur history.")}</p>`;
  }
}

init();
