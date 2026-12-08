// Staff applications (#58).
(function () {
  const { api } = window.HDS;
  const $ = (id) => document.getElementById(id);
  const words = { pending: "is waiting for review", accepted: "was accepted. The owner will be in touch on Discord", declined: "wasn't accepted this time", withdrawn: "was withdrawn" };
  function show(me) {
    if (!me.enabled) { $("apply-intro").textContent = "Staff applications are closed right now."; return; }
    if (!me.steamLinked) { $("apply-intro").textContent = "Link your Steam account to apply."; return; }
    $("apply-intro").textContent = "Staff help players, handle reports and keep the Valley fair. Tell us a bit about yourself.";
    const a = me.application;
    $("apply-status-section").hidden = !a;
    if (a) $("apply-status").textContent = `Your application from ${new Date(a.createdAt).toLocaleDateString()} ${words[a.status] || a.status}.`;
    $("apply-withdraw").hidden = a?.status !== "pending";
    $("apply-form-section").hidden = a?.status === "pending";
  }
  const load = () => api("/api/staff-applications/me").then(show).catch((e) => {
    $("apply-intro").textContent = e.status === 401 ? "Sign in with Steam to apply." : "Applications couldn't load right now.";
  });
  $("apply-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const f = event.target.elements;
    try {
      await api("/api/staff-applications", { method: "POST", body: JSON.stringify({
        name: f.name.value, discord: f.discord.value, timezone: f.timezone.value, hoursPerWeek: Number(f.hoursPerWeek.value),
        experience: f.experience.value, why: f.why.value, adult: f.adult.checked,
      }) });
      $("apply-msg").textContent = "Application sent. Thank you!";
      event.target.reset();
      load();
    } catch (error) { $("apply-msg").textContent = error.message; }
  });
  $("apply-withdraw").addEventListener("click", () => api("/api/staff-applications/withdraw", { method: "POST", body: "{}" }).then(load).catch(() => {}));
  load();
})();
