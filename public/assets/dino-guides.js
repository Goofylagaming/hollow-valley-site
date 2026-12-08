// Dino guides (#59).
(function () {
  const { api } = window.HDS;
  const list = document.getElementById("guides-list");
  const intro = document.getElementById("guides-intro");
  api("/api/dino-guides").then((data) => {
    if (!data.enabled) { intro.textContent = "Dino guides are coming soon."; return; }
    const written = data.species.filter((s) => s.guide);
    intro.textContent = written.length
      ? "Guides written by Hollow Valley staff. Reference details come from the site's species data and may differ from the current game."
      : "Staff are writing the first guides now.";
    for (const s of [...written, ...data.species.filter((x) => !x.guide)]) {
      const box = document.createElement("details");
      box.className = "panel";
      const sum = document.createElement("summary");
      sum.textContent = `${s.name}${s.guide ? "" : " (guide coming soon)"}`;
      box.append(sum);
      const ref = document.createElement("p");
      ref.className = "section-intro";
      ref.textContent = `Reference: ${[s.category, s.role, s.social, s.growthTime && "growth " + s.growthTime].filter(Boolean).join(" · ")}`;
      box.append(ref);
      if (s.guide) {
        for (const [key, label] of Object.entries(data.fields)) {
          if (!s.guide[key]) continue;
          const h = document.createElement("h4"); h.textContent = label;
          const p = document.createElement("p"); p.textContent = s.guide[key]; p.style.whiteSpace = "pre-line";
          box.append(h, p);
        }
      }
      list.append(box);
    }
  }).catch(() => { intro.textContent = "Dino guides couldn't load right now."; });
})();
