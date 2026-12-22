# Trading Terminal

A free, local order-flow dashboard for 24 markets. It reads public trades and order books from
Binance and Bybit (no account or key), and marks bias, order-block zones, stops and targets. It never
places orders.

| Group | Markets |
|---|---|
| Forex | EURUSD, GBPUSD, USDJPY |
| Metals | XAUUSD, XAGUSD, XPTUSD, COPPER |
| Energy | USOIL, UKOIL, NATGAS |
| Indices | SP500, NASDAQ |
| Crypto | BTCUSD, ETHUSD, SOLUSD, XRPUSD, BNBUSD |
| Stocks | NVDA, TSLA, AAPL, AMZN, META, GOOGL, COIN |

To add or remove one, edit the list in `src/config.js`. The contract must exist on Binance futures or
Bybit linear.

## Run it

You need [Node.js](https://nodejs.org) 22.13 or newer.

```
npm install
npm run check     # can this computer reach free live data for every market?
npm start         # live terminal at http://localhost:4700
npm run demo      # same screen with simulated prices
npm test
```

`PORT` changes the port. The page is only reachable from your own computer unless you set `HOST=0.0.0.0`;
it has no login, so do that only on a network you trust.

## What the numbers mean

- **Prices are the exchange contracts'**, not your broker's. Shift levels to match your broker. NASDAQ
  and SP500 show the QQQ and SPY funds' prices, not index points. The forex contracts are new and may be thin.
- **Best** lists the five strongest setups in open markets, at most two per group.
- **Trading day** starts at 17:00 New York.
- **Strength (tiles)** combines five checks: price against VWAP, price against the busiest price, buyers
  against sellers, the last 12 candles, and the order book (trend on 30m and slower). Each is ranked
  against the same market's own past.
- **Score (cards)** combines the five timeframes with zone quality and distance. It is not a win rate.
- Bybit does not publish past buy/sell sides, so with a Bybit source those checks fill in as live
  trades arrive.

## Signals

A signal needs a clear direction, an open real market and recent trades, and must hold for one minute.
Stocks only signal in New York's main session (holidays and early closes included). Choose which
markets alert you in the all-markets list. "In zone" signals are followed to their
stop or first target; if both trade in one minute, it counts as a stop. Results exclude trading costs.
The rules are starting values and have **not been proven profitable**. Everything is saved in
`data/terminal.db`, including minute-by-minute flow that cannot be downloaded later.

## Code

`src/feeds` exchange connections · `src/engine` checks, zones, plans · `src/market.js` one market ·
`src/terminal.js` all markets · `src/signals.js` alerts and results · `public` the page.
Fonts are under the SIL Open Font License (`public/fonts/LICENSE`).
