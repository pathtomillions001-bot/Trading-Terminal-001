export const UP = '46,229,157';
export const DN = '255,72,104';
export const rgb = side => (side > 0 ? UP : side < 0 ? DN : '170,182,192');
const MONO = '"JetBrains Mono", monospace';

/** Size a canvas to its box at the screen's pixel density. */
export function fit(cv) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = cv.clientWidth;
  const h = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
  }
  const c = cv.getContext('2d');
  c.setTransform(dpr, 0, 0, dpr, 0, 0);
  c.clearRect(0, 0, w, h);
  return { c, w, h };
}

const label = (c, text, x, y, { size = 9, color = '#8b98a3', align = 'left' } = {}) => {
  c.font = `600 ${size}px ${MONO}`;
  c.fillStyle = color;
  c.textAlign = align;
  c.textBaseline = 'middle';
  c.fillText(text, x, y);
};

/** Volume profile: grey = side unknown, green / red = aggressive buying / selling. */
export function drawProfile(cv, t, price, fmt) {
  const { c, w, h } = fit(cv);
  if (h < 12) return;
  const p = t.profile;
  const n = p.all.length;
  const lo = Math.min(p.lo, price);
  const hi = Math.max(p.hi, price);
  const y = v => h - 3 - ((v - lo) / (hi - lo || 1)) * (h - 6);
  const max = Math.max(...p.all, 1);
  const bh = Math.max(1, ((p.hi - p.lo) / (hi - lo || 1)) * (h - 6) / n);
  const col = rgb(t.group);
  if (t.zone) {
    const a = Math.max(0, y(t.zone.hi));
    const b = Math.min(h, y(t.zone.lo));
    if (b > a) {
      c.fillStyle = `rgba(${rgb(t.zone.side)},.16)`;
      c.fillRect(0, a, w, Math.max(2, b - a));
      c.strokeStyle = `rgba(${rgb(t.zone.side)},.55)`;
      c.strokeRect(0.5, a + 0.5, w - 1, Math.max(2, b - a) - 1);
    }
  }
  for (let i = 0; i < n; i++) {
    const yy = y(p.lo + ((i + 0.5) / n) * (p.hi - p.lo));
    const len = (p.all[i] / max) * w * 0.74;
    const area = i >= p.low && i <= p.high;
    c.fillStyle = i === p.peak ? '#eef3f6' : `rgba(150,164,176,${area ? 0.5 : 0.26})`;
    c.fillRect(2, yy - bh * 0.36, len, Math.max(0.7, bh * 0.72));
    const known = p.buy[i] + p.sell[i];
    if (known > 0 && i !== p.peak) {
      const net = (p.buy[i] - p.sell[i]) / max;
      c.fillStyle = `rgba(${rgb(net)},.85)`;
      c.fillRect(2, yy - bh * 0.36, Math.max(1, Math.abs(net) * w * 0.74), Math.max(0.7, bh * 0.72));
    }
  }
  const poc = p.lo + ((p.peak + 0.5) / n) * (p.hi - p.lo);
  c.strokeStyle = 'rgba(238,243,246,.45)';
  c.setLineDash([2, 3]);
  c.beginPath();
  c.moveTo(2, y(poc));
  c.lineTo(w, y(poc));
  c.stroke();
  c.setLineDash([]);
  if (h > 34 && w > 70) {
    const text = fmt(poc);
    c.font = `700 9px ${MONO}`;
    const tw = c.measureText(text).width + 7;
    const yy = Math.min(h - 7, Math.max(7, y(poc)));
    c.fillStyle = '#dfe6ea';
    c.fillRect(w - tw, yy - 6, tw, 12);
    label(c, text, w - tw / 2, yy + 0.5, { color: '#07100c', align: 'center' });
  }
  c.fillStyle = `rgb(${col})`;
  c.beginPath();
  c.moveTo(w, y(price) - 3);
  c.lineTo(w - 5, y(price));
  c.lineTo(w, y(price) + 3);
  c.fill();
}

