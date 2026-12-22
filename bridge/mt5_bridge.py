#!/usr/bin/env python3
"""
MT5 bridge: newline-JSON over stdin/stdout, one request at a time.

    {"id": 1, "cmd": "init",    "args": {"path": "...", "login": 123, "password": "...", "server": "..."}}
    {"id": 2, "cmd": "symbol",  "args": {"symbol": "XAUUSD"}}
    {"id": 3, "cmd": "order",   "args": {"symbol": "XAUUSD", "side": 1, "volume": 0.10,
                                        "sl": 2300.0, "tp": 2350.0, "magic": 390001, "comment": "TT XAUUSD #7"}}
    {"cmd": "positions", ...}  {"cmd": "close", ...}  {"cmd": "account", ...}  {"cmd": "shutdown", ...}

Responses: {"id": n, "ok": true, "result": {...}} or {"id": n, "ok": false, "error": "..."}.

Needs Windows + the official MetaTrader5 package (`pip install MetaTrader5`) and a logged-in
MT5 terminal with Algo Trading enabled. All launch arguments are optional: with none, the bridge
uses the already running/logged-in terminal, so no password needs to be stored anywhere.
"""
import json
import sys

try:
    import MetaTrader5 as mt5
except Exception:  # not on Windows, or package missing: answer with a clear error instead of dying
    mt5 = None

NO_PKG = ("the MetaTrader5 Python package is not available. On Windows run: pip install MetaTrader5 "
          "(this bridge only works on the same Windows computer as the MT5 terminal)")


def num(v, default=0.0):
    try:
        return float(v)
    except (TypeError, ValueError):
        return default


def stops_dist(info):
    """Broker's minimum stop/target distance in price units. The Python field is
    trade_stops_level (SYMBOL_TRADE_STOPS_LEVEL); older packages used stops_level."""
    lvl = getattr(info, "trade_stops_level", None)
    if lvl is None:
        lvl = getattr(info, "stops_level", 0)
    return num(lvl) * num(info.point)


def need_mt5():
    if mt5 is None:
        raise RuntimeError(NO_PKG)


def account_dict():
    a = mt5.account_info()
    if a is None:
        raise RuntimeError(f"MT5 is not logged in ({mt5.last_error()}). Open the terminal, log in, enable Algo Trading.")
    return {"login": a.login, "balance": num(a.balance), "equity": num(a.equity),
            "currency": a.currency, "company": a.company, "server": a.server, "trade_allowed": bool(a.trade_allowed)}


def do_init(args):
    need_mt5()
    kw = {}
    for key in ("path", "login", "password", "server"):
        if args.get(key) not in (None, ""):
            kw[key] = args[key]
    if not mt5.initialize(**kw):
        code, msg = mt5.last_error()
        raise RuntimeError(f"MT5 login failed ({code}: {msg}). Check the terminal path, login, password and server name, "
                           "or leave them blank to use the terminal you already opened and logged into.")
    return account_dict()


def do_account(_args):
    need_mt5()
    return account_dict()


def do_symbol(args):
    need_mt5()
    sym = str(args.get("symbol") or "").strip()
    info = mt5.symbol_info(sym)
    if info is None:
        raise RuntimeError(f"symbol '{sym}' was not found in MT5. Your broker probably calls it something else "
                           "(GOLD, XAUUSD, US500, USTEC, WTI...). Change its name in the MT5 panel.")
    if not mt5.symbol_select(sym, True):
        raise RuntimeError(f"could not select '{sym}' in Market Watch (right-click the symbol list in MT5 and enable it).")
    tick = mt5.symbol_info_tick(sym)
    if tick is None or tick.bid <= 0:
        raise RuntimeError(f"no live price for '{sym}' right now (market closed, or the symbol is not trading).")
    return {
        "symbol": sym, "bid": num(tick.bid), "ask": num(tick.ask), "last": num(tick.last),
        "digits": int(info.digits), "point": num(info.point),
        "tickValue": num(info.trade_tick_value), "tickSize": num(info.trade_tick_size),
        "minLot": num(info.volume_min, 0.01), "maxLot": num(info.volume_max, 100.0), "step": num(info.volume_step, 0.01),
        "stopsLevel": stops_dist(info),
        "balance": num(mt5.account_info().balance) if mt5.account_info() else 0.0,
    }


def do_positions(args):
    need_mt5()
    magic = args.get("magic")
    out = []
    for p in mt5.positions_get() or ():
        if magic is not None and p.magic != magic:
            continue
        out.append({"ticket": p.ticket, "symbol": p.symbol, "type": int(p.type),
                    "volume": num(p.volume), "price_open": num(p.price_open), "profit": num(p.profit),
                    "sl": num(p.sl), "tp": num(p.tp), "magic": p.magic})
    return out


