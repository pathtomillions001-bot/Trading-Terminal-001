import { now as clock } from './clock.js';
import { HISTORY, LANE_DAYS, TIMEFRAMES } from './config.js';
import { describeZone, findZones } from './engine/orderblocks.js';
import { measure, pastReadings, percentile, score, WINDOW } from './engine/flow.js';
import { buildSetup } from './engine/setup.js';
import { DAY, dayStart, realMarketOpen, tradingDay, usCashOpen } from './time.js';
import { Series } from './series.js';
import { pickSource, probeSources } from './feeds/index.js';

const SLOT = 15 * 60e3;
const SLOTS = DAY / SLOT;
const QUIET_MS = 180e3;

/** One market: its feed, candles, order book lean and the analysis drawn on the screen. */
export class Market {
  constructor(cfg, { makeFeed = null } = {}) {
    this.cfg = cfg;
    this.makeFeed = makeFeed;
    this.series = Object.fromEntries(Object.entries(HISTORY).map(([m, n]) => [m, new Series(Number(m), n)]));
    this.reset();
    this.status = { state: 'starting', note: 'Connecting' };
  }

  reset() {
    for (const s of Object.values(this.series)) s.bars = [];
    this.price = null;
    this.lastTradeAt = 0;
    this.book = null;
    this.bookPast = [];
    this.oi = null;
    this.cache = {};
    this.lanes = null;
    this.pastLanes = null;
  }

  async start() {
    this.stopped = false;
    try {
      let feed;
      if (this.makeFeed) feed = this.makeFeed(this.cfg);
      else {
        const probes = await probeSources(this.cfg);
        const best = pickSource(probes);
        if (!best) throw new Error(probes.map(p => p.error || `${p.feed.label}: no trading`).join(' · '));
        feed = best.feed;
      }
      this.reset();
      this.feed = feed;
      await this.refresh(Infinity);
      feed.release?.();
      await this.refreshOi();
      if (this.stopped) return;
      this.downSince = 0;
      feed.connect({
        onTrade: t => this.onTrade(t),
        onBook: v => this.onBook(v),
        onState: (up, reason) => this.onState(up, reason),
      });
    } catch (err) {
      this.status = { state: 'down', note: err.message };
      this.retry(30000);
    }
  }

