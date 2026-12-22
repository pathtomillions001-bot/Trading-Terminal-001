/**
 * The markets. To add one, copy a line: id (shown on screen), short (tile label), name, decimals,
 * hours, then the Binance and Bybit contract symbols (null when an exchange does not list it).
 * At start the terminal uses the contract with the most trading, preferring contracts old enough to
 * have some history.
 *
 * hours, when the real market behind the contract is open: 'always' (crypto) | 'fx' |
 * 'futures' (metals and energy) | 'index' | 'stock' (New York's main session only). The contracts
 * themselves trade 24/7, but moves while the real market is shut are thin.
 */
const market = (group, id, short, name, decimals, hours, binance, bybit, mt5 = null) => ({
  group, id, short, name, decimals, hours, mt5: mt5 || id,
  sources: [{ exchange: 'binance', symbol: binance }, { exchange: 'bybit', symbol: bybit }].filter(s => s.symbol),
});

export const GROUPS = [
  { id: 'forex', name: 'Forex' },
  { id: 'metals', name: 'Metals' },
  { id: 'energy', name: 'Energy' },
  { id: 'indices', name: 'Indices' },
  { id: 'crypto', name: 'Crypto' },
  { id: 'stocks', name: 'Stocks' },
];

export const MARKETS = [
  market('forex', 'EURUSD', 'EUR', 'Euro / US Dollar', 5, 'fx', 'EURUSDUSDC', 'EURUSDUSDT'),
  market('forex', 'GBPUSD', 'GBP', 'Pound / US Dollar', 5, 'fx', 'GBPUSDUSDC', 'GBPUSDUSDT'),
  market('forex', 'USDJPY', 'JPY', 'US Dollar / Yen', 3, 'fx', 'USDJPYUSDC', 'USDJPYUSDT'),
  market('metals', 'XAUUSD', 'XAU', 'Gold', 2, 'futures', 'XAUUSDT', 'XAUUSDT'),
  market('metals', 'XAGUSD', 'XAG', 'Silver', 3, 'futures', 'XAGUSDT', 'XAGUSDT'),
  market('metals', 'XPTUSD', 'XPT', 'Platinum', 2, 'futures', 'XPTUSDT', 'XPTUSDT'),
  market('metals', 'COPPER', 'XCU', 'Copper', 4, 'futures', 'COPPERUSDT', 'XCUUSDT'),
  market('energy', 'USOIL', 'WTI', 'WTI crude oil', 2, 'futures', 'CLUSDT', 'CLUSDT'),
  market('energy', 'UKOIL', 'BRENT', 'Brent crude oil', 2, 'futures', 'BZUSDT', 'BZUSDT'),
  market('energy', 'NATGAS', 'GAS', 'Natural gas', 3, 'futures', 'NATGASUSDT', 'NATGASUSDT'),
  market('indices', 'SP500', 'SPX', 'S&P 500 (SPY price)', 2, 'index', 'SPYUSDT', 'SPYUSDT', 'SPX500'),
  market('indices', 'NASDAQ', 'NAS', 'Nasdaq 100 (QQQ price)', 2, 'index', 'QQQUSDT', 'QQQUSDT', 'USTEC'),
  market('crypto', 'BTCUSD', 'BTC', 'Bitcoin', 1, 'always', 'BTCUSDT', 'BTCUSDT'),
  market('crypto', 'ETHUSD', 'ETH', 'Ethereum', 2, 'always', 'ETHUSDT', 'ETHUSDT'),
  market('crypto', 'SOLUSD', 'SOL', 'Solana', 2, 'always', 'SOLUSDT', 'SOLUSDT'),
  market('crypto', 'XRPUSD', 'XRP', 'XRP', 4, 'always', 'XRPUSDT', 'XRPUSDT'),
  market('crypto', 'BNBUSD', 'BNB', 'BNB', 2, 'always', 'BNBUSDT', 'BNBUSDT'),
  market('stocks', 'NVDA', 'NVDA', 'Nvidia', 2, 'stock', 'NVDAUSDT', 'NVDAUSDT'),
  market('stocks', 'TSLA', 'TSLA', 'Tesla', 2, 'stock', 'TSLAUSDT', 'TSLAUSDT'),
  market('stocks', 'AAPL', 'AAPL', 'Apple', 2, 'stock', 'AAPLUSDT', 'AAPLUSDT'),
  market('stocks', 'AMZN', 'AMZN', 'Amazon', 2, 'stock', 'AMZNUSDT', 'AMZNUSDT'),
  market('stocks', 'META', 'META', 'Meta', 2, 'stock', 'METAUSDT', 'METAUSDT'),
  market('stocks', 'GOOGL', 'GOOGL', 'Google', 2, 'stock', 'GOOGLUSDT', 'GOOGLUSDT'),
  market('stocks', 'COIN', 'COIN', 'Coinbase', 2, 'stock', 'COINUSDT', 'COINUSDT'),
];

/** "Best setups" screen: how many markets, and how many of one group (they often move together). */
export const BEST = { size: 5, perGroup: 2, holdMs: 30000 };

/** Timeframes that get a tile. weight = say in the market's overall direction. */
export const TIMEFRAMES = [
  { id: '5m', min: 5, weight: 1 },
  { id: '15m', min: 15, weight: 2 },
  { id: '30m', min: 30, weight: 2 },
  { id: '1h', min: 60, weight: 3 },
  { id: '4h', min: 240, weight: 2 },
];

/** Candles loaded per interval (minutes → count). 15m covers the 30-day comparison lanes. */
export const HISTORY = { 1: 1500, 5: 1000, 15: 3100, 30: 1000, 60: 1000, 240: 500 };

export const MIN_HISTORY_DAYS = 14;
export const LANE_DAYS = 30;

export const ENDPOINTS = {
  binanceRest: process.env.BINANCE_REST || 'https://fapi.binance.com',
  binanceWs: process.env.BINANCE_WS || 'wss://fstream.binance.com',
  bybitRest: process.env.BYBIT_REST || 'https://api.bybit.com',
  bybitWs: process.env.BYBIT_WS || 'wss://stream.bybit.com/v5/public/linear',
};
