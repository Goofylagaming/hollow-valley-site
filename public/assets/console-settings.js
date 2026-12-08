// Console: full server settings editor (#40).
(() => {
  const { api, el, when, say } = window.HVConsole;
  const $ = (id) => document.getElementById(id);
  let data = null;
  // Pending changes keyed by section/key/occurrence ("-1:n" for new lines).
  let changes = new Map();
  let added = 0;
  const id = (c) => `${c.section}\n${c.key}\n${c.occurrence === -1 ? "new" + c.n : c.occurrence}`;

  function renderDiff() {
    const rows = [...changes.values()];
    $("diff").replaceChildren(...(rows.length ? rows.map((c) => el("tr", {}, el("td", {}, c.section), el("td", {}, c.key),
      el("td", {}, c.occurrence === -1 ? "(new line)" : c.before), el("td", {}, c.remove ? "(removed)" : c.value)))
      : [el("tr", {}, el("td", { colspan: "4", class: "muted" }, "No changes yet."))]));
  }

  function render() {
    const q = $("filter").value.trim().toLowerCase();
    $("sections").replaceChildren(...data.sections.map((s) => {
      const lines = s.lines.filter((l) => !q || l.key.toLowerCase().includes(q) || l.value.toLowerCase().includes(q) || s.name.toLowerCase().includes(q));
      if (!lines.length) return "";
      return el("div", { class: "panel" }, el("div", { class: "section-name" }, `[${s.name}]`),
        el("table", {}, el("tbody", {}, ...lines.map((l) => {
          const key = { section: s.name, key: l.key, occurrence: l.occurrence };
          const pending = changes.get(id(key));
          const input = el("input", { class: "val", value: pending && !pending.remove ? pending.value : l.value, disabled: l.secret, maxlength: "300" });
          input.addEventListener("change", () => {
            if (input.value === l.value) changes.delete(id(key));
            else changes.set(id(key), { ...key, before: l.value, value: input.value });
            renderDiff(); render();
          });
          const remove = el("button", { class: "ghost", disabled: l.secret, onclick: () => {
            if (pending?.remove) changes.delete(id(key)); else changes.set(id(key), { ...key, before: l.value, remove: true });
            renderDiff(); render();
          } }, pending?.remove ? "Keep" : "Remove");
          return el("tr", { class: pending ? (pending.remove ? "removed" : "changed") : "" },
            el("td", { style: "width:30%" }, l.key, l.occurrence ? el("span", { class: "muted" }, ` #${l.occurrence + 1}`) : ""),
            el("td", {}, l.secret ? el("span", { class: "muted" }, "[hidden: change on the VPS]") : input), el("td", { style: "width:7em" }, remove));
        }))));
    }));
  }

  function renderHistory(list) {
    $("history").replaceChildren(...list.map((h) => el("tr", {},
      el("td", {}, when(h.at)), el("td", {}, h.by),
      el("td", {}, h.kind === "undo" ? `Undo, back to ${h.diff.backup}` : h.diff.map((d) => `${d.key}: ${d.before ?? "(new)"} → ${d.after ?? "(removed)"}`).join("; ")),
      el("td", {}, `${h.state}${h.result ? ": " + h.result : ""}`),
      el("td", {}, h.backup ? el("button", { class: "ghost", onclick: async () => {
        const confirmation = prompt(`Put Game.ini back to ${h.backup}? Type UNDO to confirm.`);
        if (confirmation === null) return;
        try { await api("/api/console/world/settings/undo", { method: "POST", body: { jobId: h.jobId, confirmation } }); say($("history-msg"), "Undo sent to the server.", true); setTimeout(load, 4000); }
        catch (e) { say($("history-msg"), e.message); }
      } }, "Undo") : ""))));
  }

  async function load() {
    data = await api("/api/console/world/settings");
    if (!data.available) {
      $("state").textContent = `The VPS agent hasn't reported Game.ini yet. It needs agent v0.9 (running: ${data.agentVersion || "unknown"}).`;
      data.sections = [];
    } else {
      $("state").textContent = `Read ${when(data.receivedAt)}. ${data.enabled ? "" : "Saving is off until SETTINGS_EDITOR_ENABLED=1 is set on the website."}`;
    }
    const select = $("add-form").elements.section;
    select.replaceChildren(...data.sections.map((s) => el("option", { value: s.name }, s.name)));
    render(); renderDiff(); renderHistory(data.history || []);
  }

  $("filter").addEventListener("input", render);
  $("add-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target.elements;
    const c = { section: f.section.value, key: f.key.value.trim(), occurrence: -1, value: f.value.value, n: added++ };
    changes.set(id(c), c);
    e.target.reset(); renderDiff();
  });
  $("reset").addEventListener("click", () => { changes = new Map(); render(); renderDiff(); });
  $("save").addEventListener("click", async () => {
    const list = [...changes.values()].map(({ section, key, occurrence, value, remove }) => (remove ? { section, key, occurrence, remove: true } : { section, key, occurrence, value }));
    if (!list.length) return say($("msg"), "Nothing to save.");
    try {
      const r = await api("/api/console/world/settings/save", { method: "POST", body: { changes: list, expectHash: data.hash, confirmation: $("confirm").value } });
      say($("msg"), `Sent ${r.diff.length} change(s) to the server. The result shows in History.`, true);
      changes = new Map(); $("confirm").value = "";
      setTimeout(load, 4000);
    } catch (e) { say($("msg"), e.message); }
  });
  load().catch((e) => say($("msg"), e.message));
})();
