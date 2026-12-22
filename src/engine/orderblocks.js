import { atrAt } from './flow.js';

/**
 * Order blocks: the last opposite candle before a 1–3 candle push that closes beyond the high (low)
 * of the previous seven candles and travels at least 1.8 × the average range. The candle's full range
 * is the zone. Only finished candles are used, and a zone exists only from the candle that confirmed
 * it, so it can never appear and then vanish. Prices keep full precision.
 */
const PUSH = 1.8;
const LOOKBACK = 7;
const MAX_WIDTH_ATR = 2.5;

export function findZones(bars, end) {
  const zones = [];
  for (let i = LOOKBACK; i < end - 1; i++) {
    const c = bars[i];
    if (c.c === c.o) continue;
    const side = c.c < c.o ? 1 : -1; // a down candle can start an up move, and the reverse
    const atr = atrAt(bars, i);
    if (!(atr > 0) || c.h - c.l > atr * MAX_WIDTH_ATR || c.h === c.l) continue;
    let edge = side > 0 ? -Infinity : Infinity;
    for (let k = i - LOOKBACK + 1; k <= i; k++) edge = side > 0 ? Math.max(edge, bars[k].h) : Math.min(edge, bars[k].l);
    let born = -1;
    let push = 0;
    for (let k = i + 1; k <= Math.min(i + 3, end - 1); k++) {
      push = side > 0 ? bars[k].c - c.l : c.h - bars[k].c;
      if ((bars[k].c - edge) * side > 0 && push >= PUSH * atr) {
        born = k;
        break;
      }
    }
    if (born < 0) continue;
    // life after birth: each separate visit is a test, a close beyond the far edge kills it
    let tests = 0;
    let inside = false;
    let alive = true;
    for (let k = born + 1; k < end; k++) {
      const x = bars[k];
      const touching = side > 0 ? x.l <= c.h : x.h >= c.l;
      if (touching && !inside) tests++;
      inside = touching;
      if (side > 0 ? x.c < c.l : x.c > c.h) {
        alive = false;
        break;
      }
    }
    if (!alive) continue;
    const z = { side, lo: c.l, hi: c.h, t: c.t, bornIndex: born, age: end - 1 - born, tests, push: push / atr };
    // overlapping zones on one side are one area: keep the newest
    const twin = zones.findIndex(o => o.side === side && o.lo <= z.hi && o.hi >= z.lo);
    if (twin >= 0) zones.splice(twin, 1);
    zones.push(z);
  }
  return zones;
}

/** Quality 0–100 and where price is now. Penalties are starting rules, to be tested on our markets. */
export function describeZone(z, { price, atr, vwap }) {
  const width = (z.hi - z.lo) / atr;
  const notes = [];
  let quality = 100;
  const hit = (points, note) => {
    quality -= points;
    notes.push(note);
  };
  if (width < 0.5) hit(10, 'thin zone');
  else if (width > 1.5) hit(10, 'wide zone');
  if (z.age >= 60) hit(25, 'old zone');
  else if (z.age >= 30) hit(10, 'ageing zone');
  if (z.push >= 8) hit(35, 'very stretched move');
  else if (z.push >= 5) hit(20, 'stretched move');
  if (z.tests >= 2) hit(15, `tested ${z.tests} times`);
  if (z.thin) hit(20, 'zone formed while the real market was shut');
  if ((price - vwap) * z.side < 0) hit(15, 'against average price');
  const inZone = price >= z.lo && price <= z.hi;
  const gap = z.side > 0 ? price - z.hi : z.lo - price;
  const broken = !inZone && gap < 0; // price is through the far edge right now
  return {
    ...z, quality: Math.max(0, quality), notes, width, broken,
    dist: inZone ? 0 : Math.abs(gap) / atr,
    distPct: inZone ? 0 : (Math.abs(gap) / price) * 100,
    status: inZone ? 'IN' : z.tests ? 'TESTED' : 'FRESH',
  };
}
