/** Can this computer reach free live data for every market? Reads public data only. */
import { GROUPS, MARKETS } from '../src/config.js';
import { pickSource, probeSources } from '../src/feeds/index.js';

const LISTEN = 20000;

function listen(feed) {
  return new Promise(resolve => {
    const got = { trades: 0, book: 0 };
    feed.connect({ onTrade: () => got.trades++, onBook: v => v !== null && got.book++, onState: () => {} });
    setTimeout(() => {
      feed.close();
      resolve(got);
    }, LISTEN);
  });
}

console.log(`Checking free live data for ${MARKETS.length} markets (about a minute)…`);
const results = await Promise.all(MARKETS.map(async m => {
  const probes = await probeSources(m);
  const best = pickSource(probes);
  return { m, probes, best, live: best && await listen(best.feed) };
}));

let good = 0;
let quiet = 0;
for (const g of GROUPS) {
  console.log(`\n${g.name}`);
  for (const { m, probes, best, live } of results.filter(r => r.m.group === g.id)) {
    const id = m.id.padEnd(8);
    if (!best) {
      console.log(`  ✗ ${id} ${probes.map(p => p.error || `${p.feed.label}: no trading`).join(' · ')}`);
      continue;
    }
    const works = live.book > 0; // no trades for 20 seconds is normal in a slow market
    if (works) good++;
    if (works && !live.trades) quiet++;
    const other = probes.filter(p => p !== best && !p.ok).map(p => ` (${p.error})`).join('');
    console.log(`  ${works ? '✓' : '✗'} ${id} ${best.feed.label}: ${best.price}, $${(best.turnover / 1e6).toFixed(1)}M a day, ${best.days >= 40 ? '40+' : best.days} days of history, ${live.trades} trades, ${live.book} book updates${other}`);
  }
}
console.log(`\n${good} of ${MARKETS.length} markets ready.${quiet ? ` ${quiet} had no trades while checking.` : ''}${good ? ' Run: npm start' : ''}`);
process.exit(good === MARKETS.length ? 0 : 1);
