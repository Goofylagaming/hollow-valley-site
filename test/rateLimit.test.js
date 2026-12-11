const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createRateLimiter } = require("../server/middleware/rateLimit");

async function withApp(limiter, t) {
  const app = express();
  app.use(limiter);
  app.all(/.*/, (_req, res) => res.json({ ok: true }));
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

test("rate limiter caps reads and writes per visitor per minute", async (t) => {
  let clock = 1_000_000;
  const base = await withApp(createRateLimiter({ reads: 3, writes: 2, mode: "enforce", env: {}, now: () => clock }), t);
  for (let i = 0; i < 3; i += 1) assert.equal((await fetch(`${base}/api/x`)).status, 200);
  const blocked = await fetch(`${base}/api/x`);
  assert.equal(blocked.status, 429);
  assert.equal((await blocked.json()).code, "RATE_LIMITED");
  assert.ok(Number(blocked.headers.get("retry-after")) >= 1);

  // Writes have their own allowance.
  assert.equal((await fetch(`${base}/api/x`, { method: "POST" })).status, 200);
  assert.equal((await fetch(`${base}/api/x`, { method: "POST" })).status, 200);
  assert.equal((await fetch(`${base}/auth/owner/login`, { method: "POST" })).status, 429);

  // Pages, internal feeds and token callers are never limited.
  assert.equal((await fetch(`${base}/map`)).status, 200);
  assert.equal((await fetch(`${base}/api/internal/thing`)).status, 200);
  assert.equal((await fetch(`${base}/api/x`, { headers: { Authorization: "Bearer abc" } })).status, 200);

  clock += 61_000;
  assert.equal((await fetch(`${base}/api/x`)).status, 200);
});

test("log mode (the default) and off mode never block", async (t) => {
  for (const env of [{}, { RATE_LIMIT_MODE: "off" }, { RATE_LIMIT_MODE: "nonsense" }]) {
    const base = await withApp(createRateLimiter({ reads: 1, env }), t);
    for (let i = 0; i < 3; i += 1) assert.equal((await fetch(`${base}/api/x`)).status, 200);
  }
});

test("Cloudflare visitor headers keep visitors apart", async (t) => {
  const base = await withApp(createRateLimiter({ reads: 1, mode: "enforce", env: {} }), t);
  const as = (ip) => fetch(`${base}/api/x`, { headers: { "CF-Connecting-IP": ip } });
  assert.equal((await as("203.0.113.5")).status, 200);
  assert.equal((await as("203.0.113.5")).status, 429);
  assert.equal((await as("198.51.100.7")).status, 200);
  assert.equal((await as("2001:db8::1")).status, 200);
});

test("unknown API paths and dotfile probes are 404, pages still fall back to home", async (t) => {
  process.env.DB_PATH = ":memory:";
  const { createApp } = require("../server/index");
  const server = createApp().listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const api = await fetch(`${base}/api/.env`);
  assert.equal(api.status, 404);
  assert.equal((await api.json()).code, "NOT_FOUND");
  assert.equal((await fetch(`${base}/api/no-such-endpoint`, { method: "POST" })).status, 404);
  assert.equal((await fetch(`${base}/.git/config`)).status, 404);
  assert.equal((await fetch(`${base}/some/page`)).status, 200);
});

test("the retired /hooks/deploy webhook answers 410", async (t) => {
  process.env.DB_PATH = ":memory:";
  const { createApp } = require("../server/index");
  const server = createApp().listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/hooks/deploy`, { method: "POST" });
  assert.equal(response.status, 410);
});
