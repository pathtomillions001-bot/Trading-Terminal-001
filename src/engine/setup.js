/** One trade plan per market, from all its timeframes. Reference levels only: nothing is ordered. */
const ZONE_BONUS = { '5m': 0, '15m': 10, '30m': 12, '1h': 15 };
const MAX_DIST_ATR = 4;
export const CLEAR_BIAS = 0.15;

export function buildSetup({ frames, price, levels, cautions = [] }) {
  let sum = 0;
  let weight = 0;
  for (const f of frames) {
    sum += f.side * (f.strength / 100) * f.weight;
    weight += f.weight;
  }
  const bias = weight ? sum / weight : 0;
  const side = Math.abs(bias) >= CLEAR_BIAS ? Math.sign(bias) : 0;
  const base = { bias, side, score: Math.round(Math.abs(bias) * 70), zone: null, plan: null, cautions: [...cautions], state: 'MIXED' };
  if (!side) return base;

  let best = null;
  for (const f of frames) {
    if (!(f.tf in ZONE_BONUS)) continue;
    for (const z of f.zones) {
      if (z.side !== side || z.broken || z.dist > MAX_DIST_ATR) continue;
      const value = z.quality + ZONE_BONUS[f.tf] - z.dist * 10 + (z.status === 'IN' ? 25 : 0);
      if (!best || value > best.value) best = { value, z, f };
    }
  }
  if (!best) return { ...base, state: 'NO_ZONE' };

  const { z, f } = best;
  const entry = z.status === 'IN' ? price : side > 0 ? z.hi : z.lo;
  const stop = side > 0 ? z.lo - 0.5 * f.atr : z.hi + 0.5 * f.atr;
  const risk = Math.abs(entry - stop);
  const r = p => ((p - entry) * side) / risk;

  const real = levels.filter(l => !l.side || l.side === side);
  for (const g of frames) {
    for (const o of g.zones) {
      if (o.side === -side && !o.broken) real.push({ p: side > 0 ? o.lo : o.hi, label: `${g.tf} ${side > 0 ? 'sell' : 'buy'} zone` });
    }
  }
  const ahead = real.filter(l => r(l.p) > 0).sort((a, b) => r(a.p) - r(b.p));
  const blocked = ahead.find(l => r(l.p) < 1);
  if (blocked) base.cautions.push(`${blocked.label} is close to the entry`);
  const at = (mult, label) => ({ p: entry + side * risk * mult, label });
  const t1 = ahead.find(l => r(l.p) >= 1 && r(l.p) <= 4) || at(1.5, '1.5 × risk');
  const t2 = ahead.find(l => r(l.p) >= r(t1.p) + 0.5 && r(l.p) <= 8) || at(r(t1.p) + 1, `${(r(t1.p) + 1).toFixed(1)} × risk`);

  const near = Math.max(0, 1 - z.dist / MAX_DIST_ATR);
  return {
    ...base,
    cautions: [...z.notes, ...base.cautions],
    score: Math.round(Math.abs(bias) * 70 + 30 * (z.quality / 100) * near),
    state: z.status === 'IN' ? 'IN_ZONE' : z.dist <= 0.5 ? 'NEAR' : 'WAIT',
    zone: { ...z, tf: f.tf },
    plan: { entry, stop, t1, t2, riskPct: (risk / entry) * 100, rr1: r(t1.p), rr2: r(t2.p) },
  };
}
