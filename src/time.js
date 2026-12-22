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

const usHolidays = new Map();

/** New York Stock Exchange holidays for a year, as "month-day" → 'closed' or 'early' (13:00 close). */
function holidays(year) {
  if (usHolidays.has(year)) return usHolidays.get(year);
  const out = new Map();
  const at = (m, d) => new Date(Date.UTC(year, m - 1, d));
  const put = (date, what = 'closed') => {
    const k = `${date.getUTCMonth() + 1}-${date.getUTCDate()}`;
    if (date.getUTCFullYear() === year && !out.has(k)) out.set(k, what);
  };
  const nth = (m, wd, n) => at(m, 1 + ((wd - at(m, 1).getUTCDay() + 7) % 7) + (n - 1) * 7);
  // a Saturday holiday is kept on Friday and a Sunday one on Monday
  const fixed = (m, d) => {
    const wd = at(m, d).getUTCDay();
    put(at(m, d + (wd === 6 ? -1 : wd === 0 ? 1 : 0)));
  };
  if (at(1, 1).getUTCDay() !== 6) fixed(1, 1); // the exchange does not close on 31 December for it
  put(nth(1, 1, 3)); // Martin Luther King
  put(nth(2, 1, 3)); // Presidents
  put(goodFriday(year));
  put(new Date(nth(6, 1, 1) - 7 * DAY)); // Memorial Day, the last Monday of May
  fixed(6, 19);
  fixed(7, 4);
  put(nth(9, 1, 1)); // Labor Day
  put(nth(11, 4, 4)); // Thanksgiving
  fixed(12, 25);
  put(at(7, 3), 'early');
  put(new Date(nth(11, 4, 4).getTime() + DAY), 'early');
  put(at(12, 24), 'early');
  usHolidays.set(year, out);
  return out;
}

function goodFriday(y) {
  const a = y % 19;
  const b = Math.floor(y / 100);
  const c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  return new Date(Date.UTC(y, Math.floor(n / 31) - 1, (n % 31) + 1) - 2 * DAY);
}

/** Holiday status of the trading day containing `ms` (the day that ends at 17:00 New York). */
function holidayOf(ms) {
  const d = new Date(dayStart(ms) + 12 * HOUR + zoneOffsetMin(ms, NY) * 60e3);
  const key = `${d.getUTCMonth() + 1}-${d.getUTCDate()}`;
  return { key, status: holidays(d.getUTCFullYear()).get(key) || null, goodFriday: goodFriday(d.getUTCFullYear()).getTime() === Math.floor(d / DAY) * DAY };
}

/** Did the real market trade on the trading day containing `ms`? */
export function tradingDay(hours, ms) {
  if (hours === 'always') return true;
  const wd = tradingWeekday(dayStart(ms));
  if (wd < 1 || wd > 5) return false;
  const h = holidayOf(ms);
  if (h.key === '12-25' || h.key === '1-1') return false;
  if (hours === 'fx') return true;
  if (h.goodFriday) return false;
  return hours === 'futures' || h.status !== 'closed';
}

export function realMarketOpen(hours, ms) {
  if (hours === 'always') return true;
  if (hours === 'stock') return usCashOpen(ms);
  if (!tradingDay(hours, ms)) return false;
  const { minute, weekday } = wall(ms, NY);
  const reopen = hours === 'fx' ? 17 * 60 : 18 * 60;
  if (weekday === 6) return false;
  if (weekday === 0) return minute >= reopen;
  if (weekday === 5) return minute < 17 * 60;
  return hours === 'fx' || minute < 17 * 60 || minute >= 18 * 60;
}

/** New York's main stock session, holidays and early closes included. */
export function usCashOpen(ms) {
  const { minute, weekday } = wall(ms, NY);
  return weekday >= 1 && weekday <= 5 && minute >= 570 && minute < 960
    && tradingDay('stock', ms) && (minute < 780 || holidayOf(ms).status !== 'early');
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
