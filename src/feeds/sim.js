import { now } from '../clock.js';

/** Made-up market for the demo. Same interface as the real feeds. Prices are NOT real. */
const BASE = {
  XAUUSD: { price: 3656, vol: 0.011, size: 6, tick: 0.01, seed: 11 },
  BTCUSD: { price: 84500, vol: 0.026, size: 0.8, tick: 0.1, seed: 29 },
  EURUSD: { price: 1.0665, vol: 0.0048, size: 9000, tick: 0.00001, seed: 47 },
  NASDAQ: { price: 612, vol: 0.013, size: 30, tick: 0.01, seed: 8 },
};
const MIN = 60e3;

function rng(seed) {
  let s = seed;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class SimFeed {
  constructor(marketId) {
    this.cfg = BASE[marketId];
    this.symbol = marketId;
    this.label = 'Simulated';
    this.rand = rng(this.cfg.seed);
    this.build();
  }

  gauss() {
    return Math.sqrt(-2 * Math.log(this.rand() + 1e-12)) * Math.cos(2 * Math.PI * this.rand());
  }

  build() {
    const n = 33 * 1440;
    const end = Math.floor(now() / MIN) * MIN;
    const { price, vol, size } = this.cfg;
    const sigma = (vol * 0.36) / Math.sqrt(1440); // the short trends below supply the rest of the range
    let p = price;
    let drift = 0;
    let heat = 1;
    const bars = [];
    for (let i = n; i >= 0; i--) {
      const t = end - i * MIN;
      const hour = (t / 3600e3) % 24;
      const session = hour >= 13 && hour < 20 ? 1.45 : hour >= 7 && hour < 13 ? 1.1 : 0.65;
      if (this.rand() < 0.012) drift = this.gauss() * 0.22; // short trends
      if (this.rand() < 0.006) heat = 2.4; // bursts that leave order blocks behind
      heat = 1 + (heat - 1) * 0.93;
      const step = (this.gauss() + drift + 0.0012 * ((price - p) / (price * vol))) * sigma * session * heat;
      const o = p;
      p *= 1 + step;
      const wick = sigma * session * heat * 0.6 * p;
      const v = size * session * heat * (0.5 + this.rand()) * 12;
      const buy = Math.min(0.92, Math.max(0.08, 0.5 + (step / sigma) * 0.13 + (this.rand() - 0.5) * 0.12));
      bars.push({ t, o, c: p, h: Math.max(o, p) + this.rand() * wick, l: Math.min(o, p) - this.rand() * wick, v, b: v * buy, s: v * (1 - buy) });
    }
    this.minutes = bars;
    this.price = p;
  }

  async stats() {
    return { price: this.price, turnover: 1, days: 33 };
  }

  async klines(min, count) {
    const ms = min * MIN;
    const out = [];
    for (const m of this.minutes) {
      const t = Math.floor(m.t / ms) * ms;
      const last = out[out.length - 1];
      if (!last || last.t !== t) out.push({ ...m, t });
      else {
        last.h = Math.max(last.h, m.h);
        last.l = Math.min(last.l, m.l);
        last.c = m.c;
        last.v += m.v;
        last.b += m.b;
        last.s += m.s;
      }
    }
    return out.slice(-count);
  }

  async openInterest() {
    return { now: 1000 * (1 + this.gauss() * 0.02), before: 1000 };
  }

  connect({ onTrade, onBook, onState }) {
    onState(true);
    const { vol, size, tick } = this.cfg;
    const sigma = (vol * 0.5) / Math.sqrt(1440 * 60 * 4);
    let lean = 0;
    let book = 0;
    this.timer = setInterval(() => {
      if (this.rand() < 0.02) lean = this.gauss() * 0.4;
      const t = now();
      const trades = Math.floor(this.rand() * 4);
      for (let i = 0; i < trades; i++) {
        const step = (this.gauss() + lean) * sigma * 1.2;
        this.price *= 1 + step;
        const side = this.rand() < 0.5 + Math.sign(step) * 0.2 ? 1 : -1;
        onTrade({ t, p: Math.round(this.price / tick) * tick, q: size * this.rand() * 0.25, side });
      }
      book = book * 0.96 + (lean * 9 + this.gauss() * 12) * 0.08;
      onBook(Math.max(-90, Math.min(90, book * 3)));
    }, 250);
  }

  close() {
    clearInterval(this.timer);
  }
}
