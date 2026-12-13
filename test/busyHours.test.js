"use strict";
process.env.DB_PATH = ":memory:";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const client = require("../server/services/automationWebsiteClient");
const router = require("../server/routes/communityActivity");

async function get(app, url) {
  const server = app.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`);
    return { status: res.status, cache: res.headers.get("cache-control"), body: await res.json() };
  } finally { server.close(); }
}

test("busy hours: public, cached, and quiet when automation is down", async (t) => {
  const app = express();
  app.use("/api/community-activity", router);
  router._resetBusyCacheForTest();
  let calls = 0;
  t.mock.method(client, "getBusyHours", async () => { calls += 1; throw new Error("offline"); });
  const down = await get(app, "/api/community-activity/busy-hours");
  assert.deepEqual(down.body, { available: false });
  assert.equal(down.cache, "no-store");

  const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, averagePlayers: hour === 20 ? 9 : 1, peakPlayers: 12, daysSeen: 14 }));
  client.getBusyHours.mock.mockImplementation(async () => { calls += 1; return { timezone: "Australia/Brisbane", days: 14, hours, busiestHour: 20 }; });
  const up = await get(app, "/api/community-activity/busy-hours");
  assert.equal(up.body.available, true);
  assert.equal(up.body.busiestHour, 20);
  assert.match(up.cache, /max-age=600/);
  await get(app, "/api/community-activity/busy-hours");
  assert.equal(calls, 2, "second read comes from the ten-minute cache");
});

test("busy hours: homepage line and status chart are wired, hidden until data", () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  assert.match(read("public/index.html"), /<p class="hv-busy-line" data-hv-busy-line hidden><\/p>/);
  assert.match(read("public/index.html"), /busy-hours\.js\?v=1/);
  assert.match(read("public/status.html"), /data-hv-busy-section hidden/);
  assert.match(read("public/assets/busy-hours.js"), /Brisbane time \(AEST\)/);
});
