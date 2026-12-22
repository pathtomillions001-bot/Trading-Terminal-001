import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { BinanceFeed } from '../src/feeds/binance.js';
import { getJson } from '../src/feeds/base.js';
import { BybitFeed } from '../src/feeds/bybit.js';
import { pickSource } from '../src/feeds/index.js';
import { SimFeed } from '../src/feeds/sim.js';
import { createServer } from '../src/server.js';
import { Store } from '../src/store.js';
import { Terminal } from '../src/terminal.js';

async function serve(rest, onSocket) {
  const server = http.createServer((q, r) => r.end(JSON.stringify(rest(new URL(q.url, 'http://x')))));
  const wss = new WebSocketServer({ server });
  wss.on('connection', (ws, q) => onSocket(ws, q.url));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const at = `127.0.0.1:${server.address().port}`;
  return { http: `http://${at}`, ws: `ws://${at}`, close: () => { for (const c of wss.clients) c.terminate(); server.close(); } };
}
const until = async fn => {
  for (let i = 0; i < 100 && !fn(); i++) await new Promise(r => setTimeout(r, 20));
  assert.ok(fn(), 'timed out');
};
const collect = () => {
  const got = { trades: [], book: [], up: [] };
  return { got, on: { onTrade: t => got.trades.push(t), onBook: b => got.book.push(b), onState: s => got.up.push(s) } };
};

test('Binance: paged candles, aggressor side, book, reconnect', async () => {
  let drops = 0;
  const s = await serve(u => {
    const end = Number(u.searchParams.get('endTime') || 2000 * 60000 - 1);
    const n = Number(u.searchParams.get('limit'));
    const last = Math.floor(end / 60000);
    return Array.from({ length: n }, (_, i) => [(last - n + 1 + i) * 60000, '1', '2', '0.5', '1.5', '10', 0, 0, 0, '7']);
  }, (ws, url) => {
    if (url.includes('aggTrade')) {
      ws.send(JSON.stringify({ e: 'aggTrade', T: 5, p: '10', q: '2', m: true }));
      if (!drops++) setTimeout(() => ws.close(), 30);
    } else ws.send(JSON.stringify({ b: [['1', '3']], a: [['2', '1']] }));
  });
  const feed = new BinanceFeed('BTCUSDT', { binanceRest: s.http, binanceWs: s.ws });
  const k = await feed.klines(1, 1800);
  assert.equal(k.length, 1800);
  assert.ok(k.every((b, i) => !i || b.t === k[i - 1].t + 60000));
  assert.deepEqual([k[0].b, k[0].s], [7, 3]);
  const { got, on } = collect();
  feed.connect(on);
  await until(() => got.trades.length >= 2 && got.book.length);
  assert.deepEqual(got.trades[0], { t: 5, p: 10, q: 2, side: -1 });
  assert.equal(got.book[0], 50);
  assert.deepEqual(got.up.slice(0, 3), [true, false, true]);
  feed.close();
  s.close();
});

test('Bybit: newest-first candles are reversed, book deltas applied', async () => {
  const s = await serve(() => ({ retCode: 0, result: { list: [['120000', '1', '1', '1', '2', '5'], ['60000', '1', '1', '1', '1', '5']] } }), ws => ws.on('message', m => {
    if (!String(m).includes('subscribe')) return;
    ws.send(JSON.stringify({ topic: 'publicTrade.X', data: [{ T: 1, p: '3', v: '4', S: 'Sell' }] }));
    ws.send(JSON.stringify({ topic: 'orderbook.50.X', type: 'snapshot', data: { b: [['1', '1'], ['0.9', '1']], a: [['2', '2']] } }));
  }));
  const feed = new BybitFeed('X', { bybitRest: s.http, bybitWs: s.ws });
  assert.deepEqual((await feed.klines(1, 5)).map(b => [b.t, b.b]), [[60000, null], [120000, null]]);
  const { got, on } = collect();
  feed.connect(on);
  await until(() => got.book.length);
  assert.equal(got.trades[0].side, -1);
  assert.equal(got.book[0], 0);
  feed.applyBook('delta', { b: [['0.9', '0'], ['1', '6']] });
  assert.deepEqual([...feed.book.b], [['1', '6']]);
  feed.close();
  s.close();
});

test('the busiest contract with enough history wins', () => {
  const p = (turnover, days, ok = true) => ({ ok, turnover, days });
  assert.equal(pickSource([p(9, 3), p(5, 40)]).turnover, 5);
  assert.equal(pickSource([p(9, 3), p(5, 4)]).turnover, 9);
  assert.equal(pickSource([p(9, 3, false)]), null);
});

test('one market’s volume never changes another’s reading; the server serves only its own files', async () => {
  const run = async mult => {
    const t = new Terminal({ store: new Store(':memory:'), demo: true, makeFeed: m => {
      const f = new SimFeed(m.id);
      f.connect = () => {};
      if (m.id === 'BTCUSD') for (const b of f.minutes) for (const k of ['v', 'b', 's']) b[k] *= mult;
      return f;
    } });
    await Promise.all(t.markets.map(m => m.start()));
    t.tick();
    return t;
  };
  const [a, b] = [await run(1), await run(1000)];
  assert.equal(a.view('best').tiles.length, 25);
  const groups = a.best.ids.map(id => a.markets.find(m => m.cfg.id === id).cfg.group);
  for (const g of groups) assert.ok(groups.filter(x => x === g).length <= 2);
  assert.equal(a.view('stocks').markets.length, 7);
  assert.equal(a.state.all.length, 24);
  const strengths = t => t.view('XAUUSD').tiles.map(x => x.strength);
  assert.deepEqual(strengths(a), strengths(b));

  const server = createServer(a);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${url}/`)).status, 200);
  assert.equal((await fetch(`${url}/..%2fpackage.json`)).status, 404);
  assert.equal((await fetch(`${url}/`, { method: 'POST' })).status, 404);
  assert.equal((await fetch(`${url}/api/mt5/settings`, { method: 'POST' })).status, 503); // no MT5 manager in this test
  assert.equal((await (await fetch(`${url}/api/lanes?view=metals`)).json()).length, 4);
  server.close();
});

test('few requests at once, and a pause when the exchange says slow down', async () => {
  let now = 0;
  let most = 0;
  let hits = 0;
  let limit = false;
  const server = http.createServer((q, r) => {
    hits++;
    most = Math.max(most, ++now);
    setTimeout(() => { now--; r.writeHead(limit ? 429 : 200, { 'retry-after': '5' }); r.end('{}'); }, 10);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}/`;
  await Promise.all(Array.from({ length: 30 }, () => getJson(url)));
  assert.equal(hits, 30);
  assert.equal(most, 6);
  limit = true;
  await assert.rejects(getJson(url), /429/);
  await assert.rejects(getJson(url), /slow down/);
  assert.equal(hits, 31);
  server.close();
});
