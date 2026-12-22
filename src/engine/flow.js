/**
 * The five flow checks for one market on one timeframe, and a 0–100 strength.
 *
 * Every reading is compared with the same market's own past readings on the same timeframe, never
 * with the other markets: a busy Bitcoin must not make gold look weak.
 */
export const WINDOW = 96;

export function atrAt(bars, end, n = 14) {
  let sum = 0;
  let count = 0;
  for (let i = Math.max(1, end - n); i < end; i++) {
    const pc = bars[i - 1].c;
    sum += Math.max(bars[i].h, pc) - Math.min(bars[i].l, pc);
    count++;
  }
  return count ? sum / count : 0;
}

/** Volume at price: each candle's volume spread evenly over its range. */
export function volumeProfile(bars, from, to, bins = 40) {
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = from; i < to; i++) {
    lo = Math.min(lo, bars[i].l);
    hi = Math.max(hi, bars[i].h);
  }
  if (!(hi > lo)) return null;
  const step = (hi - lo) / bins;
  const buy = new Float64Array(bins);
  const sell = new Float64Array(bins);
  const all = new Float64Array(bins);
  let total = 0;
  for (let i = from; i < to; i++) {
    const x = bars[i];
    if (!(x.v > 0)) continue;
    total += x.v;
    const a = (x.l - lo) / step;
    const z = (x.h - lo) / step;
    const span = z - a;
    const first = Math.min(bins - 1, Math.floor(a));
    const last = Math.min(bins - 1, Math.floor(z));
    for (let k = first; k <= last; k++) {
      const share = span > 1e-9 ? (Math.min(z, k + 1) - Math.max(a, k)) / span : 1;
      if (share <= 0) continue;
      all[k] += x.v * share;
      buy[k] += x.b * share;
      sell[k] += x.s * share;
    }
  }
  if (!(total > 0)) return null;
  let peak = 0;
  for (let k = 1; k < bins; k++) if (all[k] > all[peak]) peak = k;
  // value area: grow from the peak, always taking the busier neighbour, until it holds 70%
  let low = peak;
  let high = peak;
  let held = all[peak];
  while (held < total * 0.7 && (low > 0 || high < bins - 1)) {
    const down = low > 0 ? all[low - 1] : -1;
    const up = high < bins - 1 ? all[high + 1] : -1;
    if (up >= down) held += all[++high];
    else held += all[--low];
  }
  return { lo, hi, step, bins, buy, sell, all, total, peak, low, high, poc: lo + (peak + 0.5) * step };
}

function ema(bars, from, to, n) {
  const k = 2 / (n + 1);
  let e = bars[from].c;
  for (let i = from + 1; i < to; i++) e += (bars[i].c - e) * k;
  return e;
}

/** Raw readings over the `WINDOW` bars before `end`. A reading that cannot be known is null. */
export function measure(bars, end) {
  const from = Math.max(0, end - WINDOW);
  if (end - from < 30) return null;
  const atr = atrAt(bars, end);
  const profile = volumeProfile(bars, from, end);
  if (!profile || !(atr > 0)) return null;
  let pv = 0;
  let v = 0;
  let b = 0;
  let s = 0;
  let rb = 0;
  let rs = 0;
  let rv = 0;
  for (let i = from; i < end; i++) {
    const x = bars[i];
    pv += ((x.h + x.l + x.c) / 3) * x.v;
    v += x.v;
    b += x.b;
    s += x.s;
    if (i >= end - 12) {
      rb += x.b;
      rs += x.s;
      rv += x.v;
    }
  }
  const price = bars[end - 1].c;
  const vwap = pv / v;
  const share = (buy, sell, all) => (all > 0 && buy + sell >= all * 0.3 ? ((buy - sell) / (buy + sell)) * 100 : null);
  return {
    price, atr, vwap, profile,
    chg: (price / bars[from].o - 1) * 100,
    known: (b + s) / v,
    values: {
      vwap: (price - vwap) / atr,
      poc: (price - profile.poc) / atr,
      flow: share(b, s, v),
      recent: share(rb, rs, rv),
      trend: (ema(bars, from, end, 20) - ema(bars, from, end, 50)) / atr,
    },
  };
}

/** Sizes of past readings, for "how unusual is this". One sample every few bars, history only. */
export function pastReadings(bars, end) {
  const out = { vwap: [], poc: [], flow: [], recent: [], trend: [] };
  const step = Math.max(3, Math.floor((end - WINDOW) / 120));
  for (let i = end - step; i > WINDOW; i -= step) {
    const m = measure(bars, i);
    if (!m) continue;
    for (const k in out) if (m.values[k] !== null) out[k].push(Math.abs(m.values[k]));
  }
  for (const k in out) out[k].sort((a, b) => a - b);
  return out;
}

export function percentile(sorted, value) {
  if (sorted.length < 20) return null;
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo / sorted.length;
}

const LABEL = {
  vwap: 'Price vs average (VWAP)',
  poc: 'Price vs busiest level (POC)',
  flow: 'Buyers vs sellers',
  recent: 'Last 12 candles of flow',
  book: 'Order book lean',
  trend: 'Trend',
};
/** Readings smaller than this count for neither side. */
const NEUTRAL = { vwap: 0.15, poc: 0.15, flow: 1, recent: 2, book: 8, trend: 0.1 };

/**
 * @param {object} m measure() result
 * @param {object} past pastReadings() result
 * @param {number|null} book smoothed order-book imbalance in %; null → use the trend instead. The
 *   resting book says nothing about a 1-hour or 4-hour move, so slow timeframes always use trend.
 */
export function score(m, past, book = null, bookPast = []) {
  const keys = ['vwap', 'poc', 'flow', 'recent', book === null ? 'trend' : 'book'];
  const checks = [];
  for (const k of keys) {
    const value = k === 'book' ? book : m.values[k];
    if (value === null || !Number.isFinite(value)) continue;
    const rank = percentile(k === 'book' ? bookPast : past[k], Math.abs(value));
    const side = Math.abs(value) <= NEUTRAL[k] ? 0 : Math.sign(value);
    checks.push({ key: k, label: LABEL[k], value, side, rank: rank ?? 0.5 });
  }
  const up = checks.filter(c => c.side > 0).length;
  const down = checks.filter(c => c.side < 0).length;
  const side = Math.sign(up - down);
  const agree = Math.max(up, down);
  const n = checks.length;
  const conviction = n ? checks.reduce((s, c) => s + (c.side === side && side ? c.rank : 0), 0) / n : 0;
  const strength = side && n >= 3 ? Math.round(40 * (agree / n) + 60 * conviction) : 0;
  return { side: n >= 3 ? side : 0, strength, agree, n, checks };
}
