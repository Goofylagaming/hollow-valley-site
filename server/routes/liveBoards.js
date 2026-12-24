"use strict";
// Public: GET /api/live-boards (homepage + HerbyBot's #live-boards) and
// GET /api/discord-posts (Discord announcements shown on the homepage).
const express = require("express");
const { createService } = require("../services/liveBoards");

function createBoardsRouter({ service = createService() } = {}) {
  const router = express.Router();
  router.get("/", async (_req, res) => {
    res.set("Cache-Control", "public, max-age=30");
    res.json(await service.get());
  });
  return router;
}

function createPostsRouter({ client = require("../services/automationWebsiteClient"), clock = Date.now, cacheMs = 60_000 } = {}) {
  const router = express.Router();
  let cached = null;
  router.get("/", async (_req, res) => {
    if (!cached || clock() - cached.at >= cacheMs) {
      try {
        const data = await client.getDiscordPosts();
        cached = { at: clock(), posts: Array.isArray(data?.posts) ? data.posts : [] };
      } catch (error) {
        console.warn("[discord-posts] unavailable:", error.message);
        cached = { at: clock(), posts: cached?.posts || [] };
      }
    }
    res.set("Cache-Control", "public, max-age=30");
    res.json({ posts: cached.posts });
  });
  return router;
}

module.exports = { createBoardsRouter, createPostsRouter };
