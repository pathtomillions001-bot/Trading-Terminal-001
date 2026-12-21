# Trading Terminal

A free, local order-flow dashboard for **XAUUSD, BTCUSD, EURUSD and Nasdaq**. It reads public trades
and order books from Binance and Bybit (no account or key), and marks bias, order-block zones, stops
and targets. It never places orders.

## Run it

You need [Node.js](https://nodejs.org) 22.13 or newer.

```
npm install
npm run check     # can this computer reach free live data for all four markets?
npm start         # live terminal at http://localhost:4700
npm run demo      # same screen with simulated prices
npm test
```

`PORT` changes the port. The page is only reachable from your own computer unless you set `HOST=0.0.0.0`;
it has no login, so do that only on a network you trust.

## What the numbers mean

- **Prices are the exchange contracts'**, not your broker's. Shift levels to match your broker. NASDAQ
  shows the QQQ fund's price, not NAS100 points. EURUSD contracts are new and may be thin.
- **Trading day** starts at 17:00 New York.
- **Strength (tiles)** combines five checks: price against VWAP, price against the busiest price, buyers
  against sellers, the last 12 candles, and the order book (trend on 30m and slower). Each is ranked
  against the same market's own past.
- **Score (cards)** combines the five timeframes with zone quality and distance. It is not a win rate.
- Bybit does not publish past buy/sell sides, so with a Bybit source those checks fill in as live
  trades arrive.

## Signals

An alert needs a clear direction and must hold for one minute. "In zone" signals are followed to their
stop or first target; if both trade in one minute, it counts as a stop. Results exclude trading costs.
The rules are starting values and have **not been proven profitable**. Everything is saved in
`data/terminal.db`, including minute-by-minute flow that cannot be downloaded later.

## Code

`src/feeds` exchange connections · `src/engine` checks, zones, plans · `src/market.js` one market ·
`src/terminal.js` all four · `src/signals.js` alerts and results · `public` the page.
Fonts are under the SIL Open Font License (`public/fonts/LICENSE`).
