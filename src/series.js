/**
 * Candles of one interval, built from history and live trades.
 * Bar: { t, o, h, l, c, v, b, s }. b / s = volume whose aggressor was a buyer / seller; v − b − s is
 * volume whose side is unknown (history from an exchange that does not publish it).
 */
export class Series {
  constructor(minutes, max) {
    this.ms = minutes * 60e3;
    this.max = max;
    this.bars = [];
  }

  /** Merge exchange candles (ascending). They replace ours, but never erase a side split we know. */
  merge(incoming) {
    if (!incoming.length) return;
    const map = new Map(this.bars.map(b => [b.t, b]));
    for (const n of incoming) {
      const old = map.get(n.t);
      const bar = { ...n, b: n.b ?? 0, s: n.s ?? 0 };
      if (n.b == null && old) {
        const known = old.b + old.s;
        const fit = known > n.v && known > 0 ? n.v / known : 1;
        bar.b = old.b * fit;
        bar.s = old.s * fit;
      }
      map.set(n.t, bar);
    }
    this.bars = [...map.values()].sort((a, b) => a.t - b.t).slice(-this.max);
  }

  /** @param {{t:number,p:number,q:number,side:1|-1|0}} trade */
  add({ t, p, q, side }) {
    const start = Math.floor(t / this.ms) * this.ms;
    let bar = this.bars[this.bars.length - 1];
    if (!bar || start > bar.t) {
      bar = { t: start, o: p, h: p, l: p, c: p, v: 0, b: 0, s: 0 };
      this.bars.push(bar);
      if (this.bars.length > this.max) this.bars.shift();
    } else if (start < bar.t) {
      return; // a late print for a finished candle; the next exchange refresh covers it
    }
    bar.h = Math.max(bar.h, p);
    bar.l = Math.min(bar.l, p);
    bar.c = p;
    bar.v += q;
    if (side > 0) bar.b += q;
    else if (side < 0) bar.s += q;
  }

  /** How many bars have finished at `now`. */
  closedCount(now) {
    const n = this.bars.length;
    return n && this.bars[n - 1].t + this.ms > now ? n - 1 : n;
  }
}
