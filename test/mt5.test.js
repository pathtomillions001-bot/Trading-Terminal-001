import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { MT5Manager, calcLots, normalizeLot } from '../src/mt5.js';

class FakeBridge {
  constructor() {
    this.calls = [];
    this.positions = [];
    this.info = { bid: 100.1, ask: 100.2, balance: 10000, tickValue: 1, tickSize: 0.01, minLot: 0.01, maxLot: 50, step: 0.01 };
  }

  async call(cmd, args = {}) {
    this.calls.push([cmd, args]);
    if (cmd === 'init') return { login: 42, balance: 10000, company: 'Demo Co', server: 'Demo' };
    if (cmd === 'account') return { login: 42, balance: 10000, company: 'Demo Co', server: 'Demo' };
    if (cmd === 'symbol') return this.info;
    if (cmd === 'positions') return this.positions;
    if (cmd === 'order') return { ticket: 7, price: args.side > 0 ? this.info.ask : this.info.bid };
    if (cmd === 'modify') return { ticket: args.ticket, sl: args.sl, tp: args.tp };
    if (cmd === 'close') return { closed: this.positions.length };
    throw new Error(`unexpected ${cmd}`);
  }

  orders() { return this.calls.filter(c => c[0] === 'order'); }
}

const tmpManager = opts => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mt5-'));
  return new MT5Manager({ file: path.join(dir, 's.json'), tradesFile: path.join(dir, 't.json'), ...opts });
};

const signal = (over = {}) => ({
  id: 1, market: 'XAUUSD', type: 'IN_ZONE', side: 1, price: 100, score: 80, entry: 100, stop: 99, t1: 102, t2: 104, ...over,
});

test('lot sizing: risk percent, step rounding down, broker limits', () => {
  // risk $100 of $10,000, $1.15 per lot per… tick size .01 tick value 1 → $115 per lot over 1.15 → 0.86
  assert.equal(calcLots({ balance: 10000, riskPct: 1, entry: 100.15, stop: 99, tickValue: 1, tickSize: 0.01, minLot: 0.01, maxLot: 50, step: 0.01 }), 0.86);
  assert.equal(calcLots({ balance: 100, riskPct: 1, entry: 100, stop: 99, tickValue: 1, tickSize: 0.01, minLot: 0.01, maxLot: 50, step: 0.01 }), 0.01); // below minimum → minimum
  assert.equal(calcLots({ balance: 10000, riskPct: 1, entry: 100, stop: 99, tickValue: 0, tickSize: 0.01 }), 0);
  assert.equal(normalizeLot(0.019, { minLot: 0.01, maxLot: 5, step: 0.01 }), 0.01);
  assert.equal(normalizeLot(999, { minLot: 0.01, maxLot: 5, step: 0.01 }), 5);
});

test('settings: password never leaves the computer, live needs the acknowledgement, values clamped', () => {
  const m = tmpManager({});
  assert.throws(() => m.save({ mode: 'live' }), /acknowledgement/);
  m.save({ mode: 'live', liveConfirmed: true, password: 'secret', riskPct: 99, login: '123' });
  const pub = m.publicSettings();
  assert.equal(pub.password, '');
  assert.equal(pub.passwordSet, true);
  assert.equal(pub.riskPct, 5); // hard cap
  m.save({ password: '' }); // blank keeps the saved one
  assert.equal(m.publicSettings().passwordSet, true);
  m.save({ clearPassword: true, mode: 'off' });
  assert.equal(m.publicSettings().passwordSet, false);
});

test('off ignores everything; paper logs in-zone trades only, once per signal', async () => {
  const m = tmpManager({ transport: new FakeBridge() });
  await m.handle(signal());
  assert.equal(m.executions.length, 0);
  m.save({ mode: 'paper', fixedLot: 0.05 });
  await m.handle(signal({ type: 'NEAR_ZONE', id: 2 }));
  assert.equal(m.executions.length, 0);
  await m.handle(signal());
  await m.handle(signal()); // same signal again
  const filled = m.executions.filter(e => e.status === 'FILLED');
  assert.equal(filled.length, 1);
  assert.equal(filled[0].lots, 0.05);
  assert.equal(filled[0].mode, 'paper');
});

test('guards: reward:risk floor and the daily cap', async () => {
  const m = tmpManager({ transport: new FakeBridge() });
  m.save({ mode: 'paper', minRR: 1.5, maxTradesPerDay: 1 });
  await m.handle(signal({ t1: 100.9 })); // RR 0.9
  assert.equal(m.executions.at(-1).status, 'SKIPPED');
  await m.handle(signal({ id: 2 }));
  await m.handle(signal({ id: 3 }));
  assert.equal(m.executions.filter(e => e.status === 'FILLED').length, 1);
  assert.match(m.executions.at(-1).note, /daily trade limit/);
});

