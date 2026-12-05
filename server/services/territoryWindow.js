// War contests run inside weekly windows. Australia/Brisbane is AEST (UTC+10)
// all year; Intl is used so a different TERRITORY_WARS_WINDOW_TZ still works.
//
// TERRITORY_WARS_WINDOWS lists the windows as day@HH:MM-HH:MM, comma separated,
// with 0 = Sunday and 6 = Saturday. For example "5@19:00-21:00,6@10:00-18:00" is
// Friday 7pm to 9pm and Saturday 10am to 6pm, which is the default (Saturday
// night is kept free for server events). When it is unset but any of the older
// TERRITORY_WARS_WINDOW_DAY, TERRITORY_WARS_WINDOW_START or
// TERRITORY_WARS_WINDOW_END is set, those give one window as before.
// Weekly seasons end when the week's last window closes.
// TERRITORY_WARS_PROTECTION_MINUTES (territoryRedesign.js) is the post-capture
// and post-defence lock: unset defaults to 30 minutes, and 0 locks the zone
// until the next window.
const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DEFAULT_WINDOWS = "5@19:00-21:00,6@10:00-18:00";

function parseClock(value, fallback) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || "").trim());
  if (!match) return fallback;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour > 24 || minute > 59 || (hour === 24 && minute !== 0)) return fallback;
  return hour * 60 + minute;
}

function parseWindows(value) {
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const windows = [];
  for (const part of raw.split(",").map((item) => item.trim()).filter(Boolean)) {
    const match = /^([0-6])@(\d{1,2}:\d{2})-(\d{1,2}:\d{2})$/.exec(part);
    if (!match) return null;
    const startMinutes = parseClock(match[2], null);
    const endMinutes = parseClock(match[3], null);
    if (startMinutes === null || endMinutes === null || endMinutes <= startMinutes) return null;
    windows.push({ day: Number(match[1]), startMinutes, endMinutes });
  }
  if (!windows.length) return null;
  return windows.sort((a, b) => (a.day * 1440 + a.startMinutes) - (b.day * 1440 + b.startMinutes));
}

function config(env = process.env) {
  const legacy = ["TERRITORY_WARS_WINDOW_DAY", "TERRITORY_WARS_WINDOW_START", "TERRITORY_WARS_WINDOW_END"]
    .some((name) => String(env[name] ?? "").trim() !== "");
  let windows = parseWindows(env.TERRITORY_WARS_WINDOWS);
  if (!windows && !legacy) windows = parseWindows(DEFAULT_WINDOWS);
  if (!windows) {
    const day = Number(env.TERRITORY_WARS_WINDOW_DAY ?? 6);
    const startMinutes = parseClock(env.TERRITORY_WARS_WINDOW_START, 19 * 60);
    const endMinutes = parseClock(env.TERRITORY_WARS_WINDOW_END, 21 * 60);
    windows = [{
      day: Number.isInteger(day) && day >= 0 && day <= 6 ? day : 6,
      startMinutes,
      endMinutes: endMinutes > startMinutes ? endMinutes : startMinutes + 120,
    }];
  }
  // The season closes with the week's last window (latest day, then latest end).
  const closing = windows.reduce((best, item) => (
    item.day * 1440 + item.endMinutes > best.day * 1440 + best.endMinutes ? item : best
  ));
  return {
    windows,
    // Kept for older callers: the closing window's day and times.
    day: closing.day,
    startMinutes: closing.startMinutes,
    endMinutes: closing.endMinutes,
    closing,
    timeZone: String(env.TERRITORY_WARS_WINDOW_TZ || "Australia/Brisbane").trim() || "Australia/Brisbane",
  };
}

