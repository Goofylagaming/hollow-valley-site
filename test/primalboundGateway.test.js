"use strict";
process.env.DB_PATH = ":memory:";
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createPrimalboundRouter, PRIMALBOUND_HOME } = require("../server/middleware/primalboundGateway");

async function call(app, method, url, init = {}) {
  const server = app.listen(0);
  try {
    return await fetch(`http://127.0.0.1:${server.address().port}${url}`, { method, redirect: "manual", ...init });
  } finally { server.close(); }
}

test("old /primalbound links redirect permanently to primalboundgame.com/web", async () => {
  assert.equal(PRIMALBOUND_HOME, "https://primalboundgame.com/web/");
  const app = express();
  app.use("/primalbound", createPrimalboundRouter());
  for (const url of ["/primalbound", "/primalbound/", "/primalbound/assets/index.js", "/primalbound/?x=1"]) {
    const res = await call(app, "GET", url);
    assert.equal(res.status, 301, url);
    assert.equal(res.headers.get("location"), PRIMALBOUND_HOME, url);
  }
});

test("old account and save writes are refused, never forwarded", async () => {
  const app = express();
  app.use("/primalbound", createPrimalboundRouter());
  const res = await call(app, "POST", "/primalbound/api/cloud-save", {
    headers: { "Content-Type": "application/json", Cookie: "hds.sid=secret" }, body: "{}",
  });
  assert.equal(res.status, 410);
  const body = await res.json();
  assert.equal(body.code, "PRIMALBOUND_MOVED");
  assert.equal(body.location, PRIMALBOUND_HOME);
});

test("the live app mounts the redirect", async () => {
  const { createApp } = require("../server/index");
  const res = await call(createApp(), "GET", "/primalbound/");
  assert.equal(res.status, 301);
  assert.equal(res.headers.get("location"), PRIMALBOUND_HOME);
});
