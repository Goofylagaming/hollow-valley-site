"use strict";
// Per-visitor request limits for /api and /auth. Fixed one-minute windows kept
// in memory (one web instance on Render). Limits are well above what the
// busiest page needs (voice polls once a second, live map every 3 s), so only
// scripts hammering the site are slowed down.
//
// RATE_LIMIT_MODE: "log" (default) only writes a [rate-limit] log line when a
// visitor goes over, "enforce" answers 429, "off" does nothing. Start in log
// mode so the logs prove visitors get their own IP behind Render's proxies
// before anyone is blocked. RATE_LIMIT_READS_PER_MIN and
// RATE_LIMIT_WRITES_PER_MIN change the limits.

const WINDOW_MS = 60 * 1000;
const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);
// Machine-to-machine feeds authenticate with tokens and can be chatty.
const EXEMPT_PREFIXES = ["/api/internal/", "/api/stripe/", "/api/presence-feed"];

function positiveInt(value, fallback) {
  const parsed = Number.parseInt(String(value ?? ""), 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

// Render sits behind Cloudflare, so req.ip can be a shared edge address.
// Cloudflare overwrites these headers with the real visitor address.
function visitorKey(req) {
  const header = String(req.get("cf-connecting-ip") || req.get("true-client-ip") || "").trim();
  if (header && header.length <= 64 && /^[0-9a-f.:]+$/i.test(header)) return header;
  return String(req.ip || req.socket?.remoteAddress || "unknown");
}

function createRateLimiter(options = {}) {
  const env = options.env || process.env;
  const rawMode = String(options.mode ?? env.RATE_LIMIT_MODE ?? "log").trim().toLowerCase();
  const mode = ["off", "log", "enforce"].includes(rawMode) ? rawMode : "log";
  const enabled = mode !== "off";
  const limits = {
    read: positiveInt(options.reads ?? env.RATE_LIMIT_READS_PER_MIN, 600),
    write: positiveInt(options.writes ?? env.RATE_LIMIT_WRITES_PER_MIN, 120),
  };
  const now = options.now || Date.now;
  const buckets = new Map();
  let lastSweep = now();

  function sweep(time) {
    if (time - lastSweep < WINDOW_MS) return;
    lastSweep = time;
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= time) buckets.delete(key);
    }
  }

  function rateLimit(req, res, next) {
    if (!enabled) return next();
    const path = req.path || "";
    if (!path.startsWith("/api/") && !path.startsWith("/auth/")) return next();
    if (EXEMPT_PREFIXES.some((prefix) => path.startsWith(prefix))) return next();
    if (/^Bearer\s+\S/i.test(String(req.get("authorization") || ""))) return next();

    const kind = WRITE_METHODS.has(req.method) ? "write" : "read";
    const visitor = visitorKey(req);
    const key = `${kind}:${visitor}`;
    const time = now();
    sweep(time);
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= time) {
      bucket = { count: 0, resetAt: time + WINDOW_MS };
      buckets.set(key, bucket);
    }
    bucket.count += 1;
    const limit = limits[kind];
    res.set("RateLimit-Limit", String(limit));
    res.set("RateLimit-Remaining", String(Math.max(0, limit - bucket.count)));
    if (bucket.count <= limit) return next();

    const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - time) / 1000));
    if (bucket.count === limit + 1) {
      console.warn(`[rate-limit] ${mode === "enforce" ? "blocking" : "would block"} ${kind} over ${limit}/min`
        + ` visitor=${visitor} reqIp=${req.ip} xff="${String(req.get("x-forwarded-for") || "").slice(0, 200)}"`
        + ` ${req.method} ${path}`);
    }
    if (mode !== "enforce") return next();
    res.set("Retry-After", String(retryAfter));
    return res.status(429).json({
      error: "Too many requests. Please wait a moment and try again.",
      code: "RATE_LIMITED",
      retryAfter,
    });
  }

  rateLimit.buckets = buckets;
  rateLimit.limits = limits;
  rateLimit.mode = mode;
  return rateLimit;
}

module.exports = { createRateLimiter, visitorKey };
