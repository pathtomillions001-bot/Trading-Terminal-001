import { ENDPOINTS } from '../config.js';
import { getJson, imbalance, LiveSocket } from './base.js';

const INTERVAL = { 1: '1m', 5: '5m', 15: '15m', 30: '30m', 60: '1h', 240: '4h', 1440: '1d' };

/** Binance USDⓈ-M futures. Public market data only: no key, no account. */
export class BinanceFeed {
  constructor(symbol, endpoints = ENDPOINTS) {
    this.symbol = symbol;
    this.label = `Binance ${symbol}`;
    this.rest = endpoints.binanceRest;
    this.ws = endpoints.binanceWs;
    this.sockets = [];
  }

  async stats() {
    const [t, days] = await Promise.all([
      getJson(`${this.rest}/fapi/v1/ticker/24hr?symbol=${this.symbol}`),
      this.klines(1440, 40),
    ]);
    return { price: Number(t.lastPrice), turnover: Number(t.quoteVolume), days: days.length };
  }

  /** Candles, oldest first. Binance publishes taker-buy volume, so history has a real side split. */
  async klines(min, count) {
    let out = [];
    let end = '';
    while (out.length < count) {
      const limit = Math.min(1500, count - out.length);
      const rows = await getJson(`${this.rest}/fapi/v1/klines?symbol=${this.symbol}&interval=${INTERVAL[min]}&limit=${limit}${end}`);
      if (!rows.length) break;
      out = rows.map(k => {
        const v = Number(k[5]);
        const b = Number(k[9]);
        return { t: k[0], o: Number(k[1]), h: Number(k[2]), l: Number(k[3]), c: Number(k[4]), v, b, s: Math.max(0, v - b) };
      }).concat(out);
      if (rows.length < limit) break;
      end = `&endTime=${rows[0][0] - 1}`;
    }
    return out;
  }

  /** Open contracts now and about 24 hours ago. */
  async openInterest() {
    const rows = await getJson(`${this.rest}/futures/data/openInterestHist?symbol=${this.symbol}&period=1h&limit=25`);
    if (rows.length < 2) return null;
    return { now: Number(rows.at(-1).sumOpenInterest), before: Number(rows[0].sumOpenInterest) };
  }

  connect({ onTrade, onBook, onState }) {
    const s = this.symbol.toLowerCase();
    // trades and depth live on different Binance routes, so they need separate connections
    this.sockets = [
      new LiveSocket({
        url: `${this.ws}/market/ws/${s}@aggTrade`,
        silentMs: 900000, // a quiet market can go minutes without a trade; the book socket shows the line is up
        onState,
        onMessage: m => {
          // m.m: the buyer was the resting order, so the seller was the aggressor
          if (m.e === 'aggTrade') onTrade({ t: m.T, p: Number(m.p), q: Number(m.q), side: m.m ? -1 : 1 });
        },
      }),
      new LiveSocket({
        url: `${this.ws}/public/ws/${s}@depth20@500ms`,
        onMessage: m => m.b && m.a && onBook(imbalance(m.b, m.a)),
      }),
    ];
  }

  close() {
    for (const s of this.sockets) s.close();
  }
}
