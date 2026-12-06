// Player self-slay panel. Stays hidden unless the player is Steam-linked and
// the server has self-slay switched on.
(function () {
  const { api } = window.HDS;
  const panel = document.getElementById("self-slay-panel");
  if (!panel) return;

  const status = panel.querySelector("[data-self-slay-status]");
  const button = panel.querySelector("[data-self-slay-button]");
  const confirmBox = panel.querySelector("[data-self-slay-confirm]");
  const confirmYes = panel.querySelector("[data-self-slay-yes]");
  const confirmNo = panel.querySelector("[data-self-slay-no]");
  const cooldownNote = panel.querySelector("[data-self-slay-cooldown]");

  let state = null;
  let timer = null;
  let busy = false;

  function formatSeconds(total) {
    const value = Math.max(0, Math.ceil(Number(total) || 0));
    const mins = Math.floor(value / 60);
    const secs = value % 60;
    return mins > 0 ? `${mins}m ${String(secs).padStart(2, "0")}s` : `${secs}s`;
  }

  function remaining(window) {
    if (!window?.active) return 0;
    const target = Date.parse(window.nextAvailableAt || "");
    if (Number.isFinite(target)) return Math.max(0, Math.ceil((target - Date.now()) / 1000));
    return Math.max(0, Number(window.remainingSeconds) || 0);
  }

  function setStatus(text) {
    status.textContent = text;
  }

  function render() {
    if (!state) return;
    const combatLeft = remaining(state.combatLock);
    const cooldownLeft = remaining(state.cooldown);
    confirmBox.hidden = true;

    if (busy) {
      button.disabled = true;
      setStatus("Sending to the game server…");
      return;
    }
    if (state.inFlight) {
      button.disabled = true;
      setStatus("Your last request is still being processed.");
    } else if (combatLeft > 0) {
      button.disabled = true;
      setStatus(`You were in a recorded fight recently. Available in ${formatSeconds(combatLeft)}.`);
    } else if (cooldownLeft > 0) {
      button.disabled = true;
      setStatus(`On cooldown. Available in ${formatSeconds(cooldownLeft)}.`);
    } else {
      button.disabled = false;
      setStatus("You must be online with a live dinosaur.");
    }
    const minutes = Math.round((Number(state.cooldownSeconds) || 0) / 60);
    cooldownNote.textContent = state.supporter
      ? `Supporter cooldown: ${minutes} minutes.`
      : `Cooldown: ${minutes} minutes. Supporters get a shorter cooldown.`;

    if ((combatLeft > 0 || cooldownLeft > 0) && !timer) {
      timer = setInterval(() => {
        if (remaining(state.combatLock) <= 0 && remaining(state.cooldown) <= 0) {
          clearInterval(timer);
          timer = null;
          load();
        } else {
          render();
        }
      }, 1000);
    }
  }

  async function load() {
    try {
      state = await api("/api/self-slay");
    } catch {
      panel.hidden = true;
      return;
    }
    if (!state.steamLinked || !state.enabled) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    render();
  }

  button.addEventListener("click", () => {
    if (button.disabled) return;
    confirmBox.hidden = false;
    button.disabled = true;
  });

  confirmNo.addEventListener("click", () => render());

  confirmYes.addEventListener("click", async () => {
    if (busy) return;
    busy = true;
    render();
    try {
      const result = await api("/api/self-slay", { method: "POST", body: JSON.stringify({ confirm: true }) });
      busy = false;
      state = result.state || state;
      render();
      setStatus(result.request?.message || "Your dinosaur was slain.");
    } catch (error) {
      busy = false;
      await load();
      setStatus(error.message || "Self-slay failed.");
    }
  });

  load();
})();
