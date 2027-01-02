// Marketplace listings and Dino Storage: says which dinosaurs the dino ladder has locked for
// this player, so nobody buys one without knowing it has to stay in storage.
(async () => {
  const header = document.querySelector("main .page-header");
  if (!header) return;
  try {
    const ladder = await window.HDS.api("/api/world/ladder");
    if (!ladder.me?.locked?.length) return;
    const note = document.createElement("p");
    note.className = "section-intro";
    note.setAttribute("role", "note");
    const link = document.createElement("a");
    link.href = "/world";
    link.textContent = "See your progress";
    note.append(`Dino ladder: ${ladder.me.locked.join(", ")} are locked for you. You can own them, but they stay in storage until you unlock their tier. `, link, ".");
    header.append(note);
  } catch { /* The note is extra: the page works without it. */ }
})();
