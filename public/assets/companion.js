/* Hollow Valley Companion page (#30). Polls one summary every 30 s. */
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const item = (text, href) => {
    const li = document.createElement("li");
    if (href) { const a = document.createElement("a"); a.href = href; a.target = "_blank"; a.rel = "noopener noreferrer"; a.textContent = text; li.append(a); }
    else li.textContent = text;
    return li;
  };
  const when = (iso) => new Date(iso).toLocaleString("en-AU", { timeZone: "Australia/Brisbane", weekday: "short", hour: "numeric", minute: "2-digit" });

  function render(s) {
    const server = s.server || {};
    $("companion-server-state").textContent = !server.known ? "Status unknown" : server.online ? "Online" : "Offline";
    $("companion-server-state").dataset.state = !server.known ? "unknown" : server.online ? "online" : "offline";
    $("companion-server-detail").textContent = server.known && server.online && server.playerCount !== null
      ? `${server.playerCount}${server.maxPlayers ? " / " + server.maxPlayers : ""} players` : "";
    const events = $("companion-event-list");
    events.replaceChildren(...(s.events || []).map((e) => item((e.live ? "Live now · " : when(e.startTime) + " · ") + e.title, e.url)));
    if (!events.children.length) events.append(item("Nothing in the next 24 hours."));
    $("companion-signin").hidden = s.signedIn;
    $("companion-friends").hidden = !s.friends;
    if (s.friends) {
      const list = $("companion-friend-list");
      list.replaceChildren(...s.friends.online.map((name) => item(name)));
      if (!list.children.length) list.append(item(s.friends.total ? "No friends online right now." : "Add friends to see them here."));
      $("companion-friend-requests").textContent = s.friends.incomingRequests ? `${s.friends.incomingRequests} friend request(s) waiting` : "";
    }
    $("companion-updated").textContent = "Updated " + new Date(s.generatedAt).toLocaleTimeString("en-AU", { timeZone: "Australia/Brisbane" });
  }

  async function refresh() {
    try { render(await window.HDS.api("/api/companion/summary", { cache: "no-store" })); }
    catch { $("companion-server-state").textContent = "Companion is unavailable right now."; }
  }
  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 30000);
})();