def send_deal(sym, order_type, volume, sl, tp, magic, comment, price):
    info = mt5.symbol_info(sym)
    filling = {1: mt5.ORDER_FILLING_FOK, 2: mt5.ORDER_FILLING_IOC}.get(int(info.filling_mode), mt5.ORDER_FILLING_RETURN)
    req = {"action": mt5.TRADE_ACTION_DEAL, "symbol": sym, "volume": float(volume), "type": order_type,
           "price": float(price), "sl": float(sl), "tp": float(tp), "deviation": 20,
           "magic": int(magic), "comment": str(comment)[:31], "type_time": mt5.ORDER_TIME_GTC, "type_filling": filling}
    res = mt5.order_send(req)
    if res is None or res.retcode != mt5.TRADE_RETCODE_DONE:
        detail = f"{res.retcode}: {res.comment}" if res is not None else str(mt5.last_error())
        raise RuntimeError(f"MT5 rejected the order ({detail}). Check Algo Trading is on and the account can trade.")
    return res


def do_order(args):
    need_mt5()
    sym = str(args["symbol"])
    info = mt5.symbol_info(sym)
    if info is None:
        raise RuntimeError(f"symbol '{sym}' not found in MT5 (see the symbol names in the MT5 panel).")
    tick = mt5.symbol_info_tick(sym)
    if tick is None or tick.bid <= 0:
        raise RuntimeError(f"no live price for '{sym}' right now.")
    side = 1 if int(args["side"]) > 0 else -1
    price = tick.ask if side > 0 else tick.bid
    digits = int(info.digits)
    sl = round(float(args["sl"]), digits)
    tp = round(float(args["tp"]), digits)
    min_dist = stops_dist(info)
    if abs(price - sl) < min_dist or abs(price - tp) < min_dist:
        raise RuntimeError(f"stop/target for '{sym}' is closer than the broker's minimum distance "
                           f"({min_dist:g} price units). The signal was skipped rather than moved.")
    res = send_deal(sym, mt5.ORDER_TYPE_BUY if side > 0 else mt5.ORDER_TYPE_SELL,
                    args["volume"], sl, tp, args.get("magic", 0), args.get("comment", "TT"), price)
    return {"ticket": res.order, "deal": res.deal, "price": num(res.price)}


def do_close(args):
    need_mt5()
    magic = args.get("magic")
    only = args.get("symbol") or None
    closed = 0
    for p in list(mt5.positions_get() or ()):
        if magic is not None and p.magic != magic:
            continue
        if only and p.symbol != only:
            continue
        tick = mt5.symbol_info_tick(p.symbol)
        if tick is None:
            continue
        if p.type == mt5.POSITION_TYPE_BUY:
            send_deal(p.symbol, mt5.ORDER_TYPE_SELL, p.volume, 0, 0, p.magic, "TT close", tick.bid)
        else:
            send_deal(p.symbol, mt5.ORDER_TYPE_BUY, p.volume, 0, 0, p.magic, "TT close", tick.ask)
        closed += 1
    return {"closed": closed}


def do_modify(args):
    """Move a position's stop loss / take profit (TRADE_ACTION_SLTP), e.g. stop to breakeven."""
    need_mt5()
    ticket = int(args["ticket"])
    found = mt5.positions_get(ticket=ticket)
    if not found:
        raise RuntimeError(f"position {ticket} not found (already closed?)")
    pos = found[0]
    sym = str(args.get("symbol") or pos.symbol)
    info = mt5.symbol_info(sym)
    if info is None:
        raise RuntimeError(f"symbol '{sym}' not found in MT5")
    digits = int(info.digits)
    sl = round(float(args["sl"]), digits)
    tp_raw = args.get("tp")
    tp = round(float(tp_raw), digits) if tp_raw not in (None, "") else round(num(pos.tp), digits)
    req = {"action": mt5.TRADE_ACTION_SLTP, "symbol": sym, "position": ticket,
           "sl": sl, "tp": tp, "magic": int(args.get("magic", pos.magic)), "comment": "TT be"}
    res = mt5.order_send(req)
    if res is None or res.retcode != mt5.TRADE_RETCODE_DONE:
        detail = f"{res.retcode}: {res.comment}" if res is not None else str(mt5.last_error())
        raise RuntimeError(f"MT5 rejected the stop move ({detail})")
    return {"ticket": ticket, "sl": sl, "tp": tp}


COMMANDS = {"init": do_init, "account": do_account, "symbol": do_symbol,
            "positions": do_positions, "order": do_order, "close": do_close, "modify": do_modify}


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            continue
        rid, cmd, args = req.get("id"), req.get("cmd"), req.get("args") or {}
        try:
            if cmd == "shutdown":
                print(json.dumps({"id": rid, "ok": True, "result": {}}), flush=True)
                if mt5 is not None:
                    mt5.shutdown()
                return
            fn = COMMANDS.get(cmd)
            if fn is None:
                raise RuntimeError(f"unknown bridge command: {cmd}")
            print(json.dumps({"id": rid, "ok": True, "result": fn(args)}), flush=True)
        except Exception as e:  # one bad request must not kill the bridge
            print(json.dumps({"id": rid, "ok": False, "error": str(e)}), flush=True)


if __name__ == "__main__":
    main()
