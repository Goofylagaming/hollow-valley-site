// Automatic Compensation panel on the Dino restore page (admin only).
(() => {
  "use strict";
  const { api, escapeHtml: safe } = window.HDS;
  const $ = (id) => document.getElementById(id);
  if (!$("compensation-panel")) return;
  let current = null;
  let selected = null;
  let busy = false;

  const message = (text, isError = false) => {
    const node = $("comp-message");
    node.textContent = text || "";
    node.classList.toggle("is-error", Boolean(isError));
  };
  const when = (iso) => new Date(iso).toLocaleString();

  function renderState(state) {
    if (!state) return;
    const parts = [state.enabled ? "Snapshots on" : "Snapshots off (COMPENSATION_ENABLED)", state.writeEnabled ? "writes on" : "writes off"];
    if (state.latestSnapshotAt) parts.push(`latest ${when(state.latestSnapshotAt)}`);
    $("comp-state").textContent = parts.join(" · ");
  }

  function renderRecent(grants) {
    $("comp-recent").innerHTML = (grants || []).length ? grants.map((g) =>
      `<div class="groups-row"><span><strong>${safe(g.steamId)}</strong> <small>${safe(g.status)} · slot ${safe(g.slot)} · ${safe(g.restore?.classPath?.split("/").pop()?.split(".")[0] || "")} ${safe(Math.round((g.restore?.growth || 0) * 1000) / 10)}% · ${safe(g.reason)}${g.error ? " · " + safe(g.error) : ""}</small></span><small>${safe(when(g.createdAt))}</small></div>`
    ).join("") : '<p class="section-intro auction-empty">No compensation granted yet.</p>';
  }

  function renderSnapshots() {
    const list = current?.snapshots || [];
    $("comp-grant").hidden = !list.some((s) => s.valid && !s.granted);
    $("comp-snapshots").innerHTML = list.length ? list.map((s) => {
      const label = `${safe(s.species || "unknown")} · ${s.growthPercent == null ? "?" : safe(s.growthPercent)}% · ${safe(s.sex)}${s.isPrime ? " · Prime" : ""}${s.mutations.length ? " · " + safe(s.mutations.join(", ")) : ""}`;
      const pick = s.valid && !s.granted
        ? `<label class="restore-check"><input type="radio" name="comp-snapshot" value="${safe(s.id)}"${s.id === selected ? " checked" : ""}><span>Use</span></label>`
        : `<small>${s.granted ? "Already restored" : safe(s.invalidReason)}</small>`;
      return `<div class="groups-row"><span><strong>${safe(when(s.sampledAt))}</strong> <small>${label}</small></span>${pick}</div>`;
    }).join("") : '<p class="section-intro auction-empty">No snapshots for this player before that time.</p>';
  }

  async function loadOverview() {
    try {
      const data = await api("/api/admin-restore/compensation");
      renderState(data.state);
      renderRecent(data.grants);
    } catch (error) {
      $("comp-state").textContent = "Unavailable";
    }
  }

  $("comp-search").addEventListener("submit", async (event) => {
    event.preventDefault();
    const steamId = $("comp-steam-id").value.trim();
    const local = $("comp-before").value;
    if (!/^\d{17}$/.test(steamId) || !local) return message("Enter a 17-digit Steam ID and the failure time.", true);
    const before = new Date(local).toISOString();
    message("Loading snapshots…");
    try {
      current = await api(`/api/admin-restore/compensation?steamId=${encodeURIComponent(steamId)}&before=${encodeURIComponent(before)}`);
      selected = current.recommendedId;
      renderState(current.state);
      renderSnapshots();
      message(selected ? "The newest valid snapshot before the failure is selected." : "No usable snapshot before that time.", !selected);
    } catch (error) {
      message(error.message || "Could not load snapshots.", true);
    }
  });

  $("comp-snapshots").addEventListener("change", (event) => {
    if (event.target.name === "comp-snapshot") selected = Number(event.target.value);
  });

  $("comp-grant-button").addEventListener("click", async () => {
    if (busy || !current || !selected) return;
    const reason = $("comp-reason").value.trim();
    if (reason.length < 8) return message("Describe the verified failure first.", true);
    const snap = current.snapshots.find((s) => s.id === selected);
    if (!window.confirm(`Restore ${snap.species} at ${snap.growthPercent}% to ${current.steamId} as a new DinoStorage slot?`)) return;
    busy = true;
    message("Restoring…");
    try {
      const result = await api("/api/admin-restore/compensation", {
        method: "POST",
        body: JSON.stringify({ steamId: current.steamId, snapshotId: selected, incidentAt: current.before, reason, confirm: true }),
      });
      message(`Restored into slot ${result.grant.slot}. The player can claim it from DinoStorage in-game.`);
      $("comp-search").requestSubmit();
      loadOverview();
    } catch (error) {
      message(error.message || "Compensation failed.", true);
    } finally {
      busy = false;
    }
  });

  window.HDS.loadMe().then((me) => { if (me?.loggedIn && me.user?.is_admin) loadOverview(); }).catch(() => {});
})();
