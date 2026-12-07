const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
process.env.DB_PATH = ":memory:";
const { db } = require("../server/db");
require("../server/services/supporterWebhook");
const rewards = require("../server/services/membershipRewards");
const { activeSupporterTier } = require("../server/services/supporterPerkTier");

const now = Date.parse("2026-11-15T00:00:00Z");
const env = { MEMBERSHIP_REWARDS_ENABLED: "1", SUPPORTER_NAME_COLOURS_ENABLED: "1" };
const SUPPORTER = "76561198038977506";
const LEGEND = "76561198038977507";
const LAPSED = "76561198038977508";

function reset() {
  rewards.ensureSchema();
  for (const name of ["membership_appearance", "supporter_subscriptions", "users"]) db.exec(`DELETE FROM ${name}`);
  const add = (id, steam, tier, status = "active", until = "2026-12-01T00:00:00Z") => {
    db.prepare("INSERT INTO users (id,steam_id,username) VALUES (?,?,?)").run(id, steam, `p${id}`);
    db.prepare("INSERT INTO supporter_subscriptions (user_id,tier,stripe_subscription_id,stripe_status,auto_renew,renews_at) VALUES (?,?,?,?,1,?)")
      .run(id, tier, `sub_${id}`, status, until);
  };
  add(1, SUPPORTER, "supporter");
  add(2, LEGEND, "legend");
  add(3, LAPSED, "legend", "canceled");
}
const user = (id, steam) => ({ id, steam_id: steam, username: `p${id}` });

test("name colours follow the tier and only while switched on", () => {
  reset();
  const summary = rewards.rewardSummary(user(1, SUPPORTER), { env, now });
  const available = summary.appearance.nameColors.filter((c) => c.available).map((c) => c.id);
  assert.deepEqual(available, ["default", "fern", "moss"]);
  assert.throws(() => rewards.updateAppearance(user(1, SUPPORTER), { frameId: "none", badgeVisible: true, nameColorId: "gold" }, { env, now }), { code: "NAME_COLOR_NOT_OWNED" });
  const saved = rewards.updateAppearance(user(1, SUPPORTER), { frameId: "none", badgeVisible: true, nameColorId: "fern" }, { env, now });
  assert.equal(saved.appearance.nameColorId, "fern");
  assert.equal(saved.appearance.nameColor, "#7bd88f");
  // An older page that sends only the frame keeps the colour.
  assert.equal(rewards.updateAppearance(user(1, SUPPORTER), { frameId: "none", badgeVisible: true }, { env, now }).appearance.nameColorId, "fern");
  const legend = rewards.rewardSummary(user(2, LEGEND), { env, now }).appearance.nameColors.filter((c) => c.available).length;
  assert.equal(legend, 7);
  const off = rewards.rewardSummary(user(2, LEGEND), { env: { MEMBERSHIP_REWARDS_ENABLED: "1" }, now }).appearance;
  assert.equal(off.nameColorsEnabled, false);
  assert.deepEqual(off.nameColors.filter((c) => c.available).map((c) => c.id), ["default"]);
});

test("leaderboards show badges and colours only for active members who show their badge", () => {
  reset();
  rewards.updateAppearance(user(1, SUPPORTER), { frameId: "none", badgeVisible: true, nameColorId: "moss" }, { env, now });
  rewards.updateAppearance(user(2, LEGEND), { frameId: "none", badgeVisible: false, nameColorId: "gold" }, { env, now });
  const looks = rewards.publicDisplay([SUPPORTER, LEGEND, LAPSED, "not-a-steam-id"], { env, now });
  assert.deepEqual(Object.keys(looks), [SUPPORTER]);
  assert.deepEqual(looks[SUPPORTER], { badge: "Valley Supporter", nameColor: "#b5e35a" });
  assert.deepEqual(rewards.publicDisplay([SUPPORTER], { env: {}, now }), {});
});

test("the perk tier comes from the verified membership, never the browser", () => {
  reset();
  assert.equal(activeSupporterTier(user(2, LEGEND), now), "legend");
  assert.equal(activeSupporterTier(user(3, LAPSED), now), null);
  assert.equal(activeSupporterTier(user(1, SUPPORTER), Date.parse("2026-12-02T00:00:00Z")), null);
  assert.equal(activeSupporterTier(null, now), null);
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  for (const file of ["server/routes/teleport.js", "server/routes/auctions.js", "server/routes/skins.js"]) {
    const src = read(file);
    assert.match(src, /supporterTier: (staff \? null : )?activeSupporterTier\(req\.user\)/, file);
    assert.doesNotMatch(src, /supporterTier: req\.(body|query)/, file);
  }
  const client = read("server/services/automationWebsiteClient.js");
  assert.match(client, /function tierValue\(supporterTier\) \{\s+return SUPPORTER_TIERS\.has\(supporterTier\)/);
});

test("the leaderboard escapes names and only accepts real hex colours", () => {
  const js = fs.readFileSync(path.join(__dirname, "../public/assets/leaderboard.js"), "utf8");
  assert.match(js, /const SAFE_COLOR = \/\^#\[0-9a-f\]\{6\}\$\/i;/);
  assert.match(js, /escapeHtml\(look\.badge\)/);
  assert.match(fs.readFileSync(path.join(__dirname, "../public/leaderboard.html"), "utf8"), /leaderboard\.js\?v=9/);
});
