"use strict";
// Player market wishlist: up to 10 dinosaurs a player is looking for. The
// market page shows which current listings match.
const { db } = require("../db");
const species = require("../data/species.json");

const MAX_WISHES = 10;

db.exec(`
  CREATE TABLE IF NOT EXISTS market_wishlist (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    steam_id TEXT NOT NULL,
    species TEXT NOT NULL,
    gender TEXT,
    prime_only INTEGER NOT NULL DEFAULT 0,
    mutation TEXT,
    max_price INTEGER,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE INDEX IF NOT EXISTS idx_market_wishlist_steam ON market_wishlist(steam_id);
`);

const fail = (message) => { throw Object.assign(new Error(message), { status: 400 }); };
// "Mutation_Cellular Regeneration" and "cellular regeneration" should meet.
const plain = (value) => String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");

function publicWish(row) {
  return { id: row.id, species: row.species, gender: row.gender, primeOnly: row.prime_only === 1, mutation: row.mutation, maxPrice: row.max_price };
}

function list(steamId) {
  return db.prepare("SELECT * FROM market_wishlist WHERE steam_id = ? ORDER BY id").all(steamId).map(publicWish);
}

function add(steamId, input) {
  const wanted = species.find((entry) => plain(entry.id) === plain(input.species) || plain(entry.name) === plain(input.species));
  if (!wanted) fail("Choose a species from the list.");
  const gender = input.gender ? String(input.gender) : null;
  if (gender && !["Male", "Female"].includes(gender)) fail("Choose male, female or either.");
  const mutation = String(input.mutation || "").trim() || null;
  if (mutation && (mutation.length > 60 || !plain(mutation))) fail("Enter a shorter mutation name.");
  const maxPrice = input.maxPrice === undefined || input.maxPrice === null || input.maxPrice === "" ? null : Number(input.maxPrice);
  if (maxPrice !== null && (!Number.isSafeInteger(maxPrice) || maxPrice < 1 || maxPrice > 100000000)) fail("Enter the highest price as a whole number.");
  if (db.prepare("SELECT COUNT(*) AS n FROM market_wishlist WHERE steam_id = ?").get(steamId).n >= MAX_WISHES) {
    fail(`Your wishlist can hold ${MAX_WISHES} dinosaurs. Remove one first.`);
  }
  const { lastInsertRowid } = db.prepare("INSERT INTO market_wishlist (steam_id, species, gender, prime_only, mutation, max_price) VALUES (?,?,?,?,?,?)")
    .run(steamId, wanted.name, gender, input.primeOnly === true ? 1 : 0, mutation, maxPrice);
  return publicWish(db.prepare("SELECT * FROM market_wishlist WHERE id = ?").get(lastInsertRowid));
}

function remove(steamId, id) {
  return Number(db.prepare("DELETE FROM market_wishlist WHERE id = ? AND steam_id = ?").run(Number(id) || 0, steamId).changes) === 1;
}

function matches(wish, listings) {
  return listings.filter((listing) => plain(listing.species_id) === plain(wish.species)
    && (!wish.gender || listing.gender === wish.gender)
    && (!wish.primeOnly || listing.is_prime)
    && (wish.maxPrice === null || listing.price <= wish.maxPrice)
    && (!wish.mutation || listing.mutations.some((mutation) => plain(mutation).includes(plain(wish.mutation)))));
}

module.exports = { MAX_WISHES, list, add, remove, matches };
