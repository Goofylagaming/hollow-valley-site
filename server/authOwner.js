const express = require("express");
const { randomBytes, scrypt: scryptCallback, timingSafeEqual } = require("node:crypto");
const { promisify } = require("node:util");
const { db } = require("./db");
const totp = require("./services/totp");
const { visitorKey } = require("./middleware/rateLimit");

const router = express.Router();
const scrypt = promisify(scryptCallback);
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;
const STEAM_VERIFICATION_MS = 15 * 60 * 1000;
const failures = new Map();
const WRONG_WITH_CODE = "Email, password or authenticator code is incorrect.";

function ownerSteamId() {
  const id = String(process.env.OWNER_STEAM_ID || "").trim();
  return /^\d{17}$/.test(id) ? id : null;
}

function sameOrigin(req) {
  const origin = req.get("origin");
  return origin === `${req.protocol}://${req.get("host")}`;
}

function keyFor(req) {
  return visitorKey(req);
}

function isBlocked(key) {
  const entry = failures.get(key);
  if (!entry) return false;
  if (entry.until <= Date.now()) {
    failures.delete(key);
    return false;
  }
  return entry.count >= MAX_FAILURES;
}

function recordFailure(key) {
  const entry = failures.get(key);
  failures.set(key, {
    count: entry && entry.until > Date.now() ? entry.count + 1 : 1,
    until: entry && entry.until > Date.now() ? entry.until : Date.now() + WINDOW_MS,
  });
  if (failures.size > 10000) {
    for (const [oldKey, oldEntry] of failures) {
      if (oldEntry.until <= Date.now()) failures.delete(oldKey);
    }
  }
}

function canSetUp(req) {
  const steamId = ownerSteamId();
  return Boolean(
    steamId && req.user?.steam_id === steamId &&
    req.session?.steamVerifiedId === steamId &&
    Date.now() - Number(req.session.steamVerifiedAt) < STEAM_VERIFICATION_MS
  );
}

router.get("/status", (req, res) => {
  const steamId = ownerSteamId();
  const configured = Boolean(steamId && db.prepare("SELECT 1 FROM owner_logins WHERE steam_id = ?").get(steamId));
  const twoFactor = Boolean(steamId && db.prepare("SELECT 1 FROM owner_logins WHERE steam_id = ? AND totp_secret IS NOT NULL").get(steamId));
  return res.json({ configured, canSetUp: canSetUp(req), twoFactor });
});

// Starts adding an authenticator app. The secret lives only in this session
// until /setup confirms it with a working code.
router.post("/two-factor/new", (req, res) => {
  if (!sameOrigin(req)) return res.status(403).json({ error: "Open this page on Hollow Valley to continue." });
  if (!canSetUp(req)) return res.status(403).json({ error: "Sign in with the owner Steam account again to set up or reset email login." });
  const secret = totp.generateSecret();
  req.session.pendingTotpSecret = secret;
  req.session.save((error) => error
    ? res.status(500).json({ error: "Could not save your session." })
    : res.json({ secret, uri: totp.otpauthUri(secret, "owner") }));
});

