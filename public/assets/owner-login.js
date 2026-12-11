document.addEventListener("DOMContentLoaded", async () => {
  const message = document.getElementById("owner-message");
  const loginCard = document.getElementById("owner-login-card");
  const setupCard = document.getElementById("owner-setup-card");
  const unavailable = document.getElementById("owner-unavailable");

  try {
    const status = await window.HDS.api("/auth/owner/status");
    setupCard.hidden = !status.canSetUp;
    loginCard.hidden = status.canSetUp || !status.configured;
    unavailable.hidden = status.canSetUp || status.configured;
    document.getElementById("owner-code-field").hidden = !status.twoFactor;
    document.querySelector("#owner-login-form [name=code]").required = Boolean(status.twoFactor);
    if (status.twoFactor) {
      document.getElementById("owner-2fa-state").textContent = "An authenticator app is on. Leave this alone to keep it, add a new one to replace it, or tick remove.";
      document.getElementById("owner-2fa-remove-field").hidden = false;
      document.getElementById("owner-2fa-start").textContent = "Replace the authenticator app";
    }
  } catch {
    message.textContent = "Could not load owner sign-in. Please try again.";
  }

  document.getElementById("owner-login-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector("button");
    button.disabled = true;
    message.textContent = "Signing in…";
    try {
      const result = await window.HDS.api("/auth/owner/login", {
        method: "POST",
        body: JSON.stringify({ email: form.elements.email.value, password: form.elements.password.value, code: form.elements.code.value }),
      });
      location.assign(result.returnTo || "/admin");
    } catch (error) {
      message.textContent = error.message;
      button.disabled = false;
    }
  });

  document.getElementById("owner-2fa-start").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const result = await window.HDS.api("/auth/owner/two-factor/new", { method: "POST", body: "{}" });
      document.getElementById("owner-2fa-secret").textContent = result.secret.replace(/(.{4})/g, "$1 ").trim();
      document.getElementById("owner-2fa-link").href = result.uri;
      document.getElementById("owner-2fa-new").hidden = false;
      document.querySelector("#owner-setup-form [name=totpCode]").required = true;
      message.textContent = "Add the key to your app, then type its 6-digit code and save.";
    } catch (error) {
      message.textContent = error.message;
      button.disabled = false;
    }
  });

  document.getElementById("owner-setup-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    if (form.elements.password.value !== form.elements.confirm.value) {
      message.textContent = "Passwords do not match.";
      return;
    }
    const button = form.querySelector("button");
    button.disabled = true;
    message.textContent = "Saving…";
    try {
      await window.HDS.api("/auth/owner/setup", {
        method: "POST",
        body: JSON.stringify({
          email: form.elements.email.value,
          password: form.elements.password.value,
          totpCode: form.elements.totpCode.value,
          removeTwoFactor: form.elements.removeTwoFactor.checked,
        }),
      });
      form.elements.password.value = "";
      form.elements.confirm.value = "";
      const withCode = Boolean(form.elements.totpCode.value) || (!form.elements.removeTwoFactor.checked && !document.getElementById("owner-2fa-remove-field").hidden);
      message.textContent = withCode
        ? "Owner email login is ready. You'll also need the code from your authenticator app."
        : "Owner email login is ready. You can use it on your phone or iPad.";
      document.getElementById("owner-code-field").hidden = !withCode;
      document.querySelector("#owner-login-form [name=code]").required = withCode;
      setupCard.hidden = true;
      loginCard.hidden = false;
    } catch (error) {
      message.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });
});
