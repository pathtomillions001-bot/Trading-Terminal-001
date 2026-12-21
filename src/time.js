/** Trading-day and session clocks. The trading day rolls at 17:00 New York, as in FX and gold. */
const HOUR = 3600e3;
export const DAY = 24 * HOUR;

const formatters = new Map();
const offsets = new Map();

/** Minutes a time zone is ahead of UTC at `ms` (cached per hour, daylight saving included). */
export function zoneOffsetMin(ms, zone) {
  const hour = Math.floor(ms / HOUR);
  const key = `${zone}${hour}`;
  if (offsets.has(key)) return offsets.get(key);
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
    formatters.set(zone, f);
  }
  const p = Object.fromEntries(f.formatToParts(hour * HOUR).map(x => [x.type, Number(x.value)]));
  const v = Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - hour * HOUR) / 60e3);
  if (offsets.size > 20000) offsets.clear();
  offsets.set(key, v);
  return v;
}

/** Wall clock in a zone: { minute: minute of day, weekday: 0 (Sun) – 6 } */
export function wall(ms, zone) {
  const d = new Date(ms + zoneOffsetMin(ms, zone) * 60e3);
  return { minute: d.getUTCHours() * 60 + d.getUTCMinutes(), weekday: d.getUTCDay() };
}

const NY = 'America/New_York';

/** Start (ms) of the trading day containing `ms`: the last 17:00 New York. */
export function dayStart(ms) {
  const local = ms + zoneOffsetMin(ms, NY) * 60e3;
  let start = Math.floor(local / DAY) * DAY + 17 * HOUR;
  if (start > local) start -= DAY;
  const guess = start - zoneOffsetMin(ms, NY) * 60e3;
  return start - zoneOffsetMin(guess, NY) * 60e3; // the offset may differ across a clock change
}

/** Weekday the trading day starting at `start` belongs to (Sunday 17:00 NY starts Monday). */
export const tradingWeekday = start => wall(start + 12 * HOUR, NY).weekday;

export function realMarketOpen(hours, ms) {
  if (hours === 'always') return true;
  const { minute, weekday } = wall(ms, NY);
  const reopen = hours === 'fx' ? 17 * 60 : 18 * 60;
  if (weekday === 6) return false;
  if (weekday === 0) return minute >= reopen;
  if (weekday === 5) return minute < 17 * 60;
  return hours === 'fx' || minute < 17 * 60 || minute >= 18 * 60;
}

/** Nasdaq's main session, when the QQQ fund itself trades actively. */
export function usCashOpen(ms) {
  const { minute, weekday } = wall(ms, NY);
  return weekday >= 1 && weekday <= 5 && minute >= 570 && minute < 960;
}

export function activeSessions(ms) {
  const out = [];
  const on = (zone, from, to) => {
    const { minute, weekday } = wall(ms, zone);
    return weekday >= 1 && weekday <= 5 && minute >= from * 60 && minute < to * 60;
  };
  if (on('Asia/Tokyo', 9, 18)) out.push('Asia');
  if (on('Europe/London', 8, 17)) out.push('London');
  if (on(NY, 8, 17)) out.push('New York');
  return out;
}
