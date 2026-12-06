(() => {
  "use strict";
  // Valley Points panel on the Wallet page. Hidden unless points are switched on.
  const anchor = document.querySelector(".wallet-earning-grid");
  if (!anchor || !window.HDS) return;
  const { api, escapeHtml: safe } = window.HDS;
  const names = { valley: "Valley", alpha: "Alpha", prime: "Prime", event: "Event" };
  const key = (p) => p + ":" + (crypto.randomUUID ? crypto.randomUUID() : Date.now() + "-" + Math.random().toString(16).slice(2));

  const panel = document.createElement("section");
  panel.id = "valley-points-panel";
  panel.className = "wallet-progress-panel";
  panel.hidden = true;
  anchor.after(panel);
  let busy = false;

  function render(s) {
    if (!s.enabled) { panel.hidden = true; return; }
    panel.hidden = false;
    const crates = Object.entries(s.cratePrices || {}).map(([family, price]) =>
      `<button type="button" class="small-button" data-points="crate" data-family="${safe(family)}">${safe(names[family] || family)} crate · ${Number(price).toLocaleString()} VP</button>`).join("");
    const history = (s.history || []).map((h) =>
      `<div class="activity-row"><span>${safe(h.reason)}</span><b>${h.amount > 0 ? "+" : ""}${Number(h.amount).toLocaleString()} VP</b></div>`).join("");
    panel.innerHTML = `
      <div class="list-heading"><span>VALLEY POINTS</span><small>Earned by playing · can't be bought</small></div>
      <div class="wallet-balance wallet-balance-v2" style="margin:10px 0">
        <small>POINTS BALANCE</small><b id="valley-points-balance">${Number(s.balance || 0).toLocaleString()}</b>
        <span>${s.earning.perHour} per hour online and ${s.earning.perKill} per recorded PvP kill.</span>
      </div>
      <p class="section-intro">Spend points on crates, store skins (in Skin Studio) and teleports to your group (on the Groups page), or convert them to Valley Coin.</p>
      <form id="valley-points-convert" class="actions" style="gap:8px;flex-wrap:wrap;align-items:center">
        <label>Convert <input id="valley-points-amount" type="number" min="1" step="1" style="width:110px"> points</label>
        <button type="submit" class="small-button">Convert to Valley Coin</button>
        <small>1 point = ${s.convert.coinsPerPoint} VC · ${s.convert.remainingToday.toLocaleString()} of ${s.convert.dailyMaxPoints.toLocaleString()} left today · one way only</small>
      </form>
      ${crates ? `<div class="actions" style="gap:8px;flex-wrap:wrap;margin-top:10px">${crates}</div>` : ""}
      ${history ? `<div class="activity-list" style="margin-top:12px">${history}</div>` : ""}
      <p id="valley-points-message" class="section-intro" aria-live="polite"></p>`;
  }

  function say(text) {
    const node = document.getElementById("valley-points-message");
    if (node) node.textContent = text;
  }

  async function load() {
    try { render(await api("/api/points")); } catch { panel.hidden = true; }
  }

  panel.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    const amount = Number(document.getElementById("valley-points-amount").value);
    if (!Number.isSafeInteger(amount) || amount <= 0) return say("Enter a whole number of points.");
    if (!window.confirm(`Convert ${amount.toLocaleString()} Valley Points to Valley Coin? This cannot be reversed.`)) return;
    busy = true;
    try {
      const result = await api("/api/points/convert", { method: "POST", body: JSON.stringify({ points: amount, confirm: true, idempotencyKey: key("convert") }) });
      await load();
      say(`Converted to ${Number(result.coins).toLocaleString()} Valley Coin. Refresh to see your coin balance.`);
    } catch (error) { say(error.message || "Conversion failed."); }
    finally { busy = false; }
  });

  panel.addEventListener("click", async (event) => {
    const button = event.target.closest("[data-points='crate']");
    if (!button || busy) return;
    const family = button.dataset.family;
    if (!window.confirm(`Buy a ${names[family] || family} crate with Valley Points? Open it in the Arcade.`)) return;
    busy = true;
    try {
      await api("/api/points/crate", { method: "POST", body: JSON.stringify({ family, idempotencyKey: key("crate") }) });
      await load();
      say("Crate added. Open it in the Arcade.");
    } catch (error) { say(error.message || "Could not buy that crate."); }
    finally { busy = false; }
  });

  window.HDS.loadMe().then((me) => { if (me?.loggedIn && me.user?.steam_id) load(); }).catch(() => {});
})();
