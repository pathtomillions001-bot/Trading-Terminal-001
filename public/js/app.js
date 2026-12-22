import { drawChart, drawFlow, drawProfile, rgb } from './draw.js';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const num = (v, d) => (v == null ? '–' : v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }));
const pct = v => (v == null ? '–' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(Math.abs(v) < 0.1 ? 3 : 2)}%`);
const cls = s => (s > 0 ? 'up' : s < 0 ? 'dn' : 'flat');
const RERANK_MS = 5000; // tiles swap places at most this often, so the eye can follow

const f = { side: 0, tf: '', sort: 'strength' };
let S = null;
let view = localStorage.getItem('view') || 'best'; // 'best', a group id or a market id
let lanes = [];
let lanesKey = '';
let order = [];
let rankedAt = 0;
let lastMsg = 0;
let dialog = null; // null | 'signals' | 'help' | 'mt5' | { m, tf }
let mt5 = null; // MT5 panel data from the server
const tileEls = new Map();
const cardEls = new Map();

const market = id => S.markets.find(m => m.id === id);
const info = id => S.all.find(m => m.id === id);
const setHtml = (el, html) => {
  if (el._html !== html) {
    el._html = html;
    el.innerHTML = html;
  }
};

/* ---- tiles ---- */

/** How many tiles per column, strongest (rightmost) column first. */
function columns(n, cols) {
  if (n <= cols) return Array(n).fill(1);
  const w = cols === 4 ? [0.16, 0.22, 0.29, 0.33] : Array(cols).fill(1 / cols);
  const out = w.map(x => Math.max(1, Math.floor(x * n)));
  for (let i = cols - 1; out.reduce((a, b) => a + b, 0) < n; i = (i + cols - 1) % cols) out[i]++;
  return out;
}

function layout(W, H, list) {
  const cols = W < 480 ? 3 : 4;
  const widths = cols === 4 ? [0.32, 0.25, 0.225, 0.205] : [0.36, 0.33, 0.31];
  const up = list.filter(t => t.group > 0);
  const dn = list.filter(t => t.group < 0);
  let share = list.length ? up.length / list.length : 0.5;
  if (up.length && dn.length) share = Math.min(0.74, Math.max(0.26, share));
  const split = share * H;
  const gap = 4;
  const rects = new Map();
  for (const [group, y0, y1] of [[up, 0, dn.length ? split - 7 : H], [dn, up.length ? split + 7 : 0, H]]) {
    let i = 0;
    let right = W;
    columns(group.length, cols).forEach((count, c) => {
      const w = widths[c] * W;
      const h = (y1 - y0 + gap) / count;
      for (let r = 0; r < count; r++, i++) {
        rects.set(group[i].id, { x: right - w, y: y0 + r * h, w: w - gap, h: h - gap, rank: i + 1, group: group[i].group });
      }
      right -= w;
    });
  }
  return { rects, split };
}

function filtered() {
  return S.tiles.filter(t => (!f.tf || t.tf === f.tf) && (!f.side || t.group === f.side));
}

const SORTS = {
  strength: (a, b) => b.strength - a.strength || b.agree - a.agree,
  move: (a, b) => Math.abs(b.chg) / b.atrPct - Math.abs(a.chg) / a.atrPct,
  zone: (a, b) => (a.zone?.dist ?? 99) - (b.zone?.dist ?? 99),
};

function zoneText(t) {
  if (!t.zone) return 'NO ZONE';
  if (t.zone.status === 'IN') return 'IN ZONE';
  return t.zone.dist < 0.5 ? 'NEAR ZONE' : `ZONE ${t.zone.distPct.toFixed(2)}%`;
}

function renderTiles() {
  const list = filtered();
  const ids = new Set(list.map(t => t.id));
  const now = performance.now();
  if (now - rankedAt > RERANK_MS || order.length !== ids.size || order.some(id => !ids.has(id))) {
    order = [...list].sort(SORTS[f.sort]).map(t => t.id);
    rankedAt = now;
  }
  const byId = new Map(list.map(t => [t.id, t]));
  const sorted = order.map(id => byId.get(id));
  const box = $('tiles');
  const lay = layout(box.clientWidth, box.clientHeight, sorted);
  for (const [id, el] of tileEls) {
    if (!ids.has(id)) {
      el.remove();
      tileEls.delete(id);
    }
  }
  for (const t of sorted) {
    let el = tileEls.get(t.id);
    if (!el) {
      el = document.createElement('button');
      el.innerHTML = '<span class="th"></span><canvas></canvas>';
      el.onclick = () => openDetail(t.m, t.tf);
      box.append(el);
      tileEls.set(t.id, el);
    }
    const r = lay.rects.get(t.id);
    const m = market(t.m);
    el.className = `tile ${cls(t.group)}${r.rank <= 2 && r.w > 110 ? ' top' : ''}${t.side ? '' : ' weak'}`;
    el.style.cssText = `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px`;
    el.setAttribute('aria-label', `${t.m} ${t.tf}, ${t.side > 0 ? 'bullish' : t.side < 0 ? 'bearish' : 'mixed'}, strength ${t.strength}`);
    setHtml(el.firstChild, `<span class="tn"><b>${m.short}</b><i>${t.tf}</i><em>${t.strength}</em></span>
      <span class="tc"><span class="${cls(t.chg)}">${pct(t.chg)}</span><span class="dots">${t.checks.map(c => `<i class="${cls(c.side)}"></i>`).join('')}</span></span>
      <span class="tz">${zoneText(t)}</span>`);
    drawProfile(el.lastChild, t, m.price, v => num(v, m.decimals));
  }
  const box0 = box.offsetLeft;
  const top = box.offsetTop;
  return {
    splitY: top + lay.split,
    rects: sorted.map(t => {
      const r = lay.rects.get(t.id);
      return { id: t.id, m: t.m, group: t.group, x: box0 + r.x, r: box0 + r.x + r.w, cy: top + r.y + r.h / 2 };
    }),
  };
}

/* ---- cards ---- */

const STATE = {
  MIXED: () => 'Timeframes disagree. No trade.',
  NO_ZONE: () => 'No good zone nearby. No trade yet.',
  WAIT: s => `Wait: price is ${s.zone.distPct.toFixed(2)}% from the ${s.zone.tf} zone`,
  NEAR: s => `Close to the ${s.zone.tf} zone`,
  IN_ZONE: s => `In the ${s.zone.tf} zone now`,
};

function planTags(m) {
  const { plan, zone } = m.setup;
  if (!plan) return [];
  return [
    { k: 'T2', p: plan.t2.p, c: rgb(m.setup.side) },
    { k: 'T1', p: plan.t1.p, c: rgb(m.setup.side) },
    { k: 'Z', p: (zone.lo + zone.hi) / 2, c: '225,232,238' },
    { k: 'SL', p: plan.stop, c: '255,179,71' },
  ];
}

function cardHtml(m) {
  if (!m.ready) {
    return `<div class="ch"><div><h2>${m.id}</h2><small>${esc(m.name)}</small></div></div><p class="cs wrap">${m.status.state === 'down' ? 'Not connected, trying again every 30 seconds. ' : ''}${esc(m.status.note || 'Loading')}</p>`;
  }
  const s = m.setup;
  const p = s.plan;
  const n = v => num(v, m.decimals);
  const word = s.side > 0 ? 'BULLISH' : s.side < 0 ? 'BEARISH' : 'MIXED';
  const total = p ? Math.abs(p.t2.p - p.stop) : 0;
  const at = v => (total ? Math.min(100, Math.max(0, (Math.abs(v - p.stop) / total) * 100 * (Math.sign(v - p.stop) === s.side ? 1 : 0))) : 0);
  const warn = m.status.state === 'live' ? s.cautions[0] : `Feed ${m.status.state}: prices are old`;
  return `<div class="ch"><div class="cn"><h2>${m.id}</h2><small>${esc(m.name)}</small></div>
      <div class="cb"><span class="badge">${word}</span><span class="ring" style="--s:${s.score}" title="Setup score out of 100"><b>${s.score}</b></span></div>
      <div class="cq"><div class="cp">${pct(m.chg)}</div><div class="cv">${n(m.price)} <span>${m.price >= m.dayOpen ? '+' : '−'}${n(Math.abs(m.price - m.dayOpen))}</span></div></div></div>
    <p class="cs"><b>${STATE[s.state](s)}</b>${warn ? `<span title="${esc(s.cautions.join('; '))}">${esc(warn)}${s.cautions.length > 1 ? ` +${s.cautions.length - 1}` : ''}</span>` : ''}</p>
    ${p ? `<dl>
      <div class="sl"><dt>Stop</dt><dd>${n(p.stop)}</dd></div>
      <div><dt>Zone</dt><dd>${n(s.zone.lo)}–${n(s.zone.hi)}</dd></div>
      <div class="tg"><dt>Target 1</dt><dd title="${esc(p.t1.label)}">${n(p.t1.p)}</dd></div>
      <div class="tg"><dt>Target 2</dt><dd title="${esc(p.t2.label)}">${n(p.t2.p)}</dd></div>
      <div class="rr"><dt>Risk ${p.riskPct.toFixed(2)}%</dt><dd>1:${p.rr1} / 1:${p.rr2}</dd></div></dl>
    <div class="track"><i style="width:${at(p.entry)}%"></i><u style="left:${at(p.t1.p)}%"></u><s style="left:${at(m.price)}%"></s></div>` : ''}`;
}

function renderCards(tiles) {
  const box = $('cards');
  const list = S.markets.filter(m => (!f.side || !m.ready || m.group === f.side))
    .sort((a, b) => (b.ready ? b.group : -2) - (a.ready ? a.group : -2) || (b.setup?.score ?? 0) - (a.setup?.score ?? 0));
  for (const [id, el] of cardEls) {
    if (!list.some(m => m.id === id)) {
      el.remove();
      cardEls.delete(id);
    }
  }
  const links = [];
  let prev = 0;
  list.forEach((m, i) => {
    let el = cardEls.get(m.id);
    if (!el) {
      el = document.createElement('article');
      el.innerHTML = '<div class="ct"></div><div class="cc"><canvas></canvas><span class="oi"></span></div>';
      cardEls.set(m.id, el);
    }
    if (box.children[i] !== el) box.insertBefore(el, box.children[i] || null);
    const side = m.ready ? m.group : 0;
    const big = side !== prev;
    el.className = `card ${cls(side)}${big ? ' big' : ''}${m.ready && !m.setup.side ? ' mixed' : ''}${m.setup?.state === 'IN_ZONE' ? ' hot' : ''}`;
    prev = side;
    setHtml(el.firstChild, cardHtml(m));
    const cc = el.lastChild;
    cc.hidden = !m.ready;
    if (!m.ready) return;
    setHtml(cc.lastChild, m.oi ? `<b>${m.oi.label}</b> OI ${pct(m.oi.chg)}${m.book == null ? '' : `<span> · Book ${m.book > 0 ? '+' : ''}${Math.round(m.book)}</span>`}` : '');
    const z = m.setup.zone;
    drawChart(cc.firstChild, m.chart, { side: m.group, zones: z ? [{ ...z, side: m.setup.side, text: `${z.tf} OB` }] : [], tags: planTags(m), fmt: v => num(v, m.decimals) });
    const best = tiles.rects.filter(r => r.m === m.id && r.group === m.group).sort((a, b) => b.r - a.r)[0];
    if (best) links.push({ side: m.group, x0: best.r, y0: best.cy, x1: box.offsetLeft, y1: box.offsetTop + Math.min(box.clientHeight - 12, Math.max(12, el.offsetTop + el.offsetHeight / 2 - box.scrollTop)) });
  });
  return links;
}

/* ---- dialogs ---- */

const TYPE = { IN_ZONE: 'In zone', NEAR_ZONE: 'Near zone', FLIP: 'Direction changed' };
const RESULT = { TARGET: 'Target hit', STOP: 'Stopped', OPEN: 'Running', EXPIRED: 'Expired' };
const clock = ms => new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });


/* ---- MT5 panel ---- */

function mt5Rows(list) {
  return (list || []).map(e => `<tr class="${cls(e.side)}"><td>${clock(e.at)}</td><td><b>${esc(e.market)}</b></td><td>${esc(e.symbol || '')}</td><td>${e.side > 0 ? 'Buy' : e.side < 0 ? 'Sell' : '—'}</td><td>${esc(e.mode)}</td><td>${e.lots ?? '–'}</td><td>${num(e.price, 2)}</td><td>${num(e.stop, 2)}</td><td>${num(e.t1, 2)}</td><td>${esc(e.status)}</td><td title="${esc(e.note || '')}">${esc(e.note || '')}</td></tr>`).join('') || '<tr><td colspan="11">Nothing yet. Paper and live trades appear here as signals fire.</td></tr>';
}

function mt5StatusHtml(sum) {
  if (!sum) return '';
  const mode = sum.mode === 'live' ? '<span class="bad"><b>LIVE</b></span> — real orders will be sent for confirmed in-zone signals.'
    : sum.mode === 'paper' ? '<span class="good"><b>PAPER</b></span> — trades are only logged, nothing is sent to MT5.'
    : '<b>OFF</b> — signals only, no orders.';
  const acc = sum.account ? ` Connected: account ${sum.account.login}, balance ${num(sum.account.balance, 2)} ${esc(sum.account.currency || '')} (${esc(sum.account.company || '')}).` : '';
  const blocked = sum.liveBlockedDemo ? ' <span class="bad">Live is blocked right now because simulated prices are running.</span>' : '';
  const err = sum.lastError ? `<br><span class="bad">${esc(sum.lastError)}</span>` : '';
  return `${mode}${acc} Trades today: ${sum.today}.${blocked}${err}`;
}

function mt5Form(d) {
  const s = d.settings;
  const v = x => esc(x ?? '');
  const checked = id => (!s.markets.length || s.markets.includes(id)) ? 'checked' : '';
  return `<h2>MT5 auto-trade</h2>
  <div class="warnbox"><b>Off by default.</b> Paper mode only writes down the trades it <i>would</i> send. Live mode sends real orders to the MT5 account below, at the signal's stop and target (or breakeven at target 1, then target 2, if that exit style is chosen), sized by your risk %. Signals come from exchange prices, so your broker's price differs a little — a trade is skipped if the broker price moved too far from the signal. <b>Test on a demo account first.</b> Settings stay on this computer in data/mt5.json; the password is never shown on screen.</div>
  <div class="mtf">
    <h3>Mode</h3>
    <label>Auto-trade mode<select id="mtMode">
      <option value="off" ${s.mode === 'off' ? 'selected' : ''}>Off — signals only</option>
      <option value="paper" ${s.mode === 'paper' ? 'selected' : ''}>Paper — log only, no orders</option>
      <option value="live" ${s.mode === 'live' ? 'selected' : ''}>Live — send real MT5 orders</option></select></label>
    <label class="checkrow"><input type="checkbox" id="mtAck" ${s.liveConfirmed ? 'checked' : ''}> I understand live trading can lose money</label>
    <h3>MT5 account — leave blank to use the MT5 terminal you already opened and logged into</h3>
    <label class="wide">MT5 terminal path (terminal64.exe)<input id="mtPath" value="${v(s.terminalPath)}" placeholder="C:\\Program Files\\MetaTrader 5\\terminal64.exe"></label>
    <label>Account login<input id="mtLogin" inputmode="numeric" value="${v(s.login)}" placeholder="12345678"></label>
    <label>Password<input id="mtPass" type="password" autocomplete="off" placeholder="${s.passwordSet ? 'Saved on this computer — blank keeps it' : 'Your MT5 password'}"></label>
    <label>Server<input id="mtServer" value="${v(s.server)}" placeholder="Broker-DemoServer"></label>
    <label>Python executable (blank = auto)<input id="mtPython" value="${v(s.pythonExe)}" placeholder="blank = auto"></label>
    <h3>Money and safety limits</h3>
    <label>Risk per trade % (0 = use fixed lot, hard max 5)<input id="mtRisk" type="number" step="0.1" min="0" max="5" value="${s.riskPct}"></label>
    <label>Fixed lot (when risk % is 0)<input id="mtFixed" type="number" step="0.01" min="0.01" value="${s.fixedLot}"></label>
    <label>Minimum reward:risk<input id="mtRR" type="number" step="0.1" min="0.5" value="${s.minRR}"></label>
    <label>Magic number (labels this terminal's trades)<input id="mtMagic" type="number" value="${s.magic}"></label>
    <label>Exit style<select id="mtExit">
      <option value="t1" ${s.exitStyle !== 'be-t2' ? 'selected' : ''}>Close at Target 1</option>
      <option value="be-t2" ${s.exitStyle === 'be-t2' ? 'selected' : ''}>Breakeven at Target 1, hold to Target 2</option></select></label>
    <label>Breakeven buffer (% of risk distance)<input id="mtBeBuffer" type="number" step="1" min="0" max="100" value="${s.beBufferPct ?? 10}"></label>
    <label>Max trades per day<input id="mtMaxTrades" type="number" min="1" value="${s.maxTradesPerDay}"></label>
    <label>Max open positions (this terminal)<input id="mtMaxOpen" type="number" min="1" value="${s.maxOpenPositions}"></label>
    <label>Skip if broker price differs by %<input id="mtGap" type="number" step="0.1" min="0" value="${s.maxPriceGapPct}"></label>
    <label>Skip if spread above %<input id="mtSpread" type="number" step="0.01" min="0" value="${s.maxSpreadPct}"></label>
    <label class="checkrow wide"><input type="checkbox" id="mtFlip" ${s.closeOnFlip ? 'checked' : ''}> Close this terminal's position when the direction flips</label>
    <h3>Symbol names on your broker</h3>
    <div class="wide symgrid">${d.markets.map(m => `<label>${m.id}<input class="mtSym" data-m="${m.id}" value="${esc(s.symbols?.[m.id] || m.mt5)}"></label>`).join('')}</div>
    <h3>Markets allowed to trade (all ticked = every market)</h3>
    <div class="wide mktgrid">${d.markets.map(m => `<label><input type="checkbox" class="mtMkt" data-m="${m.id}" ${checked(m.id)}>${m.id}</label>`).join('')}</div>
  </div>
  <div class="opts" style="margin-top:14px"><button data-mt="save">Save settings</button><button data-mt="test">Test MT5 connection</button><button data-mt="closeall">Close all terminal trades</button></div>
  <div id="mt5Status">${mt5StatusHtml(d.summary)}</div>
  <h2 style="margin-top:18px">Trade log</h2>
  <div class="scroll"><table><thead><tr><th>Time<th>Market<th>Symbol<th>Side<th>Mode<th>Lot<th>Price<th>Stop<th>Target<th>Status<th>Note</thead><tbody id="mt5LogBody">${mt5Rows(d.executions)}</tbody></table></div>`;
}

async function loadMt5() {
  try { mt5 = await (await fetch('api/mt5')).json(); } catch { /* the status line explains */ }
}

function collectMt5() {
  const g = id => $(id)?.value ?? '';
  const patch = {
    mode: $('mtMode').value, liveConfirmed: $('mtAck').checked,
    terminalPath: g('mtPath'), login: g('mtLogin'), password: g('mtPass'), server: g('mtServer'), pythonExe: g('mtPython'),
    riskPct: g('mtRisk'), fixedLot: g('mtFixed'), minRR: g('mtRR'), magic: g('mtMagic'),
    maxTradesPerDay: g('mtMaxTrades'), maxOpenPositions: g('mtMaxOpen'), maxPriceGapPct: g('mtGap'), maxSpreadPct: g('mtSpread'),
    closeOnFlip: $('mtFlip').checked, exitStyle: $('mtExit').value, beBufferPct: g('mtBeBuffer'), symbols: {}, markets: [],
  };
  document.querySelectorAll('.mtSym').forEach(el => patch.symbols[el.dataset.m] = el.value);
  document.querySelectorAll('.mtMkt').forEach(el => { if (el.checked) patch.markets.push(el.dataset.m); });
  if (mt5 && patch.markets.length === mt5.markets.length) patch.markets = [];
  return patch;
}

async function postMt5(pathName, body) {
  const res = await fetch(pathName, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return res.json().catch(() => ({ error: 'bad reply from the terminal' }));
}

function rebuildMt5(note) {
  if (dialog !== 'mt5' || !mt5) return;
  $('dlgBody')._html = '';
  $('dlgBody').innerHTML = mt5Form(mt5);
  if (note && $('mt5Status')) $('mt5Status').innerHTML = note;
}

async function mt5Action(kind) {
  const status = html => { if ($('mt5Status')) $('mt5Status').innerHTML = html; };
  try {
    if (kind === 'closeall') {
      if (!confirm('Close every MT5 position opened by this terminal?')) return;
      status('Closing…');
      const r = await postMt5('api/mt5/closeall', {});
      await loadMt5();
      rebuildMt5(r.ok ? `<span class="good">Closed ${r.closed} position(s).</span>` : `<span class="bad">${esc(r.error || 'Could not close.')}</span>`);
      return;
    }
    status('Saving…');
    const saved = await postMt5('api/mt5/settings', collectMt5());
    if (!saved.ok) return status(`<span class="bad">${esc(saved.error || 'Could not save.')}</span>`);
    if (kind === 'test') {
      status('Testing the connection to MT5…');
      const r = await postMt5('api/mt5/test', {});
      await loadMt5();
      const note = r.ok
        ? `<span class="good">Connected.</span> Account ${esc(r.account.login)}, balance ${num(r.account.balance, 2)} ${esc(r.account.currency || '')} at ${esc(r.account.company || '')}${r.account.trade_allowed ? '' : ' — <span class="bad">this account is not allowed to trade from here (check Algo Trading in MT5)</span>'}.`
        : `<span class="bad">${esc(r.error || 'Connection failed.')}</span>`;
      return rebuildMt5(note);
    }
    await loadMt5();
    rebuildMt5('<span class="good">Settings saved on this computer.</span>');
  } catch {
    status('<span class="bad">Could not reach the terminal server. Is it still running?</span>');
  }
}

function renderDialog() {
  if (dialog === 'signals') {
    const rows = S.signals.map(s => {
      const n = v => num(v, info(s.market)?.decimals ?? 2);
      return `<tr class="${cls(s.side)}"><td>${clock(s.at)}</td><td><b>${esc(s.market)}</b></td><td>${s.side > 0 ? 'Buy' : 'Sell'} side</td><td>${TYPE[s.type] || ''}</td><td>${n(s.price)}</td><td>${n(s.stop)}</td><td>${n(s.t1)}</td><td>${RESULT[s.result] || ''}</td></tr>`;
    }).join('');
    const tally = S.tally.map(t => `<span><b>${esc(t.market)}</b> ${t.target} target · ${t.stop} stopped · ${t.open} running</span>`).join('');
    setHtml($('dlgBody'), `<h2>Signals and results</h2><div class="tally">${tally || 'No “in zone” signals yet.'}</div>
      <div class="scroll"><table><thead><tr><th>Time<th>Market<th>Side<th>Signal<th>Price<th>Stop<th>Target 1<th>Result</thead><tbody>${rows || '<tr><td colspan="8">Nothing yet. A signal must hold for one minute before it is logged.</td></tr>'}</tbody></table></div>
      <p>Results are before trading costs. Judge a market only after 50 or more finished signals.</p>`);
  } else if (dialog === 'markets') {
    const rows = S.groups.map(g => `<tr class="gh"><th colspan="7">${g.name}</th></tr>${S.all.filter(m => m.group === g.id).map(m => `<tr class="${cls(m.side)}">
      <td><button class="go" data-go="${m.id}"><b>${m.id}</b> <small>${esc(m.name)}</small></button></td>
      ${m.ready ? `<td>${num(m.price, m.decimals)}</td><td class="${cls(m.chg)} c">${pct(m.chg)}</td><td class="c">${m.side > 0 ? 'Bullish' : m.side < 0 ? 'Bearish' : 'Mixed'}</td><td>${m.score}</td><td>${rowState(m)}</td>`
    : `<td></td><td>${m.status === 'down' ? 'Not connected' : 'Loading'}</td><td></td><td></td><td></td>`}
      <td><button class="bell" data-bell="${m.id}" aria-pressed="${!muted.has(m.id)}" aria-label="Alerts for ${m.id}">${muted.has(m.id) ? 'Off' : 'On'}</button></td></tr>`).join('')}`).join('');
    setHtml($('dlgBody'), `<h2>All markets</h2>
      <div class="opts"><button data-all="on">All alerts on</button><button data-all="off">All off</button><button data-zone aria-pressed="${zoneOnly}">Only alert when price is in the zone</button></div>
      <div class="scroll"><table class="mk"><thead><tr><th>Market<th>Price<th>Today<th>Direction<th>Score<th>Setup<th>Alerts</thead><tbody>${rows}</tbody></table></div>`);
  } else if (dialog === 'mt5') {
    if (!mt5) {
      setHtml($('dlgBody'), '<h2>MT5 auto-trade</h2><p>Loading settings…</p>');
      return;
    }
    if (!$('mtMode')) setHtml($('dlgBody'), mt5Form(mt5));
    else { // the state tick must not rebuild the form while it is being filled in
      const lb = $('mt5LogBody');
      if (lb) lb.innerHTML = mt5Rows(mt5.executions);
      const st = $('mt5Status');
      if (st) st.innerHTML = mt5StatusHtml(S?.mt5);
    }
  } else if (dialog?.m) {
    const t = S.tiles.find(x => x.m === dialog.m && x.tf === dialog.tf);
    const m = market(dialog.m);
    if (!t || !m) return;
    if (!$('dChart')) {
      $('dlgBody')._html = '';
      $('dlgBody').innerHTML = '<h2 id="dTitle"></h2><canvas id="dChart"></canvas><div id="dChecks"></div>';
    }
    $('dTitle').className = cls(t.side);
    $('dTitle').textContent = `${m.id} ${t.tf} · ${t.side > 0 ? 'Bullish' : t.side < 0 ? 'Bearish' : 'Mixed'} · strength ${t.strength}`;
    setHtml($('dChecks'), t.checks.map(c => `<div class="${cls(c.side)}"><b>${esc(c.label)}</b><span class="meter"><i style="width:${c.side ? c.rank * 100 : 0}%"></i></span><span>${c.side ? `${c.side > 0 ? 'Bullish' : 'Bearish'}, stronger than ${Math.round(c.rank * 100)}% of its past` : 'Flat, counts for neither side'}</span></div>`).join('')
      + (t.known < 0.9 ? `<p>This exchange does not publish past buy/sell sides, so the split is known for ${Math.round(t.known * 100)}% of the volume here.</p>` : ''));
    if (dialog.data) {
      drawChart($('dChart'), dialog.data, { big: true, side: t.group, zones: dialog.data.zones.map(z => ({ ...z, text: `${z.quality}` })), tags: [{ k: '', p: m.price, c: '240,245,248' }], fmt: v => num(v, m.decimals) });
    }
  }
}

async function loadDetail() {
  const d = dialog;
  if (!d?.m) return;
  const res = await fetch(`api/detail?m=${d.m}&tf=${d.tf}`).catch(() => null);
  if (res?.ok && dialog === d) {
    d.data = await res.json();
    renderDialog();
  }
}

const rowState = m => (m.open ? '' : 'Closed · ') + ({ MIXED: 'No trade', NO_ZONE: 'No zone nearby', WAIT: `Wait, ${m.distPct}% away`, NEAR: 'Near zone', IN_ZONE: 'In zone' })[m.state];

function open(what) {
  dialog = what;
  $('dlgBody')._html = '';
  $('dlgBody').innerHTML = '';
  if (what === 'help') setHtml($('dlgBody'), HELP);
  if (!$('dlg').open) $('dlg').showModal();
  renderDialog();
  if (what === 'mt5') loadMt5().then(() => { if (dialog === 'mt5') renderDialog(); });
}
const openDetail = (m, tf) => {
  open({ m, tf });
  loadDetail();
};
setInterval(loadDetail, 5000);

const HELP = `<h2>How to read this</h2><dl class="help">
<dt>Left: today against the past</dt><dd>White lines are today, from the 17:00 New York open. Coloured lines are the same hours of the last 30 trading days. 1× is one average daily range, so all markets share one scale.</dd>
<dt>Tabs</dt><dd>“Best” shows the five strongest setups in open markets, at most two from one group because those often move together. The list button on the left shows every market and lets you choose which ones alert you.</dd>
<dt>Middle: each market on 5 timeframes</dt><dd>The strongest are on the right. The five dots are the checks: average price (VWAP), busiest price (POC), buyers against sellers, last 12 candles and order book. The box is the nearest order block, the white tag the busiest price. Click a tile for its chart.</dd>
<dt>Right: one plan per market</dt><dd>Wait for price to reach the zone. SL is where the idea is wrong; T1 and T2 are the next levels ahead. The ring is a score, not a chance of winning.</dd>
<dt>Prices</dt><dd>These come from exchange contracts that follow each market. Your broker's price will differ a little, so shift levels to match it. NASDAQ and SP500 show the QQQ and SPY funds' prices, not index points. Stocks only signal during New York's main session.</dd>
<dt>MT5 auto-trade (bolt button, left rail)</dt><dd>Off by default. Paper mode only logs the trades it would send. Live mode sends real orders to your MT5 broker account for confirmed in-zone signals, at the signal stop and target (or breakeven at target 1, then target 2, if that exit style is chosen), sized by your risk %. Only the markets and symbol names you set there are used, with daily and open-position limits. Test on a demo account first.</dd></dl>
<p>With MT5 live mode off, nothing here places orders.</p>`;

$('btnSignals').onclick = () => {
  $('sigCount').hidden = true;
  $('sigCount').textContent = '';
  open('signals');
};
$('btnMarkets').onclick = () => open('markets');
$('btnMt5').onclick = () => open('mt5');
$('mt5chip').onclick = () => open('mt5');
$('dlgBody').onclick = e => {
  const d = e.target.closest('button')?.dataset;
  if (!d) return;
  if (d.mt) { void mt5Action(d.mt); return; }
  if (d.go) {
    $('dlg').close();
    return setView(d.go);
  }
  if (d.bell) muted.has(d.bell) ? muted.delete(d.bell) : muted.add(d.bell);
  if (d.all) S.all.forEach(m => (d.all === 'on' ? muted.delete(m.id) : muted.add(m.id)));
  if ('zone' in d) zoneOnly = !zoneOnly;
  localStorage.setItem('muted', JSON.stringify([...muted]));
  localStorage.setItem('zoneOnly', zoneOnly ? '1' : '0');
  renderDialog();
};
$('btnHelp').onclick = () => open('help');
$('dlgClose').onclick = () => $('dlg').close();
// block body on purpose: returning false here would cancel clicks (e.g. checkbox ticks) inside the dialog
$('dlg').onclick = e => { if (e.target === $('dlg')) $('dlg').close(); };
$('dlg').onclose = () => { dialog = null; };

/* ---- alerts ---- */

const muted = new Set(JSON.parse(localStorage.getItem('muted') || '[]'));
let zoneOnly = localStorage.getItem('zoneOnly') !== '0';
let alertsOn = localStorage.getItem('alerts') === '1';
let audio = null;
function beep(side) {
  if (!audio) return;
  [0, 0.16].forEach((d, i) => {
    const o = audio.createOscillator();
    const v = audio.createGain();
    o.frequency.value = side > 0 ? [620, 830][i] : [620, 460][i];
    v.gain.setValueAtTime(0.12, audio.currentTime + d);
    v.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + d + 0.15);
    o.connect(v).connect(audio.destination);
    o.start(audio.currentTime + d);
    o.stop(audio.currentTime + d + 0.16);
  });
}
const showAlerts = () => $('btnAlerts').setAttribute('aria-pressed', String(alertsOn));
// browsers only allow sound after a click
addEventListener('pointerdown', () => { if (alertsOn) audio ||= new AudioContext(); });
$('btnAlerts').onclick = async () => {
  alertsOn = !alertsOn;
  localStorage.setItem('alerts', alertsOn ? '1' : '0');
  showAlerts();
  if (!alertsOn) return;
  audio ||= new AudioContext();
  beep(1);
  if ('Notification' in window && Notification.permission === 'default') await Notification.requestPermission().catch(() => {});
};
showAlerts();

function onSignal(s) {
  const m = info(s.market);
  if (!m || muted.has(s.market) || (zoneOnly && s.type !== 'IN_ZONE')) return; // still kept in the list
  const text = `${s.market}: ${TYPE[s.type]}, ${s.side > 0 ? 'buy' : 'sell'} side at ${num(s.price, m.decimals)}`;
  const el = document.createElement('button');
  el.onclick = () => setView(s.market);
  el.className = cls(s.side);
  el.textContent = text;
  $('toasts').append(el);
  setTimeout(() => el.remove(), 12000);
  const n = $('sigCount');
  n.textContent = Number(n.textContent || 0) + 1;
  n.hidden = false;
  if (!alertsOn) return;
  beep(s.side);
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification(text, { body: s.stop ? `Stop ${num(s.stop, m.decimals)}, target ${num(s.t1, m.decimals)}` : '' });
    } catch { /* phones only allow this from a service worker; the sound and banner still work */ }
  }
}

/* ---- top bar ---- */

function seg(id, key, conv = v => v) {
  $(id).onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    f[key] = conv(b.dataset.v);
    for (const x of $(id).children) x.classList.toggle('on', x === b);
    rankedAt = 0;
    render();
  };
}
$('tabs').onclick = e => {
  const b = e.target.closest('button');
  if (b) setView(b.dataset.v);
};
$('fMarket').onchange = e => setView(e.target.value || 'best');
seg('fSide', 'side', Number);
$('fTf').onchange = e => { f.tf = e.target.value; rankedAt = 0; render(); };
$('fSort').onchange = e => { f.sort = e.target.value; rankedAt = 0; render(); };

function renderBar() {
  setHtml($('tabs'), [{ id: 'best', name: 'Best' }, ...S.groups].map(g => `<button data-v="${g.id}" class="${view === g.id ? 'on' : ''}">${g.name}</button>`).join(''));
  setHtml($('fMarket'), `<option value="">Market…</option>${S.groups.map(g => `<optgroup label="${g.name}">${S.all.filter(m => m.group === g.id).map(m => `<option>${m.id}</option>`).join('')}</optgroup>`).join('')}`);
  const one = S.all.some(m => m.id === view) ? view : '';
  if (document.activeElement !== $('fMarket')) $('fMarket').value = one;
  $('fMarket').classList.toggle('on', Boolean(one));
  const pool = S.tiles.filter(t => !f.tf || t.tf === f.tf);
  const up = pool.filter(t => t.group > 0).length;
  $('nAll').textContent = pool.length;
  $('nUp').textContent = $('cUp').textContent = up;
  $('nDn').textContent = $('cDn').textContent = pool.length - up;
  const mt5chip = $('mt5chip');
  if (S.mt5) {
    mt5chip.className = `chip mt5 ${S.mt5.mode}`;
    mt5chip.textContent = S.mt5.mode === 'live' ? 'MT5 LIVE' : S.mt5.mode === 'paper' ? 'MT5 PAPER' : 'MT5 off';
    mt5chip.title = S.mt5.liveBlockedDemo ? 'Live MT5 is blocked while simulated prices run' : `MT5 auto-trade: ${S.mt5.mode} · ${S.mt5.today} trade(s) today`;
  }
  $('demo').hidden = !S.demo;
  $('session').textContent = S.sessions.length ? S.sessions.join(' + ') : 'Quiet hours';
  const live = S.all.filter(m => m.status === 'live').length;
  const all = S.all.length;
  $('live').className = `chip ${live === all ? 'up' : 'dn'}`;
  $('live').lastChild.textContent = `${live === all ? (S.demo ? 'DEMO' : 'LIVE') : `${live}/${all} LIVE`} ${new Date(S.now).toLocaleTimeString('en-GB')}`;
  const row = m => `<li class="${cls(m.chg)}"><span>${m.short}</span><b>${pct(m.chg)}</b><small>${m.rank == null ? '' : `bigger than ${Math.round(m.rank * 100)}% of days`}</small></li>`;
  const shown = S.markets.filter(m => m.ready).sort((a, b) => b.move - a.move);
  setHtml($('movesUp'), shown.filter(m => m.chg >= 0).map(row).join(''));
  setHtml($('movesDn'), shown.filter(m => m.chg < 0).map(row).join(''));
}

/* ---- loop ---- */

function render() {
  if (!S) return;
  renderBar();
  const tiles = renderTiles();
  const links = renderCards(tiles);
  const visible = new Set(S.markets.map(m => m.id));
  const left = $('left');
  const stacked = left.offsetTop > 20;
  $('flow').style.cssText = stacked ? `top:${left.offsetTop}px;height:${left.offsetHeight}px` : '';
  drawFlow($('flow'), {
    state: S, lanes, visible, leftW: left.offsetWidth, ...tiles, links,
    tilesOn: { up: tiles.rects.filter(r => r.group > 0).length, dn: tiles.rects.filter(r => r.group < 0).length },
  });
  if (dialog && dialog !== 'help') renderDialog();
}

async function loadLanes() {
  const key = S.markets.map(m => `${m.id}:${S.dayStart}:${m.days ?? 0}`).join();
  if (key === lanesKey) return;
  lanesKey = key;
  try {
    const got = await (await fetch(`api/lanes?view=${view}`)).json();
    if (lanesKey !== key) return; // another view was opened meanwhile
    lanes = got;
    render();
  } catch {
    lanesKey = '';
  }
}

let es = null;
function onMt5Exec(r) {
  const el = document.createElement('button');
  el.onclick = () => open('mt5');
  el.className = cls(r.side);
  el.textContent = `MT5 ${r.status}: ${r.market} ${r.side > 0 ? 'buy' : r.side < 0 ? 'sell' : ''}${r.lots ? ` ${r.lots} lot` : ''}${r.mode === 'paper' ? ' (paper)' : ''}`;
  $('toasts').append(el);
  setTimeout(() => el.remove(), 15000);
  loadMt5().then(() => { if (dialog === 'mt5') renderDialog(); });
}

function connect() {
  es?.close();
  es = new EventSource(`api/stream?view=${view}`);
  es.addEventListener('state', onState);
  es.addEventListener('signal', e => S && onSignal(JSON.parse(e.data)));
  es.addEventListener('mt5exec', e => onMt5Exec(JSON.parse(e.data)));
}
function setView(v) {
  view = v;
  localStorage.setItem('view', v);
  rankedAt = 0;
  $('cards').scrollTop = 0;
  connect();
}
function onState(e) {
  S = JSON.parse(e.data);
  if (view !== 'best' && !S.groups.some(g => g.id === view) && !S.all.some(m => m.id === view)) view = 'best';
  // the 4-hour tiles always move further than the 5-minute ones, so compare moves in volatility units
  for (const t of S.tiles) t.atrPct = Math.sqrt({ '5m': 5, '15m': 15, '30m': 30, '1h': 60, '4h': 240 }[t.tf]) * (market(t.m).adrPct || 1);
  lastMsg = performance.now();
  document.body.classList.remove('stale');
  render();
  loadLanes();
}
connect();
$('cards').onscroll = () => render();
setInterval(() => {
  if (performance.now() - lastMsg < 6000) return;
  document.body.classList.add('stale');
  $('live').className = 'chip dn';
  $('live').lastChild.textContent = 'Terminal not running';
}, 2000);

let raf = 0;
new ResizeObserver(() => {
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(render);
}).observe($('stage'));
document.fonts.ready.then(render);
