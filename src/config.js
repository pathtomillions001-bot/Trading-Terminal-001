/**
 * The four markets. Each lists the exchange contracts that can feed it. At start the terminal uses
 * the one with the most trading, preferring contracts old enough to have a month of history.
 *
 * hours: 'always' (crypto) | 'fx' | 'metal' | 'index': when the real market behind the contract is
 * open. The contracts themselves trade 24/7, but moves while the real market is shut are thin.
 */
export const MARKETS = [
  { id: 'XAUUSD', short: 'XAU', name: 'Gold', decimals: 2, hours: 'metal',
    sources: [{ exchange: 'binance', symbol: 'XAUUSDT' }, { exchange: 'bybit', symbol: 'XAUUSDT' }] },
  { id: 'BTCUSD', short: 'BTC', name: 'Bitcoin', decimals: 1, hours: 'always',
    sources: [{ exchange: 'binance', symbol: 'BTCUSDT' }, { exchange: 'bybit', symbol: 'BTCUSDT' }] },
  { id: 'EURUSD', short: 'EUR', name: 'Euro / US Dollar', decimals: 5, hours: 'fx',
    sources: [{ exchange: 'binance', symbol: 'EURUSDUSDC' }, { exchange: 'bybit', symbol: 'EURUSDUSDT' }] },
  { id: 'NASDAQ', short: 'NAS', name: 'Nasdaq 100 (QQQ price)', decimals: 2, hours: 'index',
    sources: [{ exchange: 'binance', symbol: 'QQQUSDT' }, { exchange: 'bybit', symbol: 'QQQUSDT' }] },
];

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
