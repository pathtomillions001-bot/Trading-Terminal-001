import { ENDPOINTS } from '../config.js';
import { getJson, imbalance, LiveSocket } from './base.js';

const LEVELS = 20;

/** Bybit linear perpetuals. Public market data only: no key, no account. */
export class BybitFeed {
  constructor(symbol, endpoints = ENDPOINTS) {
    this.symbol = symbol;
    this.label = `Bybit ${symbol}`;
    this.rest = endpoints.bybitRest;
    this.ws = endpoints.bybitWs;
    this.book = { b: new Map(), a: new Map() };
    this.bookAt = 0;
  }

  async get(path) {
    const r = await getJson(`${this.rest}${path}`);
    if (r.retCode !== 0) throw new Error(`${this.label}: ${r.retMsg}`);
    return r.result;
  }

  async stats() {
    const [t, days] = await Promise.all([
      this.get(`/v5/market/tickers?category=linear&symbol=${this.symbol}`),
      this.klines(1440, 40),
    ]);
    return { price: Number(t.list[0].lastPrice), turnover: Number(t.list[0].turnover24h), days: days.length };
  }

  /** Candles, oldest first. Bybit candles carry no buy/sell split: b and s are null (unknown). */
  async klines(min, count) {
    let out = [];
    let end = '';
    while (out.length < count) {
      const limit = Math.min(1000, count - out.length);
      const { list } = await this.get(`/v5/market/kline?category=linear&symbol=${this.symbol}&interval=${min === 1440 ? 'D' : min}&limit=${limit}${end}`);
      if (!list.length) break;
      const rows = list.map(k => ({ t: Number(k[0]), o: Number(k[1]), h: Number(k[2]), l: Number(k[3]), c: Number(k[4]), v: Number(k[5]), b: null, s: null })).reverse();
      out = rows.concat(out);
      if (rows.length < limit) break;
      end = `&end=${rows[0].t - 1}`;
    }
    return out;
  }

  async openInterest() {
    const { list } = await this.get(`/v5/market/open-interest?category=linear&symbol=${this.symbol}&intervalTime=1h&limit=25`);
    if (list.length < 2) return null;
    return { now: Number(list[0].openInterest), before: Number(list.at(-1).openInterest) };
  }

  applyBook(type, data) {
    if (type === 'snapshot') this.book = { b: new Map(), a: new Map() };
    for (const side of ['b', 'a']) {
      for (const [p, q] of data[side] || []) {
        if (Number(q) === 0) this.book[side].delete(p);
        else this.book[side].set(p, q);
      }
    }
  }

  connect({ onTrade, onBook, onState }) {
    this.socket = new LiveSocket({
      url: this.ws,
      onState,
      ping: { op: 'ping' },
      onOpen: ws => ws.send(JSON.stringify({ op: 'subscribe', args: [`publicTrade.${this.symbol}`, `orderbook.50.${this.symbol}`] })),
      onMessage: m => {
        if (m.topic?.startsWith('publicTrade')) {
          for (const d of m.data) onTrade({ t: d.T, p: Number(d.p), q: Number(d.v), side: d.S === 'Buy' ? 1 : -1 });
        } else if (m.topic?.startsWith('orderbook')) {
          this.applyBook(m.type, m.data);
          if (Date.now() - this.bookAt < 500) return;
          this.bookAt = Date.now();
          const top = (map, dir) => [...map].sort((x, y) => dir * (x[0] - y[0])).slice(0, LEVELS);
          onBook(imbalance(top(this.book.b, -1), top(this.book.a, 1)));
        }
      },
    });
  }

  close() {
    this.socket?.close();
  }
}
