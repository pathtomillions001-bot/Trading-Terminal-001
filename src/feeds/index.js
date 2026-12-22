import { MIN_HISTORY_DAYS } from '../config.js';
import { BinanceFeed } from './binance.js';
import { BybitFeed } from './bybit.js';

const EXCHANGES = { binance: BinanceFeed, bybit: BybitFeed };

export async function probeSources(market) {
  return Promise.all(market.sources.map(async src => {
    const feed = new EXCHANGES[src.exchange](src.symbol);
    try {
      return { feed, ok: true, ...(await feed.stats()) };
    } catch (err) {
      return { feed, ok: false, error: err.message };
    }
  }));
}

/** The busiest contract, preferring those old enough to compare today with. Null if none answered. */
export function pickSource(probes) {
  const up = probes.filter(p => p.ok && p.turnover > 0);
  const grown = up.filter(p => p.days >= MIN_HISTORY_DAYS);
  return (grown.length ? grown : up).sort((a, b) => b.turnover - a.turnover)[0] || null;
}
