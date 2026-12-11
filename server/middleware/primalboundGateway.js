"use strict";
/**
 * Primalbound moved off Hollow Valley (11 Dec 2026, owner request). It is
 * played only at https://primalboundgame.com/web/, which serves its own sign-in
 * and cloud saves (same Primalbound accounts). Old /primalbound links redirect
 * there; nothing is proxied and no Hollow Valley cookie ever leaves the site.
 */
const express = require("express");

const PRIMALBOUND_HOME = "https://primalboundgame.com/web/";

function createPrimalboundRouter() {
  const router = express.Router();
  router.use((req, res) => {
    res.set("Cache-Control", "public, max-age=86400");
    if (req.method === "GET" || req.method === "HEAD") return res.redirect(301, PRIMALBOUND_HOME);
    // Old account/save calls from a cached page: never forward them anywhere.
    res.set("Cache-Control", "no-store");
    return res.status(410).json({ error: `Primalbound has moved to ${PRIMALBOUND_HOME}`, code: "PRIMALBOUND_MOVED", location: PRIMALBOUND_HOME });
  });
  return router;
}

module.exports = { createPrimalboundRouter, PRIMALBOUND_HOME };