router.post("/setup", async (req, res) => {
  if (!sameOrigin(req)) return res.status(403).json({ error: "Open this page on Hollow Valley to continue." });
  if (!canSetUp(req)) return res.status(403).json({ error: "Sign in with the owner Steam account again to set up or reset email login." });

  const email = String(req.body?.email || "").trim().toLowerCase();
  const password = req.body?.password;
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: "Enter a valid email address." });
  }
  if (typeof password !== "string" || password.length < 16 || password.length > 256) {
    return res.status(400).json({ error: "Use a password between 16 and 256 characters." });
  }

  // Two-factor choice: confirm a new authenticator, remove it, or keep what is saved.
  const totpCode = String(req.body?.totpCode || "").trim();
  const removeTwoFactor = req.body?.removeTwoFactor === true;
  let totpUpdate = "keep";
  let totpSecret = null;
  if (totpCode) {
    totpSecret = req.session.pendingTotpSecret || null;
    if (!totpSecret || totp.verify(totpSecret, totpCode) === null) {
      return res.status(400).json({ error: "That authenticator code did not match. Check the app and try again." });
    }
    totpUpdate = "set";
  } else if (removeTwoFactor) {
    totpUpdate = "clear";
  }

  const salt = randomBytes(32).toString("hex");
  const hash = (await scrypt(password, salt, 64)).toString("hex");
  const sessionVersion = randomBytes(24).toString("hex");
  try {
    db.prepare(`INSERT INTO owner_logins (steam_id, email, password_salt, password_hash, session_version)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(steam_id) DO UPDATE SET email = excluded.email,
        password_salt = excluded.password_salt, password_hash = excluded.password_hash,
        session_version = excluded.session_version,
        updated_at = datetime('now')`).run(ownerSteamId(), email, salt, hash, sessionVersion);
    if (totpUpdate !== "keep") {
      db.prepare("UPDATE owner_logins SET totp_secret = ?, totp_last_step = 0 WHERE steam_id = ?")
        .run(totpUpdate === "set" ? totpSecret : null, ownerSteamId());
    }
    delete req.session.pendingTotpSecret;
    delete req.session.steamVerifiedAt;
    delete req.session.steamVerifiedId;
    req.session.save((error) => error
      ? res.status(500).json({ error: "Could not save your session." })
      : res.json({ ok: true }));
  } catch (error) {
    console.error("Owner login setup failed:", error);
    return res.status(500).json({ error: "Could not save owner login." });
  }
});

router.post("/login", async (req, res) => {
  if (!sameOrigin(req)) return res.status(403).json({ error: "Open this page on Hollow Valley to continue." });
  const steamId = ownerSteamId();
  if (!steamId) return res.status(503).json({ error: "Owner email login is not configured." });

  const ipKey = `ip:${keyFor(req)}`;
  const email = String(req.body?.email || "").trim().toLowerCase();
  const emailKey = `email:${email}`;
  if (isBlocked(ipKey) || isBlocked(emailKey)) {
    return res.status(429).json({ error: "Too many attempts. Try again in 15 minutes." });
  }
  const password = req.body?.password;
  if (!email || email.length > 254 || typeof password !== "string" || password.length > 256) {
    recordFailure(ipKey);
    return res.status(401).json({ error: "Email or password is incorrect." });
  }

  const saved = db.prepare("SELECT email, password_salt, password_hash, session_version, totp_secret, totp_last_step FROM owner_logins WHERE steam_id = ?").get(steamId);
  const hash = await scrypt(password, saved?.password_salt || "no-owner-login", 64);
  const expected = saved ? Buffer.from(saved.password_hash, "hex") : Buffer.alloc(64);
  const valid = Boolean(saved && email === saved.email && expected.length === hash.length && timingSafeEqual(hash, expected));
  const owner = valid ? db.prepare("SELECT id, is_admin FROM users WHERE steam_id = ?").get(steamId) : null;
  if (!valid || !owner) {
    recordFailure(ipKey);
    recordFailure(emailKey);
    // With an authenticator on, never reveal which of the three parts was wrong.
    return res.status(401).json({ error: saved?.totp_secret ? WRONG_WITH_CODE : "Email or password is incorrect." });
  }

  if (saved.totp_secret) {
    const step = totp.verify(saved.totp_secret, req.body?.code, { afterStep: Number(saved.totp_last_step) || -1 });
    if (step === null) {
      recordFailure(ipKey);
      recordFailure(emailKey);
      return res.status(401).json({ error: WRONG_WITH_CODE });
    }
    db.prepare("UPDATE owner_logins SET totp_last_step = ? WHERE steam_id = ?").run(step, steamId);
  }

  failures.delete(ipKey);
  failures.delete(emailKey);
  // The configured Steam identity is the sole source of owner privileges.
  if (!owner.is_admin) db.prepare("UPDATE users SET is_admin = 1 WHERE id = ?").run(owner.id);
  req.session.regenerate((error) => {
    if (error) return res.status(500).json({ error: "Could not start your session." });
    req.session.userId = owner.id;
    req.session.ownerEmailAuth = true;
    req.session.ownerLoginVersion = saved.session_version;
    req.session.cookie.maxAge = 7 * 24 * 60 * 60 * 1000;
    req.session.save((saveError) => saveError
      ? res.status(500).json({ error: "Could not save your session." })
      : res.json({ ok: true, returnTo: "/admin" }));
  });
});

module.exports = router;
