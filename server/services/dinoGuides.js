"use strict";

// Dino guides (roadmap #59).
//
// One guide per playable species, written by staff with guides.edit in the
// console: diet, growing up, strengths and weaknesses, tips, and common fixes.
// Only published guides are public. The species reference card (role, group
// behaviour, growth time) comes from the site's species data and is labelled as
// reference, the same as on /packs.
//
// Off unless DINO_GUIDES_ENABLED=1.
const { db } = require("../db");

const FIELDS = Object.freeze({
  diet: "Diet",
  growth: "Growing up",
  strengths: "Strengths and weaknesses",
  tips: "Tips",
  fixes: "Common fixes",
});

db.exec(`
  CREATE TABLE IF NOT EXISTS dino_guides (
    species_id TEXT PRIMARY KEY,
    content_json TEXT NOT NULL,
    published INTEGER NOT NULL DEFAULT 0,
    updated_by TEXT NOT NULL,
    updated_at_ms INTEGER NOT NULL
  );
`);

function enabled(env = process.env) { return env.DINO_GUIDES_ENABLED === "1"; }
function reject(message, status = 400) { throw Object.assign(new Error(message), { status }); }

const speciesData = require("../data/species.json");
const playable = new Map(speciesData.filter((s) => s.releasedInEvrima === true).map((s) => [s.id, s]));

function reference(s) {
  return { id: s.id, name: s.name, category: s.category, role: s.role || "", social: s.social || "", growthTime: s.growthTime || "", description: s.description || "" };
}

function clean(content) {
  const out = {};
  for (const key of Object.keys(FIELDS)) {
    const t = String(content?.[key] ?? "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
    if (t.length > 2000) reject(`${FIELDS[key]} must be 2,000 characters or fewer.`);
    out[key] = t;
  }
  return out;
}

function row(id) {
  return db.prepare("SELECT * FROM dino_guides WHERE species_id=?").get(String(id)) || null;
}

function publicList() {
  const rows = new Map(db.prepare("SELECT * FROM dino_guides WHERE published=1").all().map((r) => [r.species_id, r]));
  return [...playable.values()].map((s) => {
    const r = rows.get(s.id);
    return { ...reference(s), guide: r ? JSON.parse(r.content_json) : null, updatedAt: r ? new Date(r.updated_at_ms).toISOString() : null };
  });
}

function staffList() {
  const rows = new Map(db.prepare("SELECT * FROM dino_guides").all().map((r) => [r.species_id, r]));
  return [...playable.values()].map((s) => {
    const r = rows.get(s.id);
    return { ...reference(s), content: r ? JSON.parse(r.content_json) : null, published: r?.published === 1, updatedBy: r?.updated_by || null,
      updatedAt: r ? new Date(r.updated_at_ms).toISOString() : null };
  });
}

function save(speciesId, content, publish, by, { now = Date.now() } = {}) {
  if (!playable.has(String(speciesId))) reject("Unknown species.", 404);
  const body = clean(content);
  const filled = Object.values(body).filter(Boolean).length;
  if (publish && filled < 2) reject("Write at least two sections before publishing.");
  db.prepare(`INSERT INTO dino_guides (species_id, content_json, published, updated_by, updated_at_ms) VALUES (?,?,?,?,?)
    ON CONFLICT(species_id) DO UPDATE SET content_json=excluded.content_json, published=excluded.published, updated_by=excluded.updated_by, updated_at_ms=excluded.updated_at_ms`)
    .run(String(speciesId), JSON.stringify(body), publish ? 1 : 0, String(by), now);
  return staffList().find((s) => s.id === String(speciesId));
}

module.exports = { FIELDS, enabled, publicList, staffList, save };