/** Candles with zone, VWAP and the plan's price tags down the right side. */
export function drawChart(cv, chart, { side, zones = [], tags = [], fmt, big = false }) {
  const { c, w, h } = fit(cv);
  if (w < 60 || h < 30 || !chart?.bars.length) return;
  c.font = `700 ${big ? 11 : 9.5}px ${MONO}`;
  const tagW = tags.length ? Math.max(...tags.map(t => c.measureText(`${t.k} ${fmt(t.p)}`).width)) + 10 : 0;
  const right = w - tagW - (tagW ? 14 : 4);
  const bars = chart.bars;
  const span = Math.max(...bars.map(b => b[1])) - Math.min(...bars.map(b => b[2]));
  let lo = Math.min(...bars.map(b => b[2]));
  let hi = Math.max(...bars.map(b => b[1]));
  // stretch for the plan's levels, but never squash the candles below 40% of the height
  const [lo0, hi0] = [lo - span * 0.75, hi + span * 0.75];
  for (const t of tags) {
    lo = Math.min(lo, Math.max(t.p, lo0));
    hi = Math.max(hi, Math.min(t.p, hi0));
  }
  const pad = 9;
  const y = v => pad + ((hi - v) / (hi - lo || 1)) * (h - pad * 2);
  const clampY = v => Math.min(h - 8, Math.max(8, y(v)));
  const step = (right - 4) / bars.length;
  const x = i => 4 + (i + 0.5) * step;

  for (const z of zones) {
    const i = Math.max(0, (z.t - chart.t0) / (chart.min * 60e3));
    if (i >= bars.length) continue;
    const a = Math.max(1, y(z.hi));
    const b = Math.min(h - 1, y(z.lo));
    if (b <= a) continue;
    c.fillStyle = `rgba(${rgb(z.side)},.17)`;
    c.fillRect(x(i), a, right - x(i), Math.max(2, b - a));
    c.strokeStyle = `rgba(${rgb(z.side)},.6)`;
    c.lineWidth = 1;
    c.strokeRect(x(i) + 0.5, a + 0.5, right - x(i), Math.max(2, b - a));
    if (z.text) label(c, z.text, x(i) - 3, Math.min(h - 6, Math.max(6, (a + b) / 2)), { size: 8, color: `rgb(${rgb(z.side)})`, align: x(i) > 40 ? 'right' : 'left' });
  }
  const body = Math.max(1, step * 0.62);
  bars.forEach(([o, hh, l, cl], i) => {
    const up = cl >= o;
    c.fillStyle = `rgba(${up ? UP : DN},${up === side > 0 ? 0.95 : 0.6})`;
    c.fillRect(x(i) - 0.4, y(hh), 0.8, Math.max(1, y(l) - y(hh)));
    c.fillRect(x(i) - body / 2, y(Math.max(o, cl)), body, Math.max(1, Math.abs(y(o) - y(cl))));
  });
  c.strokeStyle = '#8fa3ff';
  c.lineWidth = 1.1;
  c.setLineDash([2, 2]);
  c.beginPath();
  chart.vwap.forEach((v, i) => (i ? c.lineTo(x(i), y(v)) : c.moveTo(x(i), y(v))));
  c.stroke();
  c.setLineDash([]);
  if (h > 60) label(c, 'VWAP', 6, Math.max(8, y(chart.vwap[0]) - 7), { size: 8, color: '#8fa3ff' });

  // tags must not overlap: push them apart top to bottom, then back up from the bottom edge
  const gap = big ? 18 : 15;
  // on a short card keep the stop and targets; the zone is drawn on the chart anyway
  const room = Math.max(1, Math.floor((h - 2) / gap));
  const fits = tags.length > room ? tags.filter(t => t.k !== 'Z').slice(-room) : tags;
  const placed = [...fits].sort((a, b) => b.p - a.p).map(t => ({ ...t, y: clampY(t.p) }));
  placed.forEach((t, i) => { if (i) t.y = Math.max(t.y, placed[i - 1].y + gap); });
  for (let i = placed.length - 1, limit = h - 8; i >= 0; i--, limit -= gap) placed[i].y = Math.min(placed[i].y, limit);
  const last = bars.at(-1)[3];
  for (const t of placed) {
    const off = Math.abs(clampY(t.p) - y(t.p)) > 1;
    c.strokeStyle = `rgba(${t.c},.55)`;
    c.lineWidth = 1;
    c.setLineDash(off ? [1, 3] : []);
    c.beginPath();
    c.moveTo(right - 14, clampY(t.p));
    c.lineTo(right + 4, clampY(t.p));
    c.lineTo(w - tagW, t.y);
    c.stroke();
    c.setLineDash([]);
    c.fillStyle = 'rgba(4,8,10,.92)';
    c.strokeStyle = `rgb(${t.c})`;
    c.beginPath();
    c.roundRect(w - tagW + 0.5, t.y - 6.5, tagW - 1, 13, 2.5);
    c.fill();
    c.stroke();
    label(c, `${t.k} ${fmt(t.p)}`, w - tagW / 2, t.y + 0.5, { size: big ? 11 : 9.5, color: `rgb(${t.c})`, align: 'center' });
  }
  c.fillStyle = '#fff';
  c.shadowColor = `rgb(${rgb(side)})`;
  c.shadowBlur = 10;
  c.beginPath();
  c.arc(x(bars.length - 1), y(last), 3, 0, 7);
  c.fill();
  c.shadowBlur = 0;
}

