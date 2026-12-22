/**
 * Optional MT5 auto-trading. OFF by default; "paper" only logs the trade that would have been sent;
 * "live" sends market orders through bridge/mt5_bridge.py into a logged-in MT5 terminal.
 *
 * Only confirmed IN_ZONE signals with a trade plan are executed. Guards: minimum reward:risk,
 * daily trade cap, open-position cap, one position per symbol, broker-vs-signal price gap, spread,
 * risk-% lot sizing capped at 5%, and never live while the terminal runs detached demo prices.
 * Settings (including an optional MT5 password) live only in data/mt5.json on this computer.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { MARKETS } from './config.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BRIDGE = path.join(ROOT, 'bridge', 'mt5_bridge.py');
const DEFAULT_SYMBOLS = Object.fromEntries(MARKETS.map(m => [m.id, m.mt5]));
const KNOWN = new Set(MARKETS.map(m => m.id));
const num = (v, d) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();

export const DEFAULT_SETTINGS = {
  mode: 'off', liveConfirmed: false,
  terminalPath: '', login: '', password: '', server: '', pythonExe: '',
  riskPct: 1, fixedLot: 0.01, minRR: 1.2,
  maxTradesPerDay: 10, maxOpenPositions: 3, maxPriceGapPct: 0.5, maxSpreadPct: 0.1,
  magic: 390001, closeOnFlip: false,
  exitStyle: 't1', // 't1' = take profit at target 1; 'be-t2' = move stop to breakeven+buffer at target 1, take profit at target 2
  beBufferPct: 10, // breakeven buffer, as a percentage of the trade's entry-to-stop distance
  symbols: {}, markets: [], // markets [] = every market may trade
};

/** Lots that risk `riskPct`% of balance if the stop is hit. Floored to the lot step, clamped to the broker's limits. */
export function calcLots({ balance, riskPct, entry, stop, tickValue, tickSize, minLot = 0.01, maxLot = 100, step = 0.01 }) {
  const dist = Math.abs(entry - stop);
  if (!(balance > 0) || !(riskPct > 0) || !dist || !(tickValue > 0) || !(tickSize > 0)) return 0;
  const perLot = (dist / tickSize) * tickValue;
  if (!(perLot > 0)) return 0;
  return normalizeLot((balance * riskPct / 100) / perLot, { minLot, maxLot, step });
}

/** Round a lot size down to the broker's step and clamp it into their min/max. */
export function normalizeLot(lot, { minLot = 0.01, maxLot = 100, step = 0.01 } = {}) {
  if (!(lot > 0) || !(step > 0)) return 0;
  const floored = Math.floor(lot / step) * step;
  const v = clamp(floored < minLot ? minLot : floored, minLot, maxLot);
  return Number(v.toFixed(10));
}

export class MT5Manager {
  constructor({ file = 'data/mt5.json', tradesFile = 'data/mt5-trades.json', demo = false, transport = null } = {}) {
    this.file = path.isAbsolute(file) ? file : path.join(ROOT, file);
    this.tradesFile = path.isAbsolute(tradesFile) ? tradesFile : path.join(ROOT, tradesFile);
    this.demo = demo;
    this.transport = transport; // injected fake for tests; null in real running
    this.settings = this.#loadSettings();
    this.executions = this.#loadTrades();
    this.byTicket = new Map(); // live fills by MT5 ticket, for the breakeven monitor (survives restarts via the trade log)
    for (const e of this.executions) {
      if (!e.ticket) continue;
      if (e.status === 'FILLED' && e.mode === 'live') this.byTicket.set(e.ticket, { ...e, beMoved: false });
      if (e.status === 'BE_MOVED') { const x = this.byTicket.get(e.ticket); if (x) x.beMoved = true; }
    }
    this.monitorTimer = null;
    this.chain = Promise.resolve();
    this.proc = null;
    this.pending = new Map();
    this.seq = 0;
    this.initialised = false;
    this.account = null;
    this.lastError = '';
    this.onExec = null; // set by the server to broadcast each attempt
  }

  /* ---- settings ---- */

