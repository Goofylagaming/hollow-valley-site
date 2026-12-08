// /inventory: item inventory (#33), skin rentals (#49) and invite link (#48).
(function () {
  const { api } = window.HDS;
  const $ = (id) => document.getElementById(id);
  const h = (tag, text, attrs = {}) => { const e = document.createElement(tag); if (text != null) e.textContent = text; Object.assign(e, attrs); return e; };
  const n = (v) => Number(v || 0).toLocaleString();
  const when = (iso) => new Date(iso).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  const say = (t) => { $("inv-msg").textContent = t || ""; };
  const list = (items, empty) => {
    if (!items.length) return h("p", empty, { className: "muted" });
    const ul = h("ul"); for (const i of items) ul.append(h("li", i)); return ul;
  };
  const fill = (id, ...nodes) => { $(id).textContent = ""; $(id).append(...nodes); };

  async function inventory() {
    const d = await api("/api/inventory");
    if (!d.enabled) { $("inv-intro").textContent = "Your inventory page opens soon."; return; }
    if (!d.steamLinked) { $("inv-intro").textContent = "Sign in with Steam to see your inventory."; return; }
    $("inv-intro").textContent = "Your coins, crates, skins, stored dinosaurs and body drops, all in one place." + (d.unavailable ? " Some parts couldn't load right now." : "");
    $("inv-body").hidden = false;
    const i = d.items;
    fill("currency", i ? h("p", null) : h("p", "Couldn't load.", { className: "muted" }));
    if (i) {
      $("currency").firstChild.append(h("span", n(i.coins), { className: "big" }), " Valley Coin");
      if (i.points !== null) $("currency").append(h("p", `${n(i.points)} Valley Points`));
      fill("crates", h("p", "Unopened crates"), list((i.crates || []).map((c) => `${c.count} × ${c.family}`), "None."),
        (i.fragments || []).length ? list(i.fragments.map((f) => `${f.quantity} ${f.family} fragments`), "") : "",
        h("p", "Rewards ready to collect"), list((i.rewards || []).map((r) => r.reward?.label || r.reward?.type || "Reward"), "None."),
        h("a", "Open the Arcade", { href: "/arcade" }));
      fill("skins", list((i.skins || []).map((s) => `${s.name} (${s.species}) · ${s.source}`), "No skins yet."),
        h("a", "Skin Studio and store", { href: "/skins" }));
    }
    const st = d.dinoStorage;
    fill("storage", st ? list((st.slots || []).map((s) => `${s.slot}: ${s.species || "Dinosaur"}${s.growth != null ? ` · ${Math.round(Number(s.growth) * 100)}% grown` : ""}${s.isPrime ? " · Prime" : ""}`), "No stored dinosaurs.") : h("p", "Couldn't load.", { className: "muted" }),
      st?.capacity ? h("p", `${(st.slots || []).length} of ${st.capacity} slots used.`, { className: "muted" }) : "", h("a", "My Dinosaurs", { href: "/mydinos" }));
    const b = d.bodyDrop;
    fill("bodydrop", b ? h("p", b.cooldown?.active
      ? (b.cooldown.nextAvailableAt ? `Next body drop ${when(b.cooldown.nextAvailableAt)}.` : "Your last body drop is still being delivered.")
      : "No cooldown: you can use a body drop.") : h("p", "Couldn't load.", { className: "muted" }),
      b?.options?.length ? h("p", `Your dinosaur can drop: ${b.options.map((o) => o.label || o.type || o).join(", ")}.`, { className: "muted" }) : "",
      b?.dietEligibility?.reason ? h("p", b.dietEligibility.reason, { className: "muted" }) : "",
      h("a", "Body drops", { href: "/bodydrop" }));
  }

  async function rentals() {
    const r = await api("/api/skin-rentals").catch(() => null);
    if (!r?.enabled || !r.steamLinked) return;
    $("rentals-panel").hidden = false;
    const box = $("rentals"); box.textContent = "";
    box.append(h("p", `Wear a premium skin for ${r.days} days for ${n(r.price)} Valley Coin. When the time is up it leaves your skins, and a dinosaur already wearing it keeps the colours until you reskin it.`));
    const ul = h("ul");
    for (const s of r.skins || []) {
      const li = h("li", `${s.name} (${s.species}) `);
      if (s.owned) li.append(h("span", "· you own this", { className: "muted" }));
      else if (s.rentedUntil) li.append(h("strong", `· rented until ${when(s.rentedUntil)}`));
      else li.append(h("button", `Rent for ${n(r.price)}`, { className: "primary-button", onclick: async () => {
        if (!confirm(`Rent ${s.name} for ${r.days} days for ${n(r.price)} Valley Coin?`)) return;
        try {
          await api("/api/skin-rentals", { method: "POST", body: JSON.stringify({ skinId: s.skinId, confirm: true, requestId: (crypto.randomUUID?.() || String(Date.now()) + Math.random()).replace(/[^A-Za-z0-9-]/g, "").slice(0, 60) }) });
          say(`${s.name} is yours to wear for ${r.days} days.`);
          await Promise.all([rentals(), inventory()]);
        } catch (e) { say(e.message); }
      } }));
      ul.append(li);
    }
    box.append((r.skins || []).length ? ul : h("p", "No premium skins to rent right now.", { className: "muted" }));
  }

  async function invites() {
    const v = await api("/api/invites").catch(() => null);
    if (!v?.enabled || !v.steamLinked) return;
    $("invites-panel").hidden = false;
    const box = $("invites"); box.textContent = "";
    const url = location.origin + v.link;
    const r = v.rules;
    box.append(h("p", `Share your link. When a new player signs up through it and plays on ${r.activeDays} different days in their first ${r.stayDays}, you get ${n(r.inviterCoins)} Valley Coin and they get ${n(r.friendCoins)}.`),
      h("p", url, { className: "invite-link" }),
      h("button", "Copy link", { className: "primary-button", onclick: () => navigator.clipboard?.writeText(url).then(() => say("Invite link copied.")) }));
    if (v.friends.length) box.append(h("p", "Your invites"), list(v.friends.map((f) => `${f.name}: ${f.status === "pending" ? `${f.activeDays} of ${r.activeDays} days played (until ${when(f.decidesBy)})` : f.status}`), ""));
    if (v.invitedBy) box.append(h("p", `You were invited by ${v.invitedBy.name} (${v.invitedBy.status}, ${v.invitedBy.activeDays} days played).`, { className: "muted" }));
  }

  inventory().catch((e) => { $("inv-intro").textContent = /log ?in|sign in|401/i.test(e?.message || "") ? "Sign in with Steam to see your inventory." : "Your inventory couldn't load right now. Try again in a minute."; });
  rentals(); invites();
})();
