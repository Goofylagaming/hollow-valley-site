// Draws the fight before a death. Shared by /death-recaps and the companion.
// Player names go in as text, never as HTML.
window.HVFightRecap = (() => {
  "use strict";
  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }
  function ago(seconds) {
    if (seconds < 5) return "At the end";
    return seconds < 60 ? `${seconds} s before` : `${Math.floor(seconds / 60)} min ${seconds % 60} s before`;
  }
  function who(drop) {
    if (!drop.closest) return "Nobody nearby. Could be a fall, hunger or AI.";
    const { name, species, distanceM } = drop.closest;
    const others = drop.othersNearby ? `, and ${drop.othersNearby} more nearby` : "";
    return `Closest: ${name}${species ? ` (${species})` : ""}, ${distanceM} m${others}`;
  }
  function render(fight) {
    if (!fight?.drops?.length) return null;
    const box = node("details", "hv-fight");
    box.append(node("summary", "", `The fight: ${fight.drops.length} health drop${fight.drops.length === 1 ? "" : "s"}`));
    const list = node("ol", "hv-fight-list");
    for (const drop of fight.drops) {
      const item = node("li");
      const head = node("div", "hv-fight-head");
      head.append(node("span", "", ago(drop.secondsBefore)), node("strong", "", `${drop.from}% → ${drop.to}%`));
      const bar = node("div", "hv-fight-bar");
      bar.setAttribute("aria-hidden", "true");
      const left = node("i", "left"), lost = node("i", "lost");
      left.style.width = `${drop.to}%`;
      lost.style.width = `${Math.max(0, drop.from - drop.to)}%`;
      bar.append(left, lost);
      item.append(head, bar, node("small", "", who(drop)));
      list.append(item);
    }
    box.append(list, node("p", "hv-fight-note", "Estimated from health readings a few seconds apart, not single hits."));
    return box;
  }
  return { render };
})();
