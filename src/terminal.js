import { now as clock } from './clock.js';
import { MARKETS, TIMEFRAMES } from './config.js';
import { Market } from './market.js';
import { SignalLog } from './signals.js';
import { activeSessions } from './time.js';

const FLOW_MINUTES = 90;
const round = (v, d) => (v == null || !Number.isFinite(v) ? null : Number(v.toFixed(d)));

/** Runs the four markets and turns their analysis into what the page draws. */
export class Terminal {
  constructor({ store, demo = false, makeFeed = null, markets = MARKETS }) {
    this.demo = demo;
    this.store = store;
    this.markets = markets.map(m => new Market(m, { makeFeed }));
    this.signals = new SignalLog(store);
    this.views = new Map();
  }

  async start() {
    await Promise.all(this.markets.map(m => m.start()));
    this.second = setInterval(() => this.tick(), 1000);
    this.minute = setInterval(() => this.everyMinute(), 60000);
    this.tick();
  }

  stop() {
    clearInterval(this.second);
    clearInterval(this.minute);
    for (const m of this.markets) m.stop();
  }

  tick(now = clock()) {
    for (const m of this.markets) {
      m.sampleBook();
      const view = m.analyse(now);
      if (!view) {
        this.views.delete(m.cfg.id);
        continue;
      }
      this.views.set(m.cfg.id, view);
      const fresh = this.signals.evaluate(m, view, now);
      for (const s of fresh) this.onSignal?.(s);
    }
    this.state = this.buildState(now);
    this.onState?.(this.state);
  }

  async everyMinute() {
    for (const m of this.markets) {
      const view = this.views.get(m.cfg.id);
      if (!view || m.status.state !== 'live') continue;
      try {
        if (!this.demo) await m.refresh();
        await m.refreshOi();
      } catch (err) {
        console.warn(`[${m.cfg.id}] candle refresh failed: ${err.message}`);
      }
      this.store.addMinute(m, view);
      this.signals.resolve(m, clock());
    }
  }

  tile(m, f) {
    const d = m.cfg.decimals + 1;
    const p = f.profile;
    const level = p.total / p.bins;
    const rel = a => Array.from(a, x => Math.round((x / level) * 100));
    const z = f.zone;
    return {
      id: `${m.cfg.id}:${f.tf}`, m: m.cfg.id, tf: f.tf, side: f.side, group: f.group, strength: f.strength, agree: f.agree, n: f.n,
      chg: round(f.chg, 3), vwap: round(f.vwap, d), known: round(f.known, 2),
      zone: z && { lo: round(z.lo, d), hi: round(z.hi, d), side: z.side, status: z.status, dist: round(z.dist, 2), distPct: round(z.distPct, 3), quality: z.quality },
      profile: { lo: round(p.lo, d), hi: round(p.hi, d), buy: rel(p.buy), sell: rel(p.sell), all: rel(p.all), peak: p.peak, low: p.low, high: p.high },
      checks: f.checks.map(c => ({ label: c.label, side: c.side, rank: round(c.rank, 2) })),
    };
  }

  chart(m, min, n = 96) {
    const d = m.cfg.decimals + 1;
    const bars = m.series[min].bars.slice(-n);
    let pv = 0;
    let v = 0;
    return {
      min, t0: bars[0]?.t,
      bars: bars.map(b => [round(b.o, d), round(b.h, d), round(b.l, d), round(b.c, d)]),
      vwap: bars.map(b => {
        pv += ((b.h + b.l + b.c) / 3) * b.v;
        v += b.v;
        return v ? round(pv / v, d) : b.c;
      }),
    };
  }

  buildState(now) {
    const tiles = [];
    const flows = [];
    const markets = this.markets.map(m => {
      const { id, short, name, decimals } = m.cfg;
      const view = this.views.get(id);
      const quiet = m.lastTradeAt ? Math.round((now - m.lastTradeAt) / 1000) : null;
      const base = { id, short, name, decimals, source: m.feed?.label ?? null, status: m.status, quiet };
      if (!view) return { ...base, ready: false };
      const { setup } = view;
      const d = decimals + 1;
      for (const f of view.frames) tiles.push(this.tile(m, f));
      flows.push(m.minuteFlow(FLOW_MINUTES, now));
      const rate = m.rate;
      m.rate = { b: 0, s: 0 };
      const z = setup.zone;
      const p = setup.plan;
      return {
        ...base, ready: true, open: view.open, price: round(m.price, d), chg: round(view.chg, 3), move: round(view.move, 3), rank: round(view.rank, 2),
        dayOpen: round(view.lanes.open, d), adrPct: round((view.lanes.adr ?? 0) * 100, 2), days: view.lanes.past.length,
        today: view.lanes.today.map(x => round(x, 3)), book: round(m.book, 1), rate: { b: Math.round(rate.b), s: Math.round(rate.s) },
        oi: view.oi && { chg: round(view.oi.chg, 2), label: view.oi.label },
        group: setup.side || Math.sign(setup.bias) || Math.sign(view.chg) || 1,
        setup: {
          side: setup.side, bias: round(setup.bias, 3), score: setup.score, state: setup.state, cautions: setup.cautions,
          zone: z && { lo: round(z.lo, d), hi: round(z.hi, d), tf: z.tf, status: z.status, dist: round(z.dist, 2), distPct: round(z.distPct, 3), quality: z.quality, t: z.t },
          plan: p && {
            entry: round(p.entry, d), stop: round(p.stop, d), riskPct: round(p.riskPct, 2), rr1: round(p.rr1, 1), rr2: round(p.rr2, 1),
            t1: { p: round(p.t1.p, d), label: p.t1.label }, t2: { p: round(p.t2.p, d), label: p.t2.label },
          },
        },
        chart: this.chart(m, 15),
      };
    });
    const flow = Array.from({ length: FLOW_MINUTES }, (_, i) => {
      const v = flows.map(f => f[i]).filter(x => x !== null);
      return v.length ? round(v.reduce((s, x) => s + x, 0) / v.length, 3) : null;
    });
    const lanes = [...this.views.values()][0]?.lanes;
    return {
      demo: this.demo, now, sessions: activeSessions(now), dayStart: lanes?.day ?? null, slot: lanes?.slot ?? 0,
      markets, tiles, flow, signals: this.store.recentSignals(), tally: this.store.tally(),
    };
  }

  /** The past-day lanes: they change once a day, so the page asks for them separately. */
  getLanes() {
    return this.markets.map(m => ({
      id: m.cfg.id, day: m.lanes?.day ?? null, past: (this.views.get(m.cfg.id)?.lanes.past ?? []).map(p => p.map(x => round(x, 3))),
    }));
  }

  /** Larger chart for one tile, with every live zone on that timeframe. */
  detail(id, tf) {
    const m = this.markets.find(x => x.cfg.id === id);
    const frame = TIMEFRAMES.find(x => x.id === tf);
    const f = this.views.get(id)?.frames.find(x => x.tf === tf);
    if (!m || !frame || !f) return null;
    const d = m.cfg.decimals + 1;
    return { id, tf, ...this.chart(m, frame.min), zones: f.zones.filter(z => z.dist < 12).map(z => ({ lo: round(z.lo, d), hi: round(z.hi, d), side: z.side, t: z.t, quality: z.quality, notes: z.notes })) };
  }
}
