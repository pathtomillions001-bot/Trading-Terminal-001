# Trading Terminal

A free, local order-flow dashboard for 24 markets. It reads public trades and order books from
Binance and Bybit (no account or key), and marks bias, order-block zones, stops and targets.
By default it only **displays** signals. One optional part can send them to an MT5 broker account:
auto-trading, which is **off** unless you switch it on in the panel (see below).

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

## Run it (on this computer)

You need [Node.js](https://nodejs.org) 22.13 or newer.

```
npm install
npm run check     # can this computer reach free live data for every market?
npm start         # live terminal at http://localhost:4700
npm run demo      # same screen with simulated prices
npm test
```

`PORT` changes the port. The page is only reachable from your own computer unless you set `HOST=0.0.0.0`;
it has no login, so do that only on a network you trust. MT5 settings can only be changed from the
same computer either way.

## Run it from an external drive

Copy the whole project folder onto the drive, then:

- **Windows:** double-click `SETUP-PORTABLE.bat` once (installs packages and the Python MT5 package),
  then `START-TERMINAL.bat` every time. It opens the browser for you.
- **Mac/Linux:** `./SETUP-PORTABLE.sh` once, then `./START-TERMINAL.sh`.

Everything is relative to the folder, so the drive letter can change — the launchers always start
from wherever the folder sits. Two things worth knowing:

- **Format the drive NTFS (Windows) or APFS/ext4, not exFAT.** The terminal writes a SQLite database
  (`data/terminal.db`) with WAL files; exFAT handles that poorly and can corrupt it.
- **Portable Node/Python (optional):** if the computer has no Node, unzip the official Node zip into a
  `node` folder inside the project folder — the launchers find `node\node.exe` themselves. Same for a
  portable Python in a `python` folder, which the MT5 bridge picks up first.

## MT5 auto-trading (optional, off by default)

The bolt button on the left rail (or the `MT5 off` chip at the top) opens the panel. Three modes:

- **Off** — signals only, nothing is sent anywhere.
- **Paper** — every trade it *would* send is written to the trade log. No orders. Use this first.
- **Live** — confirmed **in-zone** signals are sent as market orders to your MT5 account, at the
  signal's stop and first target. Needs the acknowledgement ticked in the panel.

How it connects: a small Python bridge (`bridge/mt5_bridge.py`, using the official `MetaTrader5`
package) talks to an MT5 terminal **on the same Windows computer**. There are two ways to connect:

1. **Easiest, no password stored:** open your broker's MT5, log in, click **Algo Trading** on, leave
   MT5 running — then in the panel leave path/login/password/server blank and press
   **Test MT5 connection**. The bridge uses that already-logged-in terminal.
2. **Type the details:** terminal path (`terminal64.exe`), login, password and server. The password is
   saved only in `data/mt5.json` on this computer (that folder is git-ignored and the page never shows
   the password back). Prefer option 1 if you can.

Setup on Windows: Python 3 from [python.org](https://www.python.org) (tick “Add to PATH”), then
`SETUP-PORTABLE.bat` installs `pip install MetaTrader5`. Check any time with `npm run check-mt5`.

Safety limits in the panel: risk % per trade (hard max 5%, or a fixed lot), minimum reward:risk,
max trades per day, max open positions from this terminal, one position per symbol, skip if your
broker's price has moved too far from the signal price or the spread is too wide, and optional
close-on-direction-flip. The exit style can instead hold past Target 1: the stop then moves to breakeven plus a small buffer
(a chosen percentage of the trade's risk distance) once Target 1 trades, and Target 2 becomes the take profit. Trades are labelled with a magic number (default 390001) so **Close all
terminal trades** only closes this terminal's own positions. Every attempt (filled, skipped, failed)
is written to the trade log in the panel and to `data/mt5-trades.json`.

Honest limits:

- Signals are generated from Binance/Bybit contract prices; MT5 executes at **your broker's** price,
  which differs. The price-gap guard helps, but fills will never match exactly.
- Symbol names differ per broker (`XAUUSD` vs `GOLD`, `SPX500` vs `US500`, `USTEC` vs `NAS100`…).
  Set each market's name in the panel; a name MT5 can't find is reported, not traded.
- Live mode **never** runs while simulated demo prices are showing.
- This PC must stay on, MT5 and the terminal must stay running, and the PC/internet must stay up —
  a closed laptop means no trades and no one watching stops.
- Auto-trading can lose money quickly, especially before the signals are proven. **Use a demo
  account first, run paper mode, and only go live with money whose loss would not hurt.**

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
`src/terminal.js` all markets · `src/signals.js` alerts and results · `src/mt5.js` + `bridge/` MT5
auto-trading · `public` the page.
Fonts are under the SIL Open Font License (`public/fonts/LICENSE`).
