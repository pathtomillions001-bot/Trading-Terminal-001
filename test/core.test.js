import assert from 'node:assert/strict';
import test from 'node:test';
import { describeZone, findZones } from '../src/engine/orderblocks.js';
import { buildSetup } from '../src/engine/setup.js';
import { Series } from '../src/series.js';
import { SignalLog } from '../src/signals.js';
import { Store } from '../src/store.js';
import { Market } from '../src/market.js';
import { MARKETS, GROUPS } from '../src/config.js';
import { dayStart, realMarketOpen, tradingDay, usCashOpen } from '../src/time.js';

const bar = (t, o, h, l, c, v = 1) => ({ t, o, h, l, c, v, b: v / 2, s: v / 2 });

test('trading day starts at 17:00 New York in winter and summer', () => {
  assert.equal(dayStart(Date.UTC(2026, 11, 21, 21, 59)), Date.UTC(2026, 11, 20, 22));
  assert.equal(dayStart(Date.UTC(2026, 11, 21, 22, 0)), Date.UTC(2026, 11, 21, 22));
  assert.equal(dayStart(Date.UTC(2026, 6, 1, 12)), Date.UTC(2026, 5, 30, 21));
  assert.equal(dayStart(Date.UTC(2026, 2, 8, 12)), Date.UTC(2026, 2, 7, 22)); // clocks change this night
});

test('weekend and daily break', () => {
  assert.equal(realMarketOpen('fx', Date.UTC(2026, 11, 19, 12)), false);
  assert.equal(realMarketOpen('always', Date.UTC(2026, 11, 19, 12)), true);
  assert.equal(realMarketOpen('metal', Date.UTC(2026, 11, 21, 22, 30)), false);
  assert.equal(realMarketOpen('fx', Date.UTC(2026, 11, 21, 22, 30)), true);
});

test('stock hours: main session only, holidays and early closes', () => {
  const at = (y, m, d, h, min = 0) => Date.UTC(y, m - 1, d, h, min);
  assert.equal(realMarketOpen('stock', at(2026, 12, 22, 14, 29)), false);
  assert.equal(realMarketOpen('stock', at(2026, 12, 22, 14, 30)), true);
  assert.equal(usCashOpen(at(2026, 12, 25, 16)), false); // Christmas
  assert.equal(usCashOpen(at(2026, 12, 24, 17, 59)), true);
  assert.equal(usCashOpen(at(2026, 12, 24, 18)), false); // 13:00 close
  // published NYSE holidays, including ones moved off a weekend
  for (const [m, d] of [[1, 1], [1, 18], [2, 15], [3, 26], [5, 31], [6, 18], [7, 5], [9, 6], [11, 25], [12, 24]]) {
    assert.equal(tradingDay('index', at(2027, m, d, 16)), false, `2027-${m}-${d}`);
  }
  assert.equal(tradingDay('stock', at(2027, 12, 31, 16)), true);
  assert.equal(tradingDay('fx', at(2026, 11, 26, 16)), true); // Thanksgiving: forex trades
  assert.equal(tradingDay('futures', at(2026, 4, 3, 16)), false); // Good Friday
});

test('the market list is consistent', () => {
  assert.equal(new Set(MARKETS.map(m => m.id)).size, MARKETS.length);
  for (const m of MARKETS) {
    assert.ok(GROUPS.some(g => g.id === m.group), m.id);
    assert.ok(m.sources.length && !GROUPS.some(g => g.id === m.id), m.id);
    assert.ok(m.mt5, `${m.id} needs its MT5 broker symbol`);
  }
});

test('after a dropped connection only the missed candles are fetched', async () => {
  const m = new Market(MARKETS[0]);
  const asked = {};
  m.feed = { klines: async (min, n) => { asked[min] = n; return []; } };
  await m.refresh(600e3);
  assert.deepEqual(asked, { 1: 13, 5: 5, 15: 4, 30: 4, 60: 4, 240: 4 });
});

test('exchange candles without a side split keep the split seen live', () => {
  const s = new Series(1, 10);
  s.add({ t: 60000, p: 5, q: 3, side: 1 });
  s.add({ t: 60001, p: 6, q: 1, side: -1 });
  s.merge([{ t: 60000, o: 5, h: 7, l: 5, c: 6, v: 8, b: null, s: null }]);
  assert.deepEqual(s.bars, [{ t: 60000, o: 5, h: 7, l: 5, c: 6, v: 8, b: 3, s: 1 }]);
  s.add({ t: 100, p: 99, q: 1, side: 1 }); // late trade is ignored
  assert.equal(s.bars[0].c, 6);
});

