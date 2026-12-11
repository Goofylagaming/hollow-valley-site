"use strict";
// Shown by the app when /companion can't load. Retries by itself every 15 seconds
// and as soon as Windows reports the connection is back.
(function () {
  const api = window.hvOffline;
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const reason = params.get("reason") || "";
  if (reason === "off") {
    $("title").textContent = "The companion is switched off";
    $("text").textContent = "Hollow Valley staff have turned the companion off for now. It will open again once it's back.";
  }
  let seconds = 15;
  function retry() {
    $("retry").disabled = true;
    $("detail").textContent = "Trying again…";
    if (api) api.retry();
  }
  $("retry").addEventListener("click", retry);
  if (api) {
    $("min").addEventListener("click", () => api.window("minimize"));
    $("max").addEventListener("click", () => api.window("maximize"));
    $("close").addEventListener("click", () => api.window("close"));
  }
  window.addEventListener("online", retry);
  setInterval(() => {
    seconds -= 1;
    if (seconds <= 0) { seconds = 15; retry(); return; }
    $("detail").textContent = `Trying again in ${seconds} s${reason && reason !== "off" ? " · " + reason : ""}`;
  }, 1000);
})();
