'use strict';
// Built-in Gateway landmark catalog for Valley Discovery (roadmap #10).
// Each point is a named Gateway area (the same anchors the website uses to say
// "whereabouts" a player is, server/evrimaMap.js REGIONS). Positions are raw
// Unreal units (centimetres): Lat/Long x 1000. A player discovers a landmark by
// being inside its circle on two consecutive snapshots.
//
// Visit rules for a version must never change once players have receipts
// (registration refuses it). To change points, add a new version and set
// POI_DISCOVERY_CATALOG_VERSION to it.

const DEFAULT_DISCOVERY_VERSION = 'gateway-landmarks-v1';
const RADIUS_METRES = 450;

const REGIONS = [
  { id: 'north', name: 'The North' },
  { id: 'east', name: 'The East' },
  { id: 'central', name: 'Central Valley' },
  { id: 'west', name: 'The West' },
  { id: 'south', name: 'The South' },
];

// [id, name, Lat, Long, region, category]
const LANDMARKS = [
  ['ne-cape', 'NE. Cape', -460, 433, 'north', 'landmark'],
  ['north-plains', 'North Plains', -345, 353, 'north', 'landmark'],
  ['northern-beach', 'Northern Beach', -379, 114, 'north', 'landmark'],
  ['northern-jungle', 'Northern Jungle', -321, 166, 'north', 'landmark'],
  ['port', 'Port', -308, 548, 'north', 'landmark'],
  ['water-access', 'Water Access', -214, 87, 'north', 'landmark'],
  ['east-coast', 'East Coast', -131, 564, 'east', 'landmark'],
  ['eastern-jungle', 'Eastern Jungle', -157, 398, 'east', 'landmark'],
  ['forks-plains', 'Forks Plains', -119, 246, 'east', 'landmark'],
  ['sandbank-bay', 'Sandbank Bay', 74, 399, 'east', 'landmark'],
  ['highland', 'Highland', -127, -80, 'central', 'landmark'],
  ['central-jungle', 'Central Jungle', -49, 71, 'central', 'landmark'],
  ['delta', 'Delta', 33, 177, 'central', 'landmark'],
  ['nw-ridge', 'NW. Ridge', -248, -153, 'west', 'landmark'],
  ['spiky-isle', 'Spiky Isle', -379, -295, 'west', 'landmark'],
  ['west-rail', 'West Rail', -4, -238, 'west', 'landmark'],
  ['rail-beach', 'Rail Beach', 6, -388, 'west', 'landmark'],
  ['west-bay', 'West Bay', 101, -394, 'west', 'landmark'],
  ['delta-bay', 'Delta Bay', 175, 298, 'south', 'landmark'],
  ['shallows', 'Shallows', 270, 225, 'south', 'landmark'],
  ['swamps', 'Swamps', 273, 74, 'south', 'landmark'],
  ['lagoon', 'Lagoon', 334, -87, 'south', 'landmark'],
  ['southern-strait', 'Southern Strait', 238, -211, 'south', 'landmark'],
  ['south-plains', 'South Plains', 250, -302, 'south', 'landmark'],
  ['the-pit', 'The Pit', 329, -394, 'south', 'landmark'],
  ['southern-beach', 'Southern Beach', 397, 130, 'south', 'landmark'],
];

const DEFAULT_DISCOVERY_CATALOG = Object.freeze({
  version: DEFAULT_DISCOVERY_VERSION,
  // Must match the website's Gateway map source and bounds (server/evrimaMap.js)
  // so the Live Map can place discovered markers.
  mapVersion: 'Gateway_v0.21.7',
  bounds: { minX: -607000, maxX: 509000, minY: -505000, maxY: 607000 },
  regions: REGIONS,
  points: LANDMARKS.map(([id, name, lat, long, regionId, category]) => ({
    id, name, category, regionId, enabled: true,
    x: lat * 1000, y: long * 1000, radiusMetres: RADIUS_METRES,
  })),
});

function activeDiscoveryVersion(env = process.env) {
  const configured = String(env.POI_DISCOVERY_CATALOG_VERSION || '').trim();
  return configured || DEFAULT_DISCOVERY_VERSION;
}

module.exports = { DEFAULT_DISCOVERY_VERSION, DEFAULT_DISCOVERY_CATALOG, activeDiscoveryVersion };