function euroBars() {
  const out = [];
  for (let i = 0; i < 20; i++) out.push(bar(i, 1.0665, 1.0666, 1.0664, i % 2 ? 1.06645 : 1.06655));
  out.push(bar(20, 1.0665, 1.06658, 1.06641, 1.06645)); // last down candle
  out.push(bar(21, 1.06645, 1.0672, 1.06645, 1.06715)); // the push
  return out;
}

test('EURUSD zones keep five decimals', () => {
  const zones = findZones(euroBars(), 22);
  assert.equal(zones.length, 1);
  assert.deepEqual([zones[0].side, zones[0].lo, zones[0].hi], [1, 1.06641, 1.06658]);
});

test('a zone needs its confirming candle and dies on a close through it', () => {
  const b = euroBars();
  assert.equal(findZones(b, 21).length, 0);
  b.push(bar(22, 1.0671, 1.0671, 1.066, 1.0661));
  assert.equal(findZones(b, 23).filter(z => z.side > 0).length, 0);
});

test('plan: stop outside the zone, targets ahead, and today’s low is never a buy target', () => {
  const z = describeZone({ side: 1, lo: 100, hi: 101, age: 1, tests: 0, push: 2, t: 0 }, { price: 102, atr: 1, vwap: 100 });
  const frames = [{ tf: '1h', side: 1, strength: 80, weight: 3, atr: 1, zones: [z] }];
  const s = buildSetup({ frames, price: 102, levels: [{ p: 103, label: "Today's low", side: -1 }, { p: 105, label: 'Yesterday high', side: 0 }] });
  assert.equal(s.state, 'WAIT');
  assert.equal(s.plan.stop, 99.5);
  assert.equal(s.plan.t1.label, 'Yesterday high');
  assert.ok(s.plan.t2.p > s.plan.t1.p);
});

test('disagreeing timeframes give no plan', () => {
  const f = side => ({ tf: '1h', side, strength: 60, weight: 1, atr: 1, zones: [] });
  assert.equal(buildSetup({ frames: [f(1), f(-1)], price: 1, levels: [] }).state, 'MIXED');
});

const T = Date.UTC(2026, 11, 21, 15);
function signalRig() {
  const store = new Store(':memory:');
  const market = { cfg: { id: 'X' }, price: 100, status: { state: 'live' }, series: { 1: { bars: [] } } };
  const setup = { bias: 0.6, side: 1, score: 70, state: 'IN_ZONE', cautions: [], zone: { tf: '1h' }, plan: { entry: 100, stop: 99, t1: { p: 102 }, t2: { p: 103 } } };
  const view = { open: true, setup, frames: [{ min: 5, side: 1, strength: 70 }] };
  return { store, market, view, log: new SignalLog(store) };
}

test('a signal must hold for a minute, then stays quiet', () => {
  const { log, market, view } = signalRig();
  assert.equal(log.evaluate(market, view, T).length, 0);
  assert.equal(log.evaluate(market, view, T + 60e3).length, 1);
  assert.equal(log.evaluate(market, view, T + 120e3).length, 0);
  view.quiet = true; // no recent trades: the price on screen may be old
  assert.equal(log.evaluate(market, view, T + 3600e3).length, 0);
  assert.equal(log.evaluate(market, view, T + 3660e3).length, 0);
});

test('results: stop wins a tie, target counts, a gap in the data is not guessed', () => {
  const cases = [
    [[bar(T, 100, 100, 100, 100), bar(T + 60e3, 100, 102.5, 98.5, 101)], 'STOP'],
    [[bar(T, 100, 100, 98, 100), bar(T + 60e3, 100, 102.5, 99.5, 102)], 'TARGET'], // own minute ignored
    [[bar(T + 48 * 3600e3, 100, 110, 100, 110)], 'EXPIRED'],
    [[bar(T, 100, 100, 100, 100), bar(T + 60e3, 100, 101, 99.5, 100)], 'OPEN'],
  ];
  for (const [bars, want] of cases) {
    const { log, market, view, store } = signalRig();
    log.evaluate(market, view, T - 60e3);
    log.evaluate(market, view, T);
    market.series[1].bars = bars;
    log.resolve(market, T + 120e3);
    assert.equal(store.recentSignals()[0].result, want);
  }
});