test('live: sizes by risk, checks the broker price gap, never runs on demo prices', async () => {
  const fake = new FakeBridge();
  const m = tmpManager({ transport: fake });
  m.save({ mode: 'live', liveConfirmed: true, riskPct: 1 });
  await m.handle(signal());
  assert.equal(fake.orders().length, 1);
  assert.equal(fake.orders()[0][1].volume, 0.86);
  assert.equal(fake.orders()[0][1].sl, 99);
  assert.equal(fake.orders()[0][1].tp, 102);

  const fake2 = new FakeBridge();
  fake2.info = { ...fake2.info, bid: 200.1, ask: 200.2 }; // broker price far from the signal
  const m2 = tmpManager({ transport: fake2 });
  m2.save({ mode: 'live', liveConfirmed: true });
  await m2.handle(signal({ id: 9 }));
  assert.equal(fake2.orders().length, 0);
  assert.match(m2.executions.at(-1).note, /differs/);

  const demo = tmpManager({ transport: new FakeBridge(), demo: true });
  demo.save({ mode: 'live', liveConfirmed: true });
  assert.equal(demo.effectiveMode(), 'off');
  await demo.handle(signal({ id: 5 }));
  assert.equal(demo.executions.length, 0);
});

test('live: refuses a second position in the same symbol', async () => {
  const fake = new FakeBridge();
  const m = tmpManager({ transport: fake });
  m.save({ mode: 'live', liveConfirmed: true });
  fake.positions = [{ ticket: 1, symbol: 'XAUUSD', type: 0, volume: 0.1, price_open: 100, profit: 1, magic: 390001 }];
  await m.handle(signal());
  assert.equal(fake.orders().length, 0);
  assert.match(m.executions.at(-1).note, /already open/);
});

test('bridge reads the minimum stop distance from trade_stops_level, not the missing stops_level', () => {
  const src = fs.readFileSync(new URL('../bridge/mt5_bridge.py', import.meta.url), 'utf8');
  assert.match(src, /trade_stops_level/);
  assert.doesNotMatch(src, /info\.stops_level/); // direct attribute access crashed live orders on JustMarkets
});

test('breakeven exit: take profit at target 2, stop moves to entry plus buffer after target 1', async () => {
  const fake = new FakeBridge();
  const m = tmpManager({ transport: fake });
  m.save({ mode: 'live', liveConfirmed: true, riskPct: 1, exitStyle: 'be-t2', beBufferPct: 10 });
  await m.handle(signal()); // buy: signal entry 100, stop 99, t1 102, t2 104; fills at ask 100.2, ticket 7
  assert.equal(fake.orders().length, 1);
  assert.equal(fake.orders()[0][1].tp, 104); // target 2, not target 1
  assert.equal(m.executions.at(-1).ticket, 7);
  const modifies = () => fake.calls.filter(c => c[0] === 'modify');
  fake.positions = [{ ticket: 7, symbol: 'XAUUSD', type: 0, volume: 0.86, price_open: 100.2, profit: 0, sl: 99, tp: 104, magic: 390001 }];
  await m.sweepBreakeven(); // price still below target 1: nothing happens
  assert.equal(modifies().length, 0);
  fake.info = { ...fake.info, bid: 102.1, ask: 102.2 }; // target 1 reached
  await m.sweepBreakeven();
  assert.equal(modifies().length, 1);
  assert.ok(Math.abs(modifies()[0][1].sl - 100.32) < 1e-9, modifies()[0][1].sl); // entry 100.2 + 10% of the 1.2 risk distance
  assert.equal(modifies()[0][1].tp, 104);
  assert.equal(m.executions.at(-1).status, 'BE_MOVED');
  await m.sweepBreakeven();
  assert.equal(modifies().length, 1); // not repeated
});

test('default exit style still closes at target 1 and never moves the stop; exit settings validated', async () => {
  const fake = new FakeBridge();
  const m = tmpManager({ transport: fake });
  assert.throws(() => m.save({ exitStyle: 'nope' }), /unknown exit style/);
  m.save({ mode: 'live', liveConfirmed: true, beBufferPct: 999 });
  assert.equal(m.publicSettings().beBufferPct, 100); // clamped
  assert.equal(m.publicSettings().exitStyle, 't1');
  await m.handle(signal());
  assert.equal(fake.orders()[0][1].tp, 102);
  fake.positions = [{ ticket: 7, symbol: 'XAUUSD', type: 0, volume: 0.86, price_open: 100.2, profit: 0, sl: 99, tp: 102, magic: 390001 }];
  fake.info = { ...fake.info, bid: 102.1, ask: 102.2 };
  await m.sweepBreakeven();
  assert.equal(fake.calls.filter(c => c[0] === 'modify').length, 0);
});

test('flip can close (paper records what live would do)', async () => {
  const m = tmpManager({ transport: new FakeBridge() });
  m.save({ mode: 'paper', closeOnFlip: true });
  await m.handle(signal({ type: 'FLIP', id: 11 }));
  assert.equal(m.executions.at(-1).status, 'WOULD_CLOSE');
});
