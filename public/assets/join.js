// /join/<code>: personal invite links (#48).
(function () {
  const { api } = window.HDS;
  const $ = (id) => document.getElementById(id);
  const code = (location.pathname.split("/")[2] || localStorage.getItem("hv-invite") || "").toUpperCase();
  const a = (text, href, cls = "btn") => Object.assign(document.createElement("a"), { textContent: text, href, className: cls });

  async function run() {
    const land = await api(`/api/invites/landing/${encodeURIComponent(code)}`);
    if (!land.enabled || !land.valid) { $("join-intro").textContent = "This invite link isn't active, but you're still welcome: Hollow Valley is an Australian The Isle: Evrima server."; return; }
    localStorage.setItem("hv-invite", code);
    const r = land.rules;
    $("join-title").textContent = `${land.inviter} invited you to Hollow Valley.`;
    $("join-intro").textContent = `Sign in with Steam, then play on ${r.activeDays} different days in your first ${r.stayDays}: you get ${r.friendCoins.toLocaleString()} Valley Coin and so does your friend.`;
    let me = null;
    try { me = await api("/api/invites"); } catch { me = null; }
    const actions = $("join-actions");
    if (!me?.steamLinked) {
      actions.append(a("Sign in with Steam", "/auth/steam?returnTo=" + encodeURIComponent(location.pathname)));
    } else if (me.invitedBy) {
      $("join-msg").textContent = `You've already accepted ${me.invitedBy.name}'s invite.`;
    } else {
      try {
        await api("/api/invites/claim", { method: "POST", body: JSON.stringify({ code }) });
        localStorage.removeItem("hv-invite");
        $("join-msg").textContent = "Invite accepted. See you on the island!";
      } catch (e) { $("join-msg").textContent = e.message; }
    }
    if (r.discordUrl) actions.append(" ", a("Join our Discord", r.discordUrl));
    actions.append(" ", a("How to join the server", "/help", "btn ghost"));
  }
  run().catch(() => { $("join-intro").textContent = "This invite couldn't load right now."; });
})();
