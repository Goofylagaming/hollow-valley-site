"use strict";
// Territory Wars is hidden from the website and the companion app (24 Dec 2026).
// TERRITORY_WARS_VISIBLE=1 shows the pages, links and app tab again (roadmap,
// console, record card and badge are hidden in their own scripts). It only controls what people
// see: the war data, the staff page's direct address and HerbyBot's internal
// endpoints are left alone.
const territoryWarsVisible = (env = process.env) => env.TERRITORY_WARS_VISIBLE === "1";
module.exports = { territoryWarsVisible };