/* ---- left side: today against the past, and the lines into the tiles ---- */

let cache = { key: '' };

function pastLayer(key, w, h, g, past) {
  if (cache.key === key) return cache;
  const cv = document.createElement('canvas');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = w * dpr;
  cv.height = h * dpr;
  const c = cv.getContext('2d');
  c.scale(dpr, dpr);
  c.beginPath();
  c.rect(g.x0, g.top, g.x1 - g.x0, g.bottom - g.top);
  c.clip();
  c.globalCompositeOperation = 'lighter';
  for (const line of past) {
    const end = line[Math.min(line.length - 1, g.slots)];
    const a = Math.min(1, Math.abs(end) / g.max);
    c.strokeStyle = `rgba(${rgb(end)},${0.3 + a * 0.42})`;
    c.lineWidth = 0.9;
    c.beginPath();
    for (let i = 0; i <= g.slots && i < line.length; i++) c.lineTo(g.x(i), g.y(line[i]));
    c.stroke();
    // thin fill down to the open builds the glow where many days ran together
    c.lineTo(g.x1, g.zero);
    c.lineTo(g.x0, g.zero);
    c.fillStyle = `rgba(${rgb(end)},.013)`;
    c.fill();
  }
  // punch a fine mesh through it
  c.globalCompositeOperation = 'destination-out';
  c.fillStyle = 'rgba(0,0,0,.42)';
  for (let y = g.top; y < g.bottom; y += 3) c.fillRect(g.x0, y, g.x1 - g.x0, 1);
  for (let x = g.x0; x < g.x1; x += 3) c.fillRect(x, g.top, 1, g.bottom - g.top);
  cache = { key, cv };
  return cache;
}

