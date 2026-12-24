"use strict";
// Territory Wars is hidden from the website and the companion app until it has
// been tested (Goofy, 24 Dec 2026). Set TERRITORY_WARS_VISIBLE=1 to bring it
// back. The TERRITORY_WARS_* switches still decide what runs; this only decides
// what people can see and reach.
function visible(env = process.env) {
  return env.TERRITORY_WARS_VISIBLE === "1";
}

module.exports = { visible };
