import { now as clock } from './clock.js';
import { BEST, GROUPS, MARKETS, TIMEFRAMES } from './config.js';
import { Market } from './market.js';
import { SignalLog } from './signals.js';
import { activeSessions } from './time.js';

const FLOW_MINUTES = 90;
const STARTING = 4; // markets that load their history at the same time
const round = (v, d) => (v == null || !Number.isFinite(v) ? null : Number(v.toFixed(d)));

async function inBatches(list, size, fn) {
  const queue = [...list];
  await Promise.all(Array.from({ length: size }, async () => {
    while (queue.length) await fn(queue.shift());
  }));
}

/**
 * Runs all markets. The page shows one view at a time (the best setups, a group, or one market), so
 * the full detail is only built for that; every market always comes along as one short row.
 */
export class Terminal {
  constructor({ store, demo = false, makeFeed = null, markets = MARKETS, mt5 = null, executeSignal = null }) {
    this.demo = demo;
    this.mt5 = mt5;
    this.executeSignal = executeSignal;
    this.store = store;
    this.markets = markets.map(m => new Market(m, { makeFeed }));
    this.signals = new SignalLog(store);
    this.views = new Map();
    this.best = { at: 0, ids: [], from: 0 };
    this.built = new Map();
  }

  async start() {
    this.second = setInterval(() => this.tick(), 1000);
    this.minute = setInterval(() => this.everyMinute(), 60000);
    this.tick();
    await inBatches(this.markets, STARTING, async m => {
      if (!this.stopped) await m.start();
    });
  }

  stop() {
    this.stopped = true;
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
    this.pickBest(now);
    this.built.clear();
    const lanes = this.views.values().next().value?.lanes;
    this.state = {
      demo: this.demo, now, sessions: activeSessions(now), dayStart: lanes?.day ?? null, slot: lanes?.slot ?? 0,
      groups: GROUPS, best: this.best.ids, all: this.markets.map(m => this.row(m)),
      signals: this.store.recentSignals(), tally: this.store.tally(),
      mt5: this.mt5?.summary() ?? null,
    };
    this.onState?.();
  }

  async everyMinute() {
    if (this.busy) return; // a slow exchange must not pile up requests
    this.busy = true;
    await inBatches(this.markets, STARTING, async m => {
      const view = this.views.get(m.cfg.id);
      if (!view || m.status.state !== 'live') return;
      try {
        if (!this.demo) await m.refresh();
        await m.refreshOi();
      } catch (err) {
        console.warn(`[${m.cfg.id}] candle refresh failed: ${err.message}`);
      }
      if (this.stopped) return;
      this.store.addMinute(m, view);
      this.signals.resolve(m, clock());
    });
    this.busy = false;
  }

  /** The strongest setups in open markets. Re-ranked every 30 s so the screen does not flicker. */
  pickBest(now) {
    const value = m => {
      const v = this.views.get(m.cfg.id);
      if (!v) return -1000;
      const near = { IN_ZONE: 20, NEAR: 10, NO_ZONE: -20, MIXED: -40 }[v.setup.state] ?? 0;
      return v.setup.score + near - (v.open && !v.quiet && m.status.state === 'live' ? 0 : 200);
    };
    if (now - this.best.at < BEST.holdMs && this.best.from === this.views.size) return;
    const ranked = this.markets.map(m => ({ id: m.cfg.id, group: m.cfg.group, v: value(m) })).sort((a, b) => b.v - a.v);
    const count = {};
    const first = ranked.filter(r => (count[r.group] = (count[r.group] || 0) + 1) <= BEST.perGroup);
    const rest = ranked.filter(r => !first.includes(r));
    this.best = { at: now, from: this.views.size, ids: [...first, ...rest].slice(0, BEST.size).map(r => r.id) };
  }

  /** One line per market for the overview. */
  row(m) {
    const { id, short, name, group, decimals } = m.cfg;
    const v = this.views.get(id);
    const base = { id, short, name, group, decimals, status: m.status.state, ready: Boolean(v) };
    if (!v) return base;
    return { ...base, open: v.open, price: round(m.price, decimals + 1), chg: round(v.chg, 3), side: v.setup.side, score: v.setup.score, state: v.setup.state, distPct: round(v.setup.zone?.distPct, 2) };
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

  full(m, now) {
    const { id, short, name, decimals } = m.cfg;
    const view = this.views.get(id);
    const base = { id, short, name, decimals, source: m.feed?.label ?? null, status: m.status };
    if (!view) return { ...base, ready: false };
    const { setup } = view;
    const d = decimals + 1;
    const z = setup.zone;
    const p = setup.plan;
    return {
      ...base, ready: true, open: view.open, price: round(m.price, d), chg: round(view.chg, 3), move: round(view.move, 3), rank: round(view.rank, 2),
      dayOpen: round(view.lanes.open, d), adrPct: round((view.lanes.adr ?? 0) * 100, 2), days: view.lanes.past.length,
      today: view.lanes.today.map(x => round(x, 3)), book: round(m.book, 1),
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
  }

  /** Markets a view shows: 'best', a group id or a market id. Anything else means 'best'. */
  members(name) {
    const list = this.markets.filter(m => m.cfg.group === name || m.cfg.id === name);
    if (list.length) return list;
    return this.best.ids.map(id => this.markets.find(m => m.cfg.id === id));
  }

  view(name) {
    if (!this.state) return null;
    if (!this.built.has(name)) {
      const { now } = this.state;
      const members = this.members(name);
      const ready = members.filter(m => this.views.has(m.cfg.id));
      const flows = ready.map(m => m.minuteFlow(FLOW_MINUTES, now));
      this.built.set(name, {
        ...this.state,
        markets: members.map(m => this.full(m, now)),
        tiles: ready.flatMap(m => this.views.get(m.cfg.id).frames.map(f => this.tile(m, f))),
        flow: Array.from({ length: FLOW_MINUTES }, (_, i) => {
          const v = flows.map(f => f[i]).filter(x => x !== null);
          return v.length ? round(v.reduce((s, x) => s + x, 0) / v.length, 3) : null;
        }),
      });
    }
    return this.built.get(name);
  }

  /** The past-day lanes: they change once a day, so the page asks for them separately. */
  getLanes(name) {
    return this.members(name).map(m => ({
      id: m.cfg.id, past: (this.views.get(m.cfg.id)?.lanes.past ?? []).map(p => p.map(x => round(x, 3))),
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