  #loadSettings() {
    let raw = {};
    try { raw = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* first run */ }
    return { ...DEFAULT_SETTINGS, ...raw, symbols: { ...DEFAULT_SYMBOLS, ...(raw.symbols || {}) } };
  }

  #loadTrades() {
    try {
      const a = JSON.parse(fs.readFileSync(this.tradesFile, 'utf8'));
      return Array.isArray(a) ? a.slice(-500) : [];
    } catch { return []; }
  }

  #persist() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.settings, null, 2));
  }

  #persistTrades() {
    try {
      fs.mkdirSync(path.dirname(this.tradesFile), { recursive: true });
      fs.writeFileSync(this.tradesFile, JSON.stringify(this.executions.slice(-500), null, 2));
    } catch { /* logging must never stop trading decisions */ }
  }

  /** The settings as the page may see them: the password itself never leaves this computer. */
  publicSettings() {
    return { ...this.settings, password: '', passwordSet: Boolean(this.settings.password) };
  }

  save(patch = {}) {
    const s = { ...this.settings, symbols: { ...this.settings.symbols } };
    if ('mode' in patch) {
      const m = String(patch.mode);
      if (!['off', 'paper', 'live'].includes(m)) throw new Error(`unknown MT5 mode: ${m}`);
      if (m === 'live' && !(patch.liveConfirmed ?? s.liveConfirmed)) {
        throw new Error('Tick the acknowledgement box before live trading can be turned on.');
      }
      s.mode = m;
    }
    if ('liveConfirmed' in patch) s.liveConfirmed = Boolean(patch.liveConfirmed);
    for (const k of ['terminalPath', 'login', 'server', 'pythonExe']) {
      if (k in patch) s[k] = String(patch[k] ?? '').trim().slice(0, 300);
    }
    if (patch.password) s.password = String(patch.password).slice(0, 200);
    if (patch.clearPassword) s.password = '';
    if ('riskPct' in patch) s.riskPct = clamp(num(patch.riskPct, s.riskPct), 0, 5);
    if ('fixedLot' in patch) s.fixedLot = clamp(num(patch.fixedLot, s.fixedLot), 0.01, 100);
    if ('minRR' in patch) s.minRR = clamp(num(patch.minRR, s.minRR), 0.5, 5);
    if ('maxTradesPerDay' in patch) s.maxTradesPerDay = Math.round(clamp(num(patch.maxTradesPerDay, s.maxTradesPerDay), 1, 50));
    if ('maxOpenPositions' in patch) s.maxOpenPositions = Math.round(clamp(num(patch.maxOpenPositions, s.maxOpenPositions), 1, 20));
    if ('maxPriceGapPct' in patch) s.maxPriceGapPct = clamp(num(patch.maxPriceGapPct, s.maxPriceGapPct), 0, 10);
    if ('maxSpreadPct' in patch) s.maxSpreadPct = clamp(num(patch.maxSpreadPct, s.maxSpreadPct), 0, 5);
    if ('magic' in patch) s.magic = Math.round(clamp(num(patch.magic, s.magic), 1, 999999999));
    if ('closeOnFlip' in patch) s.closeOnFlip = Boolean(patch.closeOnFlip);
    if ('exitStyle' in patch) {
      const v = String(patch.exitStyle);
      if (!['t1', 'be-t2'].includes(v)) throw new Error(`unknown exit style: ${v}`);
      s.exitStyle = v;
    }
    if ('beBufferPct' in patch) s.beBufferPct = clamp(num(patch.beBufferPct, s.beBufferPct), 0, 100);
    if (patch.symbols && typeof patch.symbols === 'object') {
      for (const [k, v] of Object.entries(patch.symbols)) {
        if (KNOWN.has(k)) {
          const name = String(v ?? '').trim().slice(0, 32);
          if (/^[A-Za-z0-9._-]*$/.test(name)) s.symbols[k] = name || DEFAULT_SYMBOLS[k];
        }
      }
    }
    if (Array.isArray(patch.markets)) s.markets = patch.markets.filter(m => KNOWN.has(m));
    if (s.mode === 'live' && !s.liveConfirmed) s.mode = 'off';
    this.settings = s;
    this.#persist();
    return this.publicSettings();
  }

  effectiveMode() {
    return this.demo && this.settings.mode === 'live' ? 'off' : this.settings.mode;
  }

  summary() {
    return {
      mode: this.effectiveMode(), configuredMode: this.settings.mode,
      liveBlockedDemo: this.demo && this.settings.mode === 'live',
      today: this.todayCount(), connected: Boolean(this.proc || this.transport) && this.initialised,
      account: this.account && { login: this.account.login, balance: this.account.balance, company: this.account.company, server: this.account.server },
      lastError: this.lastError, executions: this.executions.length,
      exitStyle: this.settings.exitStyle, beBufferPct: this.settings.beBufferPct, monitored: this.byTicket.size,
    };
  }

  recentExecutions(n = 60) {
    return this.executions.slice(-n).reverse();
  }

  todayCount(now = Date.now()) {
    return this.executions.filter(e => e.status === 'FILLED' && sameDay(e.at, now)).length;
  }

  signalSymbol(id) {
    return this.settings.symbols[id] || MARKETS.find(m => m.id === id)?.mt5 || id;
  }

  /* ---- execution ---- */

  /** Queue a signal for execution. Serialised so two signals cannot race past the guards. */
  handle(signal) {
    this.chain = this.chain.then(() => this.#handle(signal)).catch(err => {
      this.lastError = err.message;
      console.warn('[mt5]', err.message);
    });
    return this.chain;
  }

  async #handle(s) {
    const st = this.settings;
    const mode = this.effectiveMode();
    const symbol = this.signalSymbol(s.market);
    try {
      if (s.type === 'FLIP') {
        if (st.closeOnFlip && mode !== 'off') await this.#closeFor(s, symbol, mode);
        return;
      }
      if (mode === 'off' || s.type !== 'IN_ZONE') return;
      const skip = note => this.#record({ signal: s, mode, symbol, status: 'SKIPPED', note });
      if (!s.stop || !s.t1 || !s.entry) return skip('signal has no stop/target levels');
      if (st.markets.length && !st.markets.includes(s.market)) return;
      if (this.executions.some(e => e.signalId === s.id)) return skip('this signal was already handled');
      const risk = Math.abs(s.entry - s.stop);
      const reward = Math.abs(s.t1 - s.entry);
      if (!risk || reward / risk < st.minRR) return skip(`reward:risk ${(reward / risk || 0).toFixed(2)} is below the ${st.minRR} minimum`);
      if (this.todayCount() >= st.maxTradesPerDay) return skip('daily trade limit reached');

      if (mode === 'paper') {
        const note = st.exitStyle === 'be-t2' && s.t2
          ? 'Paper trade: logged only. Live would hold past target 1 to target 2, moving the stop to breakeven + buffer at target 1.'
          : 'Paper trade: logged only, nothing sent to MT5.';
        return this.#record({ signal: s, mode, symbol, lots: st.fixedLot, status: 'FILLED', note });
      }

      await this.#ensureBridge();
      const info = await this.#call('symbol', { symbol });
      const mid = (info.bid + info.ask) / 2;
      if (!(mid > 0)) return skip(`no live price for ${symbol} in MT5`);
      const gapPct = Math.abs(mid - s.price) / s.price * 100;
      if (gapPct > st.maxPriceGapPct) return skip(`broker price ${mid} differs ${gapPct.toFixed(2)}% from the signal price ${s.price}`);
      const spreadPct = (info.ask - info.bid) / mid * 100;
      if (spreadPct > st.maxSpreadPct) return skip(`spread ${spreadPct.toFixed(3)}% is above the ${st.maxSpreadPct}% limit`);
      const positions = await this.#call('positions', { magic: st.magic });
      if (positions.some(p => p.symbol === symbol)) return skip(`a ${symbol} position is already open`);
      if (positions.length >= st.maxOpenPositions) return skip(`already ${positions.length} open terminal positions (limit ${st.maxOpenPositions})`);
      const lots = st.riskPct > 0
        ? calcLots({ balance: info.balance, riskPct: st.riskPct, entry: mid, stop: s.stop, tickValue: info.tickValue, tickSize: info.tickSize, minLot: info.minLot, maxLot: info.maxLot, step: info.step })
        : normalizeLot(st.fixedLot, info);
      if (!(lots > 0)) return skip('could not size the lot from this symbol’s tick value');
      const beMode = st.exitStyle === 'be-t2' && s.t2;
      const tp = beMode ? s.t2 : s.t1;
      const res = await this.#call('order', {
        symbol, side: s.side, volume: lots, sl: s.stop, tp,
        magic: st.magic, comment: `TT ${s.market} #${s.id}`.slice(0, 31),
      });
      const note = `MT5 ticket ${res.ticket ?? '?'}${beMode ? '; take profit at target 2, stop moves to breakeven + buffer at target 1' : ''}`;
      return this.#record({ signal: s, mode, symbol, lots, price: res.price ?? mid, status: 'FILLED', ticket: res.ticket ?? null, note });
    } catch (err) {
      this.lastError = err.message;
      return this.#record({ signal: s, mode, symbol, status: 'FAILED', note: err.message });
    }
  }

  async #closeFor(s, symbol, mode) {
    if (mode === 'paper') {
      return this.#record({ signal: s, mode, symbol, status: 'WOULD_CLOSE', note: 'Paper: the open position would have been closed on the direction flip.' });
    }
    await this.#ensureBridge();
    const r = await this.#call('close', { symbol, magic: this.settings.magic });
    return this.#record({ signal: s, mode, symbol, status: 'CLOSED', note: `closed ${r.closed} position(s) on the direction flip` });
  }

  /* ---- breakeven exit: at target 1, move the stop to entry + a small buffer and hold to target 2 ---- */

  sweepBreakeven() {
    this.chain = this.chain.then(() => this.#sweep()).catch(err => {
      this.lastError = err.message;
      console.warn('[mt5]', err.message);
    });
    return this.chain;
  }

  startMonitor(ms = 5000) {
    if (this.monitorTimer) return;
    this.monitorTimer = setInterval(() => { this.sweepBreakeven(); }, ms);
    this.monitorTimer.unref?.();
  }

  async #sweep() {
    const st = this.settings;
    if (this.effectiveMode() !== 'live' || st.exitStyle !== 'be-t2') return;
    await this.#ensureBridge();
    const positions = await this.#call('positions', { magic: st.magic });
    const ticks = new Map();
    for (const p of positions) {
      const ex = this.byTicket.get(p.ticket);
      if (!ex || ex.beMoved || !ex.t1) continue;
      const dir = p.type === 0 ? 1 : -1; // POSITION_TYPE_BUY = 0, SELL = 1
      const entry = Number(p.price_open);
      const riskDist = Math.abs(entry - (ex.stop ?? entry));
      if (!(entry > 0) || !(riskDist > 0)) continue;
      const be = entry + dir * riskDist * (st.beBufferPct / 100);
      const eps = riskDist * 1e-6 + 1e-12;
      if (dir > 0 && (p.sl ?? -Infinity) >= be - eps) continue; // already at or past breakeven
      if (dir < 0 && (p.sl ?? Infinity) <= be + eps) continue;
      if (!ticks.has(p.symbol)) ticks.set(p.symbol, await this.#call('symbol', { symbol: p.symbol }));
      const info = ticks.get(p.symbol);
      const price = dir > 0 ? info.ask : info.bid;
      if (!(price > 0)) continue;
      const hitT1 = dir > 0 ? price >= ex.t1 : price <= ex.t1;
      if (!hitT1) continue;
      if (dir > 0 ? be >= price : be <= price) continue; // breakeven stop must still sit behind the market
      const pseudo = { id: ex.signalId, market: ex.market, side: ex.side, price: ex.price, stop: ex.stop, t1: ex.t1, t2: ex.t2 };
      try {
        const tp = p.tp || ex.t2 || ex.t1;
        const res = await this.#call('modify', { ticket: p.ticket, symbol: p.symbol, sl: be, tp, magic: st.magic });
        ex.beMoved = true;
        this.#record({
          signal: { ...pseudo, type: 'BE_MOVED' }, mode: 'live', symbol: p.symbol, lots: p.volume ?? ex.lots,
          price: res.price ?? price, status: 'BE_MOVED', ticket: p.ticket,
          note: `stop moved to ${Number(be.toFixed(5))} (breakeven + ${st.beBufferPct}% of risk) after target 1; holding to target 2`,
        });
      } catch (err) {
        this.lastError = err.message;
        this.#record({ signal: { ...pseudo, type: 'BE_MOVED' }, mode: 'live', symbol: p.symbol, status: 'FAILED', ticket: p.ticket, note: `breakeven move failed: ${err.message}` });
      }
    }
  }

  #record({ signal: s, mode, symbol, lots = null, price = null, status, note, ticket = null }) {
    const rec = {
      at: Date.now(), signalId: s.id, market: s.market, symbol, side: s.side, type: s.type, mode,
      lots, price: price ?? s.price, stop: s.stop, t1: s.t1, t2: s.t2 ?? null, ticket, status, note,
    };
    this.executions.push(rec);
    if (ticket != null && status === 'FILLED' && mode === 'live') this.byTicket.set(ticket, { ...rec, beMoved: false });
    this.#persistTrades();
    try { this.onExec?.(rec); } catch { /* the page must never break execution */ }
    return rec;
  }

  /* ---- connection ---- */

  async testConnection() {
    try {
      await this.#ensureBridge();
      const info = await this.#call('account', {});
      this.account = info;
      return { ok: true, account: info, python: this.transport ? 'test bridge' : this.#pythonCommand().cmd };
    } catch (err) {
      this.lastError = err.message;
      return { ok: false, error: err.message };
    }
  }

  async closeAll() {
    if (this.effectiveMode() !== 'live') return { ok: false, error: 'Live mode is off, so there is nothing to close from here. Close positions in MT5 itself.' };
    try {
      await this.#ensureBridge();
      const r = await this.#call('close', { magic: this.settings.magic });
      this.#record({ signal: { id: null, market: 'ALL', side: 0, type: 'CLOSE_ALL', price: null, stop: null, t1: null }, mode: 'live', symbol: '*', status: 'CLOSED', note: `closed ${r.closed} position(s)` });
      return { ok: true, closed: r.closed };
    } catch (err) {
      this.lastError = err.message;
      return { ok: false, error: err.message };
    }
  }

  #connArgs() {
    const s = this.settings;
    const a = {};
    if (s.terminalPath) a.path = s.terminalPath;
    if (s.login) a.login = Number(s.login);
    if (s.password) a.password = s.password;
    if (s.server) a.server = s.server;
    return a;
  }

  #pythonCommand() {
    const exe = this.settings.pythonExe;
    if (exe) return { cmd: exe, args: [] };
    const portable = path.join(ROOT, 'python', 'python.exe');
    if (process.platform === 'win32' && fs.existsSync(portable)) return { cmd: portable, args: [] };
    if (process.platform === 'win32') return { cmd: 'py', args: ['-3'] };
    return { cmd: 'python3', args: [] };
  }

  async #ensureBridge() {
    if (this.initialised) return;
    if (!this.transport && !this.proc) this.#spawn();
    const account = await this.#callRaw('init', this.#connArgs());
    this.account = account;
    this.initialised = true;
  }

  async #call(cmd, args) {
    if (this.transport) {
      if (cmd !== 'init' && !this.initialised) {
        this.account = await this.transport.call('init', this.#connArgs());
        this.initialised = true;
      }
      return this.transport.call(cmd, args);
    }
    return this.#callRaw(cmd, args);
  }

  #callRaw(cmd, args) {
    if (this.transport) return this.transport.call(cmd, args);
    if (!this.proc) return Promise.reject(new Error('MT5 bridge is not running'));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`MT5 bridge timed out on “${cmd}”`)); }, 25000);
      this.pending.set(id, { resolve, reject, timer });
      this.proc.stdin.write(`${JSON.stringify({ id, cmd, args })}\n`);
    });
  }

  #spawn() {
    const { cmd, args } = this.#pythonCommand();
    let proc;
    try {
      proc = spawn(cmd, [...args, BRIDGE], { cwd: ROOT, windowsHide: true });
    } catch (err) {
      throw new Error(`could not start Python (${cmd}): ${err.message}. Install Python 3 on PATH, or put a portable one in the python folder.`);
    }
    this.proc = proc;
    let tail = '';
    proc.stderr.on('data', c => { tail = (tail + c).slice(-2000); this.lastError = tail.trim().split('\n').at(-1) || this.lastError; });
    proc.on('error', err => { this.lastError = `could not start Python (${cmd}): ${err.message}`; });
    readline.createInterface({ input: proc.stdout }).on('line', line => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new Error(msg.error || 'MT5 bridge error'));
    });
    proc.on('exit', () => {
      for (const [id, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error('MT5 bridge stopped. Is Python and the MetaTrader5 package installed? Run SETUP on Windows.')); }
      this.pending.clear();
      this.proc = null;
      this.initialised = false;
    });
  }

  shutdown() {
    clearInterval(this.monitorTimer);
    this.monitorTimer = null;
    this.chain = this.chain.then(async () => {
      if (this.proc) {
        try { this.proc.stdin.write(`${JSON.stringify({ id: ++this.seq, cmd: 'shutdown', args: {} })}\n`); } catch { /* closing anyway */ }
        setTimeout(() => { try { this.proc?.kill(); } catch { /* already gone */ } this.proc = null; }, 150);
      }
    });
    return this.chain;
  }
}