  retry(ms) {
    if (this.stopped) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => {
      this.feed?.close();
      this.start();
    }, ms);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.feed?.close();
  }

  onState(up, reason) {
    if (up) {
      const gap = this.downSince ? Date.now() - this.downSince : 0;
      this.downSince = 0;
      this.status = { state: 'live', note: '' };
      if (gap > 0) this.refresh(gap).catch(() => {}); // fill what was missed
      return;
    }
    this.downSince ||= Date.now();
    this.status = { state: 'reconnecting', note: reason };
    if (Date.now() - this.downSince > 120000) this.retry(0); // try the other exchange
  }

  onTrade(t) {
    this.price = t.p;
    this.lastTradeAt = clock();
    for (const s of Object.values(this.series)) s.add(t);
  }

  onBook(v) {
    if (v === null) return;
    this.book = this.book === null ? v : this.book + (v - this.book) * 0.05; // about 10 s of smoothing
  }

  /** Candles from the exchange covering the last `gap` ms, plus a few to correct our live-built ones. */
  async refresh(gap = 0) {
    for (const [min, s] of Object.entries(this.series)) {
      s.merge(await this.feed.klines(Number(min), Math.min(HISTORY[min], Math.ceil(gap / s.ms) + 3)));
    }
    this.price ??= this.series[1].bars.at(-1)?.c ?? null;
  }

  async refreshOi() {
    try {
      this.oi = await this.feed.openInterest();
    } catch {
      this.oi = null; // shown as unknown
    }
  }

  /** Every second: remember the book lean so it can be ranked against its own last hour. */
  sampleBook() {
    if (this.book === null) return;
    this.bookPast.push(Math.abs(this.book));
    if (this.bookPast.length > 3600) this.bookPast.shift();
  }

  ready() {
    return this.price !== null && this.series[15].bars.length > WINDOW;
  }

  analyseFrame(tf, now) {
    const s = this.series[tf.min];
    const m = measure(s.bars, s.bars.length);
    if (!m) return null;
    const closed = s.closedCount(now);
    const key = s.bars[closed - 1]?.t;
    let c = this.cache[tf.id];
    if (c?.key !== key) {
      c = this.cache[tf.id] = { key, past: pastReadings(s.bars, closed), zones: findZones(s.bars, closed).map(z => ({ ...z, thin: !this.openDuring(z.t, s.ms) })) };
    }
    const fast = tf.min <= 15;
    if (fast && (!this.sortedBook || this.sortedBook.at !== Math.floor(now / 1000))) {
      this.sortedBook = { at: Math.floor(now / 1000), v: [...this.bookPast].sort((a, b) => a - b) };
    }
    const flow = score(m, c.past, fast ? this.book : null, this.sortedBook?.v || []);
    const zones = c.zones.map(z => describeZone(z, { price: this.price, atr: m.atr, vwap: m.vwap })).filter(z => !z.broken);
    const side = flow.side || Math.sign(m.chg) || 1;
    const zone = zones.filter(z => z.side === side).sort((a, b) => a.dist - b.dist)[0] || null;
    return { tf: tf.id, min: tf.min, weight: tf.weight, ...flow, group: side, atr: m.atr, vwap: m.vwap, chg: m.chg, known: m.known, profile: m.profile, zones, zone };
  }

  /** Was the real market open at any point of a candle? */
  openDuring(t, ms) {
    return [0, 0.25, 0.5, 0.75].some(f => realMarketOpen(this.cfg.hours, t + ms * f)) || realMarketOpen(this.cfg.hours, t + ms - 1);
  }

  /** Today and the last 30 trading days as moves from each day's open, in average daily ranges. */
  buildLanes(now) {
    const today = dayStart(now);
    const { bars } = this.series[15];
    const hi = list => Math.max(...list.map(b => b.h));
    const lo = list => Math.min(...list.map(b => b.l));
    const path = (d, list, adr) => {
      const out = [0];
      for (const b of list) {
        const i = Math.floor((b.t - d) / SLOT) + 1;
        if (i > SLOTS) break;
        while (out.length < i) out.push(out.at(-1)); // no trades: price stood still
        out[i] = (b.c / list[0].o - 1) / adr;
      }
      return out;
    };

    const key = `${today}:${bars[0]?.t}`;
    if (this.pastLanes?.key !== key) {
      const days = new Map();
      for (const b of bars) {
        const d = dayStart(b.t);
        if (!days.has(d)) days.set(d, []);
        days.get(d).push(b);
      }
      // finished days the real market traded on; the first may be cut off, so check its start
      const past = [...days].filter(([d, list]) => d < today && list[0].t <= d + 2 * SLOT && tradingDay(this.cfg.hours, d)).slice(-LANE_DAYS);
      const adr = past.length ? past.reduce((s, [, b]) => s + (hi(b) - lo(b)) / b[0].o, 0) / past.length : null;
      const prev = past.at(-1)?.[1];
      this.pastLanes = {
        key, adr, close: prev?.at(-1).c ?? null, prevHigh: prev ? hi(prev) : null, prevLow: prev ? lo(prev) : null,
        past: adr ? past.map(([d, list]) => path(d, list, adr)) : [],
      };
    }
    const { adr, close, prevHigh, prevLow, past } = this.pastLanes;
    let from = bars.length;
    while (from > 0 && bars[from - 1].t >= today) from--;
    const list = bars.slice(from);
    this.lanes = {
      day: today, slot: Math.floor((now - today) / SLOT), adr, past, prevHigh, prevLow,
      open: list[0]?.o ?? close ?? this.price,
      high: list.length ? hi(list) : null,
      low: list.length ? lo(list) : null,
      today: adr && list.length ? path(today, list, adr) : [0],
    };
    return this.lanes;
  }

  analyse(now = clock()) {
    if (!this.ready()) return null;
    const lanes = this.buildLanes(now);
    const frames = TIMEFRAMES.map(tf => this.analyseFrame(tf, now)).filter(Boolean);
    const open = realMarketOpen(this.cfg.hours, now);
    const cautions = [];
    if (!open) cautions.push('the real market is closed: thin trading');
    else if (this.cfg.hours === 'index' && !usCashOpen(now)) cautions.push('outside US stock hours: thinner trading');
    const quiet = this.lastTradeAt && now - this.lastTradeAt > QUIET_MS;
    if (quiet) cautions.unshift(`no trade for ${Math.round((now - this.lastTradeAt) / 60e3)} minutes`);
    if (lanes.past.length < 10) cautions.push(`only ${lanes.past.length} days of history on this contract`);
    const levels = [
      [lanes.high, "Today's high", 1], [lanes.low, "Today's low", -1], // they move with price, so one way only
      [lanes.prevHigh, 'Yesterday high'], [lanes.prevLow, 'Yesterday low'],
    ].filter(([p]) => p).map(([p, label, side = 0]) => ({ p, label, side }));
    const setup = buildSetup({ frames, price: this.price, levels, cautions });

    const chg = (this.price / lanes.open - 1) * 100;
    const move = lanes.adr ? chg / 100 / lanes.adr : 0;
    lanes.today[Math.min(SLOTS, lanes.slot + 1)] = move;
    const same = lanes.past.map(p => p[Math.min(p.length - 1, lanes.slot + 1)]);
    const rank = percentile(same.map(Math.abs).sort((a, b) => a - b), Math.abs(move));

    let oi = null;
    if (this.oi) {
      const oiChg = (this.oi.now / this.oi.before - 1) * 100;
      const b = this.series[60].bars;
      const up = this.price >= b[Math.max(0, b.length - 25)].c;
      oi = { chg: oiChg, label: oiChg >= 0 ? (up ? 'LONG BUILD-UP' : 'SHORT BUILD-UP') : up ? 'SHORT COVERING' : 'LONG UNWINDING' };
    }
    return { frames, setup, open, quiet: Boolean(quiet), chg, move, rank, oi, lanes };
  }

  /** Net aggressive share of volume per minute, −1…1, for the live-flow strip. */
  minuteFlow(n, now) {
    const end = Math.floor(now / 60e3) * 60e3;
    const by = new Map(this.series[1].bars.slice(-n - 2).map(b => [b.t, b]));
    return Array.from({ length: n }, (_, i) => {
      const b = by.get(end - (n - 1 - i) * 60e3);
      return b && b.b + b.s > 0 ? (b.b - b.s) / (b.b + b.s) : null;
    });
  }
}
