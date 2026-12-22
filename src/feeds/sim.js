import { now } from '../clock.js';

/** Made-up market for the demo. Same interface as the real feeds. Prices are NOT real. */
const BASE = {
  EURUSD: { price: 1.0665, vol: 0.0048, size: 9000, tick: 0.00001, seed: 47 },
  GBPUSD: { price: 1.302, vol: 0.0055, size: 7000, tick: 0.00001, seed: 137 },
  USDJPY: { price: 158.4, vol: 0.006, size: 8000, tick: 0.001, seed: 174 },
  XAUUSD: { price: 3656, vol: 0.011, size: 6, tick: 0.01, seed: 11 },
  XAGUSD: { price: 45.2, vol: 0.02, size: 300, tick: 0.001, seed: 248 },
  XPTUSD: { price: 1540, vol: 0.018, size: 9, tick: 0.01, seed: 285 },
  COPPER: { price: 5.12, vol: 0.014, size: 3000, tick: 0.0001, seed: 322 },
  USOIL: { price: 82.8, vol: 0.022, size: 150, tick: 0.01, seed: 359 },
  UKOIL: { price: 86.4, vol: 0.021, size: 150, tick: 0.01, seed: 396 },
  NATGAS: { price: 3.92, vol: 0.035, size: 2500, tick: 0.001, seed: 433 },
  SP500: { price: 724, vol: 0.009, size: 25, tick: 0.01, seed: 470 },
  NASDAQ: { price: 612, vol: 0.013, size: 30, tick: 0.01, seed: 8 },
  BTCUSD: { price: 84500, vol: 0.026, size: 0.8, tick: 0.1, seed: 29 },
  ETHUSD: { price: 2860, vol: 0.034, size: 14, tick: 0.01, seed: 581 },
  SOLUSD: { price: 131, vol: 0.04, size: 260, tick: 0.01, seed: 618 },
  XRPUSD: { price: 1.94, vol: 0.038, size: 18000, tick: 0.0001, seed: 655 },
  BNBUSD: { price: 842, vol: 0.025, size: 30, tick: 0.01, seed: 692 },
  NVDA: { price: 177, vol: 0.024, size: 160, tick: 0.01, seed: 729 },
  TSLA: { price: 402, vol: 0.034, size: 70, tick: 0.01, seed: 766 },
  AAPL: { price: 268, vol: 0.014, size: 80, tick: 0.01, seed: 803 },
  AMZN: { price: 226, vol: 0.018, size: 80, tick: 0.01, seed: 840 },
  META: { price: 604, vol: 0.02, size: 40, tick: 0.01, seed: 877 },
  GOOGL: { price: 298, vol: 0.018, size: 90, tick: 0.01, seed: 914 },
  COIN: { price: 246, vol: 0.042, size: 60, tick: 0.01, seed: 951 },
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

  /** The minutes behind the history are not needed once the candles are made. */
  release() {
    this.minutes = null;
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
