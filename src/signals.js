/**
 * Signals and what became of them. A signal must hold for a minute before it is logged, then the
 * same one stays quiet for 30 minutes. Every "in zone" signal is followed until its stop or first
 * target trades; if one candle covers both, it counts as the stop.
 */
import { now as clock } from './clock.js';

const HOLD = 60e3;
const COOLDOWN = 30 * 60e3;
const EXPIRE = 24 * 3600e3;
const STRONG = 0.35;

export class SignalLog {
  constructor(store) {
    this.store = store;
    this.pending = new Map();
    this.fired = new Map();
    this.side = new Map();
  }

  evaluate(market, view, now = clock()) {
    const id = market.cfg.id;
    const { setup, frames, open } = view;
    const strong = Math.abs(setup.bias) >= STRONG;
    const fastAgrees = frames.some(f => f.min <= 15 && f.side === setup.side && f.strength >= 50);
    const live = market.status.state === 'live' && open && !view.quiet;
    const last = this.side.get(id);
    const now_ = {
      IN_ZONE: live && strong && fastAgrees && setup.state === 'IN_ZONE',
      NEAR_ZONE: live && strong && setup.state === 'NEAR',
      FLIP: live && strong && Boolean(last) && last === -setup.side,
    };
    const out = [];
    for (const [type, on] of Object.entries(now_)) {
      const key = `${id}:${type}`;
      if (!on) {
        this.pending.delete(key);
        continue;
      }
      if (!this.pending.has(key)) this.pending.set(key, now);
      if (now - this.pending.get(key) < HOLD || now - (this.fired.get(key) || 0) < COOLDOWN) continue;
      this.fired.set(key, now);
      const p = setup.plan;
      const tracked = type === 'IN_ZONE' && p;
      out.push(this.store.addSignal({
        at: now, market: id, type, side: setup.side, price: market.price, score: setup.score, tf: setup.zone?.tf ?? null,
        entry: p?.entry ?? null, stop: p?.stop ?? null, t1: p?.t1.p ?? null, t2: p?.t2.p ?? null,
        notes: setup.cautions.join('; '), result: tracked ? 'OPEN' : null,
      }));
    }
    // the remembered side only moves once a strong side has held long enough to be reported
    if (live && strong && (!last || out.some(s => s.type === 'FLIP'))) this.side.set(id, setup.side);
    return out;
  }

  /** Follow open signals through 1-minute candles, so a restart in between loses nothing (up to a day). */
  resolve(market, now = clock()) {
    const first = market.series[1].bars[0]?.t;
    if (!first) return;
    for (const s of this.store.openSignals(market.cfg.id)) {
      if (first > s.at + 60e3) { // the terminal was off too long: what happened is not known
        this.store.closeSignal(s.id, 'EXPIRED', now);
        continue;
      }
      let result = null;
      let at = null;
      for (const b of market.series[1].bars) {
        if (b.t <= s.at) continue; // the signal's own minute includes prices from before it
        if (b.t > s.at + EXPIRE) break;
        if (s.side > 0 ? b.l <= s.stop : b.h >= s.stop) result = 'STOP';
        else if (s.side > 0 ? b.h >= s.t1 : b.l <= s.t1) result = 'TARGET';
        if (result) {
          at = b.t;
          break;
        }
      }
      if (!result && now - s.at > EXPIRE) [result, at] = ['EXPIRED', now];
      if (result) this.store.closeSignal(s.id, result, at);
    }
  }
}
