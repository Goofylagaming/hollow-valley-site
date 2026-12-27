// Creator codes page. A creator can share /codes?code=THEIRCODE to fill the box in.
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const form = $("code-form");
  function say(text, kind = "") { $("code-message").textContent = text; $("code-message").className = kind; }
  async function read(response) {
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "That didn't work. Try again shortly.");
    return data;
  }
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("button");
    button.disabled = true;
    try {
      const result = await read(await fetch("/api/creator-codes/redeem", { method: "POST", credentials: "same-origin",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ code: $("code-input").value }) }));
      say(`Code accepted. ${result.amount.toLocaleString("en-AU")} Valley Coin from ${result.creator} will be in your wallet in about a minute.`, "is-good");
      form.reset();
    } catch (error) { say(error.message, "is-error"); }
    finally { button.disabled = false; }
  });
  (async () => {
    try {
      const { enabled } = await read(await fetch("/api/creator-codes", { credentials: "same-origin", cache: "no-store" }));
      if (!enabled) { say("Creator codes aren't open yet. Check back soon."); return; }
      const me = await read(await fetch("/api/me", { credentials: "same-origin", cache: "no-store" }));
      if (!me.user?.steam_id) { say("Sign in first, then enter your code."); $("code-signin").hidden = false; return; }
      form.hidden = false;
      $("code-input").value = (new URLSearchParams(location.search).get("code") || "").slice(0, 24).toUpperCase();
      say($("code-input").value ? "Press Use code to claim your coins." : "Enter your code below.");
    } catch (error) { say(error.message, "is-error"); }
  })();
})();