export function drawFlow(cv, { state, lanes, visible, rects, splitY, leftW, tilesOn, links }) {
  const { c, w, h } = fit(cv);
  const compact = leftW > w * 0.9;
  const g = { x0: 42, x1: Math.round(leftW * (compact ? 0.94 : 0.735)), top: 62, bottom: h - 12, slots: Math.max(8, state.slot + 1) };
  g.zero = Math.round((g.top + g.bottom) / 2);
  const gateR = compact ? g.x1 : Math.round(leftW * 0.86);
  const shown = lanes.filter(l => visible.has(l.id));
  const past = shown.flatMap(l => l.past).filter(p => p.length > 1);
  const today = state.markets.filter(m => m.ready && visible.has(m.id));
  const ends = [...past.flatMap(p => p.slice(0, g.slots + 1).map(Math.abs))].sort((a, b) => a - b);
  g.max = Math.max(0.5, ends[Math.floor(ends.length * 0.995)] || 0, ...today.flatMap(m => m.today.map(Math.abs))) * 1.04;
  g.x = i => g.x0 + (i / g.slots) * (g.x1 - g.x0);
  g.y = v => g.zero - (v / g.max) * ((g.bottom - g.top) / 2);

  // buying against selling, minute by minute
  const n = state.flow.length;
  const sw = (g.x1 - g.x0) / n;
  c.strokeStyle = 'rgba(150,164,176,.3)';
  c.beginPath();
  c.moveTo(g.x0, 32);
  c.lineTo(g.x1, 32);
  c.stroke();
  state.flow.forEach((v, i) => {
    if (v === null) return;
    const len = Math.max(1, Math.min(1, Math.abs(v) * 1.8) * 20);
    c.fillStyle = `rgba(${rgb(v)},${0.45 + 0.5 * (i / n)})`;
    c.fillRect(g.x0 + i * sw, v > 0 ? 32 - len : 32, Math.max(1, sw - 1), len);
  });
  label(c, 'BUYING / SELLING, LAST 90 MIN', g.x0, 6, { size: 8 });

  // axis
  c.fillStyle = `rgb(${UP})`;
  c.fillRect(16, g.top, 3, g.zero - g.top);
  c.fillStyle = `rgb(${DN})`;
  c.fillRect(16, g.zero, 3, g.bottom - g.zero);
  c.fillStyle = '#fff';
  c.fillRect(13, g.zero - 1, 9, 2);
  const stepV = g.max > 2.4 ? 1 : 0.5;
  for (let v = stepV; v < g.max; v += stepV) {
    for (const s of [1, -1]) {
      const yy = g.y(v * s);
      c.fillStyle = 'rgba(150,164,176,.10)';
      c.fillRect(g.x0, yy, g.x1 - g.x0, 1);
      label(c, `${s > 0 ? '+' : '−'}${v}×`, 23, yy, { size: 8 });
    }
  }

  if (past.length) {
    const key = [w, h, leftW, g.slots, g.max.toFixed(1), state.dayStart, [...visible].join(), past.length].join('|');
    g.max = Number(g.max.toFixed(1)); // the cached layer and today's lines must share one scale
    c.drawImage(pastLayer(key, w, h, g, past).cv, 0, 0, w, h);
  }

  // the gate: how many tiles are bullish and bearish
  const total = tilesOn.up + tilesOn.dn || 1;
  if (!compact && rects.length) {
    const half = (g.bottom - g.top) / 2;
    const gu = g.top + Math.max(8, half * 0.9 * (tilesOn.up / total));
    const gd = g.bottom - Math.max(8, half * 0.9 * (tilesOn.dn / total));
    const wedge = (side, y0, y1) => {
      const grad = c.createLinearGradient(g.x1, 0, gateR, 0);
      grad.addColorStop(0, `rgba(${rgb(side)},.10)`);
      grad.addColorStop(1, `rgba(${rgb(side)},.42)`);
      c.fillStyle = grad;
      c.beginPath();
      c.moveTo(g.x1, y0);
      c.lineTo(gateR, y0);
      c.lineTo(gateR, y1);
      c.quadraticCurveTo(g.x1 + 14, (y1 + g.zero) / 2, g.x1, g.zero);
      c.fill();
      c.fillStyle = `rgba(${rgb(side)},.8)`;
      c.fillRect(gateR - 2, Math.min(y0, y1), 2, Math.abs(y1 - y0));
    };
    wedge(1, g.top, gu);
    wedge(-1, g.bottom, gd);
    c.fillStyle = 'rgba(4,6,9,.55)';
    for (let y = g.top; y < g.bottom; y += 3) c.fillRect(g.x1, y, gateR - g.x1, 1);
    c.fillStyle = 'rgba(230,240,245,.75)';
    c.fillRect(g.x1 - 1, g.top, 1.5, g.bottom - g.top);

    const curve = (x0, y0, x1, y1, col, lw) => {
      c.strokeStyle = col;
      c.lineWidth = lw;
      c.beginPath();
      c.moveTo(x0, y0);
      c.bezierCurveTo(x0 + (x1 - x0) * 0.5, y0, x0 + (x1 - x0) * 0.5, y1, x1, y1);
      c.stroke();
    };
    for (const side of [1, -1]) {
      const list = rects.filter(r => r.group === side).sort((a, b) => a.cy - b.cy);
      list.forEach((r, i) => {
        const f = (i + 0.5) / list.length;
        const y0 = side > 0 ? g.top + f * (gu - g.top) : gd + f * (g.bottom - gd);
        for (const o of [-3, 0, 3]) curve(gateR, y0 + o * 0.6, r.x, r.cy + o * 2.2, `rgba(${rgb(side)},${o ? 0.22 : 0.6})`, o ? 0.7 : 1.1);
      });
    }
    const split = tilesOn.up && tilesOn.dn; // the white line runs between the two groups
    if (split) curve(gateR, g.zero, leftW + 2, splitY, 'rgba(220,230,238,.6)', 1.3);
    c.fillStyle = 'rgba(220,230,238,.6)';
    c.fillRect(g.x1, g.zero - 0.6, gateR - g.x1, 1.3);
    if (split && links.length) c.fillRect(leftW, splitY - 0.6, links[0].x1 - leftW, 1.2);
    for (const [x, y] of split ? [[gateR, g.zero], [leftW + 2, splitY]] : [[gateR, g.zero]]) {
      c.fillStyle = '#e8eef2';
      c.beginPath();
      c.arc(x, y, 3.2, 0, 7);
      c.fill();
    }
    label(c, String(total), gateR + 7, g.zero - 9, { size: 9, color: '#c9d3da' });
    for (const l of links) {
      const grad = c.createLinearGradient(l.x0, 0, l.x1, 0);
      grad.addColorStop(0, `rgba(${rgb(l.side)},.15)`);
      grad.addColorStop(1, `rgba(${rgb(l.side)},.7)`);
      c.fillStyle = grad;
      const m = (l.x0 + l.x1) / 2;
      c.beginPath();
      c.moveTo(l.x0, l.y0 - 5);
      c.bezierCurveTo(m, l.y0 - 5, m, l.y1 - 9, l.x1, l.y1 - 9);
      c.lineTo(l.x1, l.y1 + 9);
      c.bezierCurveTo(m, l.y1 + 9, m, l.y0 + 5, l.x0, l.y0 + 5);
      c.fill();
    }
  }

  // today, on top
  c.fillStyle = 'rgba(235,242,246,.85)';
  c.fillRect(g.x0, g.zero - 0.5, g.x1 - g.x0, 1);
  const tags = [];
  for (const m of today) {
    const v = m.today.at(-1);
    const col = rgb(v);
    c.lineJoin = 'round';
    c.beginPath();
    m.today.forEach((p, i) => c.lineTo(g.x(i), g.y(p)));
    c.strokeStyle = `rgba(${col},.35)`;
    c.lineWidth = 6;
    c.stroke();
    c.strokeStyle = '#f4f8fa';
    c.lineWidth = 1.8;
    c.stroke();
    tags.push({ m, y: g.y(v), at: g.y(v), col, x: g.x(m.today.length - 1) });
  }
  tags.sort((a, b) => a.y - b.y).forEach((t, i) => { if (i) t.y = Math.max(t.y, tags[i - 1].y + 16); });
  for (const t of tags) {
    c.fillStyle = `rgb(${t.col})`;
    c.beginPath();
    c.arc(t.x, t.at, 3.5, 0, 7);
    c.fill();
    c.fillStyle = `rgb(${t.col})`;
    c.beginPath();
    c.roundRect(t.x - 42, t.y - 7, 32, 14, 2);
    c.fill();
    label(c, t.m.short, t.x - 26, t.y + 0.5, { size: 10, color: '#04110b', align: 'center' });
  }
}