function zonedParts(date, timeZone) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((part) => [part.type, part.value]));
  return {
    weekday: WEEKDAYS[parts.weekday],
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    minutes: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

function utcForZoned(year, month, day, minutes, timeZone) {
  const guess = Date.UTC(year, month - 1, day, 0, minutes) - 10 * 60 * 60 * 1000;
  for (let hour = -36; hour <= 36; hour += 1) {
    const candidate = new Date(guess + hour * 60 * 60 * 1000);
    const parts = zonedParts(candidate, timeZone);
    if (parts.year === year && parts.month === month && parts.day === day && parts.minutes === minutes) {
      return candidate;
    }
  }
  return new Date(guess);
}

function windowAt(nowMs, cfg) {
  const parts = zonedParts(new Date(nowMs), cfg.timeZone);
  const item = cfg.windows.find((window) => window.day === parts.weekday
    && parts.minutes >= window.startMinutes && parts.minutes < window.endMinutes);
  return item ? { item, parts } : null;
}

function isOpen(nowMs = Date.now(), env = process.env) {
  return Boolean(windowAt(nowMs, config(env)));
}

function windowStartContaining(nowMs, env = process.env) {
  const cfg = config(env);
  const hit = windowAt(nowMs, cfg);
  if (!hit) return null;
  return utcForZoned(hit.parts.year, hit.parts.month, hit.parts.day, hit.item.startMinutes, cfg.timeZone);
}

// Walks forward day by day (local noon keeps the probe on the right calendar
// day) and returns the first boundary strictly after nowMs.
function firstBoundaryAfter(nowMs, cfg, pick) {
  const origin = zonedParts(new Date(nowMs), cfg.timeZone);
  for (let offset = 0; offset <= 8; offset += 1) {
    const probe = new Date(Date.UTC(origin.year, origin.month - 1, origin.day + offset, 12, 0, 0));
    const parts = zonedParts(probe, cfg.timeZone);
    const times = pick(parts.weekday)
      .map((minutes) => utcForZoned(parts.year, parts.month, parts.day, minutes, cfg.timeZone))
      .filter((date) => date.getTime() > nowMs)
      .sort((a, b) => a - b);
    if (times.length) return times[0];
  }
  return new Date(nowMs + 7 * 24 * 60 * 60 * 1000);
}

function nextWindowStart(nowMs = Date.now(), env = process.env) {
  const cfg = config(env);
  return firstBoundaryAfter(nowMs, cfg, (weekday) => cfg.windows
    .filter((window) => window.day === weekday)
    .map((window) => window.startMinutes));
}

// Weekly seasons end when the week's last window closes.
function nextSeasonEnd(nowMs = Date.now(), env = process.env) {
  const cfg = config(env);
  return firstBoundaryAfter(nowMs, cfg, (weekday) => (
    weekday === cfg.closing.day ? [cfg.closing.endMinutes] : []
  ));
}

function clockLabel(minutes) {
  const hour = Math.floor(minutes / 60) % 24;
  const minute = minutes % 60;
  const suffix = hour >= 12 ? "pm" : "am";
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  return minute ? `${twelve}:${String(minute).padStart(2, "0")}${suffix}` : `${twelve}${suffix}`;
}

function summary(env = process.env) {
  const cfg = config(env);
  const place = cfg.timeZone === "Australia/Brisbane" ? "Brisbane" : cfg.timeZone;
  const list = cfg.windows
    .map((window) => `${DAY_NAMES[window.day]} ${clockLabel(window.startMinutes)}–${clockLabel(window.endMinutes)}`)
    .join(", ");
  return `${list} ${place}`;
}

function describe(nowMs = Date.now(), env = process.env) {
  const cfg = config(env);
  const open = isOpen(nowMs, env);
  const next = nextWindowStart(nowMs, env);
  const current = windowStartContaining(nowMs, env);
  return {
    open,
    timeZone: cfg.timeZone,
    day: cfg.day,
    windows: cfg.windows,
    summary: summary(env),
    startMinutes: cfg.startMinutes,
    endMinutes: cfg.endMinutes,
    currentStart: current ? current.toISOString() : null,
    nextStart: next.toISOString(),
    label: open ? "War window open" : "Protected until the next war window",
  };
}

module.exports = {
  config,
  zonedParts,
  isOpen,
  windowStartContaining,
  nextWindowStart,
  nextSeasonEnd,
  summary,
  describe,
};
