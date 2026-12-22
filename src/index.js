import { setNow } from './clock.js';
import { createServer } from './server.js';
import { SimFeed } from './feeds/sim.js';
import { Store } from './store.js';
import { MT5Manager } from './mt5.js';
import { Terminal } from './terminal.js';
import { DAY, dayStart, tradingDay } from './time.js';

const demo = process.argv.includes('--demo');
const port = Number(process.env.PORT || 4700);
const host = process.env.HOST || '127.0.0.1';

if (demo) {
  // the latest weekday at 13:40 New York, so there is a day's movement to look at
  let start = dayStart(Date.now()) - DAY;
  while (!tradingDay('stock', start)) start -= DAY;
  setNow(start + (20 * 60 + 40) * 60e3);
}

// demo signals are made up, so they never touch the real results file
const store = new Store(demo ? ':memory:' : 'data/terminal.db');
const mt5 = new MT5Manager({ demo });
const terminal = new Terminal({ store, demo, mt5, executeSignal: s => { mt5.handle(s); }, makeFeed: demo ? m => new SimFeed(m.id) : null });
if (mt5.effectiveMode() !== 'off') console.log(`MT5 auto-trade: ${mt5.effectiveMode().toUpperCase()} (set in the MT5 panel; off = signals only)`);
mt5.startMonitor(); // breakeven sweeps; a no-op unless live mode uses the breakeven exit style
const server = createServer(terminal);

server.on('error', err => {
  console.error(err.code === 'EADDRINUSE' ? `Port ${port} is in use. Close the other copy, or set PORT.` : err.message);
  process.exit(1);
});
server.listen(port, host, () => {
  console.log(`Trading Terminal ${demo ? '(DEMO, simulated prices) ' : ''}at http://localhost:${port}`);
});
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    terminal.stop();
    mt5.shutdown();
    server.dropClients();
    server.close();
    store.close();
    process.exit(0);
  });
}

await terminal.start(); // the page already works and fills in as markets load
for (const m of terminal.markets) console.log(`  ${m.cfg.id}: ${m.status.state === 'down' ? `NOT CONNECTED, ${m.status.note}` : m.feed.label}`);
