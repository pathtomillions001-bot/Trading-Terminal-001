/** Can this computer reach free live data for all four markets? Reads public data only. */
import { MARKETS } from '../src/config.js';
import { pickSource, probeSources } from '../src/feeds/index.js';

const LISTEN = 15000;

function listen(feed) {
  return new Promise(resolve => {
    let trades = 0;
    let book = 0;
    let buy = 0;
    feed.connect({ onTrade: t => { trades++; if (t.side > 0) buy++; }, onBook: v => v !== null && book++, onState: () => {} });
    setTimeout(() => {
      feed.close();
      resolve({ trades, book, buy });
    }, LISTEN);
  });
}

console.log(`Checking free market data (about ${LISTEN / 1000 + 5} seconds)…\n`);
const results = await Promise.all(MARKETS.map(async m => {
  const probes = await probeSources(m);
  const best = pickSource(probes);
  const live = await Promise.all(probes.map(p => (p.ok ? listen(p.feed) : null)));
  return { m, probes, best, live };
}));

let good = 0;
for (const { m, probes, best, live } of results) {
  console.log(m.id);
  let ok = false;
  probes.forEach((p, i) => {
    if (!p.ok) return console.log(`  ✗ ${p.feed.label}: ${p.error}`);
    const l = live[i];
    const works = l.trades > 0 && l.book > 0;
    if (p === best && works) ok = true;
    console.log(`  ${works ? '✓' : '✗'} ${p.feed.label}: price ${p.price}, $${(p.turnover / 1e6).toFixed(1)}M in 24h, ${p.days >= 40 ? '40+' : p.days} days old, ${l.trades} trades (${l.buy} buys) and ${l.book} book updates${p === best ? '  ← will be used' : ''}`);
  });
  if (ok) good++;
}
console.log(`\n${good} of ${MARKETS.length} markets ready.${good === MARKETS.length ? ' Run: npm start' : ' A quiet market can show 0 trades, so run this again on a weekday before worrying.'}`);
process.exit(good === MARKETS.length ? 0 : 1);
