const test = require("node:test");
const assert = require("node:assert/strict");
const warWindow = require("../server/services/territoryWindow");

const saturdayEvening = Date.parse("2026-11-28T09:30:00.000Z");
const legacy = { TERRITORY_WARS_WINDOW_DAY: "6" };
const defaults = {};

test("the default windows are Friday 7pm to 9pm and Saturday 10am to 6pm Brisbane", () => {
  assert.equal(warWindow.summary(defaults), "Fri 7pm–9pm, Sat 10am–6pm Brisbane");
  // Friday 11 Dec 2026, 7:30pm Brisbane.
  assert.equal(warWindow.isOpen(Date.parse("2026-12-11T09:30:00.000Z"), defaults), true);
  assert.equal(warWindow.isOpen(Date.parse("2026-12-11T11:00:00.000Z"), defaults), false);
  // Saturday 12 Dec 2026: open from 10am, closed at 6pm and for the 7pm event.
  assert.equal(warWindow.isOpen(Date.parse("2026-12-11T23:59:00.000Z"), defaults), false);
  assert.equal(warWindow.isOpen(Date.parse("2026-12-12T00:00:00.000Z"), defaults), true);
  assert.equal(warWindow.isOpen(Date.parse("2026-12-12T07:59:00.000Z"), defaults), true);
  assert.equal(warWindow.isOpen(Date.parse("2026-12-12T08:00:00.000Z"), defaults), false);
  assert.equal(warWindow.isOpen(Date.parse("2026-12-12T09:30:00.000Z"), defaults), false);
  assert.equal(
    warWindow.windowStartContaining(Date.parse("2026-12-12T03:00:00.000Z"), defaults).toISOString(),
    "2026-12-12T00:00:00.000Z"
  );
});

test("the next window after Friday night is Saturday 10am", () => {
  const next = warWindow.nextWindowStart(Date.parse("2026-12-11T09:30:00.000Z"), defaults);
  assert.equal(next.toISOString(), "2026-12-12T00:00:00.000Z");
  const afterSaturday = warWindow.nextWindowStart(Date.parse("2026-12-12T08:00:00.000Z"), defaults);
  assert.equal(afterSaturday.toISOString(), "2026-12-18T09:00:00.000Z");
});

test("weekly seasons end when the Saturday window closes", () => {
  assert.equal(
    warWindow.nextSeasonEnd(Date.parse("2026-12-05T20:50:00.000Z"), defaults).toISOString(),
    "2026-12-12T08:00:00.000Z"
  );
  assert.equal(
    warWindow.nextSeasonEnd(Date.parse("2026-12-12T08:00:00.000Z"), defaults).toISOString(),
    "2026-12-19T08:00:00.000Z"
  );
});

test("a broken window list falls back to the defaults", () => {
  assert.equal(warWindow.summary({ TERRITORY_WARS_WINDOWS: "Saturday night" }), "Fri 7pm–9pm, Sat 10am–6pm Brisbane");
  assert.equal(warWindow.summary({ TERRITORY_WARS_WINDOWS: "3@18:00-20:30" }), "Wed 6pm–8:30pm Brisbane");
});

test("the older single-window settings still work: Saturday 7:30pm is open", () => {
  assert.equal(warWindow.isOpen(saturdayEvening, legacy), true);
  assert.equal(warWindow.isOpen(Date.parse("2026-11-28T08:59:00.000Z"), legacy), false);
  assert.equal(warWindow.isOpen(Date.parse("2026-11-28T11:00:00.000Z"), legacy), false);
});

test("a capture in the older window is protected until the next Saturday 7pm Brisbane", () => {
  const next = warWindow.nextWindowStart(saturdayEvening, legacy);
  assert.equal(next.toISOString(), "2026-12-05T09:00:00.000Z");
});
