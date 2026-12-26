// Dino Care panel (#32). Hidden unless the player is Steam-linked and the
// server has Dino Care switched on.
(function () {
  const { api } = window.HDS;
  const panel = document.getElementById("dino-care-panel");
  if (!panel) return;
  const status = panel.querySelector("[data-dino-care-status]");
  const buttons = panel.querySelector("[data-dino-care-buttons]");
  const confirmBox = panel.querySelector("[data-dino-care-confirm]");
  const question = panel.querySelector("[data-dino-care-question]");
  const yes = panel.querySelector("[data-dino-care-yes]");
  const no = panel.querySelector("[data-dino-care-no]");
  const BLURB = { heal: "Restore your dinosaur to full health.", unstuck: "Lift your dinosaur out of terrain to the nearest clear spot." };
  let state = null;
  let picked = null;
  let busy = false;

  function mins(seconds) { const m = Math.ceil((Number(seconds) || 0) / 60); return m <= 1 ? "under a minute" : m + " minutes"; }
  function why(s) {
    if (s.reason === "cooldown") return `On cooldown for ${mins(s.cooldown.remainingSeconds)}.`;
    if (s.reason === "recent_combat") return `Recent fight: wait ${mins(state.combatLock.remainingSeconds)}.`;
    if (s.reason === "insufficient_funds") return "Not enough Valley Coin.";
    if (s.reason === "in_flight") return "Your last request is still being processed.";
    return "";
  }

  function levels() {
    const l = state.levels;
    if (!l) return "";
    const pct = (v) => Math.min(100, Math.round(v <= 1.5 ? v * 100 : v)) + "%";
    const parts = [["health", l.health], ["food", l.hunger], ["water", l.thirst]].filter(([, v]) => v != null).map(([n, v]) => `${n} ${pct(v)}`);
    return parts.length ? ` Your ${l.species || "dinosaur"} at the last server check: ${parts.join(", ")}.` : "";
  }

  function render() {
    buttons.textContent = "";
    confirmBox.hidden = true;
    status.textContent = busy ? "Sending to the game server…" : `Balance: ${state.balance.toLocaleString()} Valley Coin.${levels()}`;
    for (const [key, s] of Object.entries(state.services)) {
      const blurb = s.blurb || BLURB[key] || "";
      const row = document.createElement("p");
      const b = document.createElement("button");
      b.type = "button";
      b.className = "small-button";
      b.textContent = `${s.label} (${s.cost.toLocaleString()} VC)`;
      b.disabled = busy || !s.eligible;
      b.addEventListener("click", () => {
        picked = key;
        question.textContent = `${blurb} This costs ${s.cost.toLocaleString()} Valley Coin, refunded if it doesn't work.`;
        confirmBox.hidden = false;
      });
      b.style.margin = "0 0 6px";
      const note = document.createElement("small");
      note.style.display = "block";
      note.textContent = (s.eligible ? blurb : why(s));
      row.append(b, note);
      buttons.append(row);
    }
  }

  async function load() {
    try {
      state = await api("/api/dino-care");
      if (!state.enabled || !state.steamLinked) { panel.hidden = true; return; }
      panel.hidden = false;
      render();
    } catch { panel.hidden = true; }
  }

  yes.addEventListener("click", async () => {
    if (!picked || busy) return;
    busy = true;
    render();
    try {
      const result = await api("/api/dino-care", { method: "POST", body: JSON.stringify({ service: picked, confirm: true }) });
      state = { ...result.state, steamLinked: true, levels: null };
      busy = false;
      render();
      status.textContent = result.request.message;
    } catch (error) {
      busy = false;
      await load();
      status.textContent = error.message || "Dino Care failed.";
    }
  });
  no.addEventListener("click", () => { confirmBox.hidden = true; picked = null; });
  load();
})();
