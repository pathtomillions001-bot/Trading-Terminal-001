/** Shared REST and WebSocket plumbing: timeouts, one socket per stream, reconnect with back-off. */
const MAX_PARALLEL = 6;
const hosts = new Map();

/** A few requests at a time per exchange. If it says we ask too much, everything to it waits. */
export async function getJson(url, timeoutMs = 10000) {
  const { host } = new URL(url);
  if (!hosts.has(host)) hosts.set(host, { active: 0, queue: [], until: 0 });
  const h = hosts.get(host);
  if (h.active >= MAX_PARALLEL) await new Promise(r => h.queue.push(r));
  else h.active++;
  try {
    const left = h.until - Date.now();
    if (left > 0) throw new Error(`${host}: asked us to slow down, waiting ${Math.ceil(left / 1000)}s`);
    return await request(url, timeoutMs, h);
  } finally {
    const next = h.queue.shift();
    if (next) next(); // hands over this place in line
    else h.active--;
  }
}

async function request(url, timeoutMs, h) {
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    const why = err.name === 'TimeoutError' ? 'timed out' : err.cause?.code || err.message;
    throw new Error(`${new URL(url).host}: ${why}`);
  }
  if (!res.ok) {
    if (res.status === 429 || res.status === 418) h.until = Date.now() + 1000 * (Number(res.headers.get('retry-after')) || 60);
    const body = (await res.text().catch(() => '')).slice(0, 120);
    const blocked = res.status === 451 || res.status === 403 ? ' (blocked from this location)' : '';
    throw new Error(`${new URL(url).host}: HTTP ${res.status}${blocked} ${body}`.trim());
  }
  return res.json();
}

/** A socket that reconnects itself. Silence longer than `silentMs` counts as a dead connection. */
export class LiveSocket {
  constructor({ url, onOpen, onMessage, onState, silentMs = 60000, ping = null }) {
    Object.assign(this, { url, onOpen, onMessage, onState, silentMs, ping });
    this.closed = false;
    this.attempt = 0;
    this.lastAt = 0;
    this.open();
    this.timer = setInterval(() => this.tick(), 15000);
  }

  open() {
    if (this.closed) return;
    const ws = new WebSocket(this.url);
    this.ws = ws;
    this.lastAt = Date.now();
    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.onOpen?.(ws);
      this.onState?.(true);
    };
    ws.onmessage = ev => {
      if (this.ws !== ws) return;
      this.lastAt = Date.now();
      this.attempt = 0;
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      this.onMessage(msg);
    };
    ws.onerror = () => {};
    ws.onclose = () => this.ws === ws && this.retry('connection closed');
  }

  retry(reason) {
    if (this.closed) return;
    const old = this.ws;
    this.ws = null;
    try {
      old?.close();
    } catch { /* already closed */ }
    this.onState?.(false, reason);
    const wait = Math.min(60000, 1000 * 2 ** this.attempt++);
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.open(), wait);
  }

  tick() {
    if (!this.ws) return;
    if (Date.now() - this.lastAt > this.silentMs) return this.retry('no data');
    if (this.ping && this.ws.readyState === 1) this.ws.send(JSON.stringify(this.ping));
  }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    clearTimeout(this.retryTimer);
    this.ws?.close();
  }
}

/** (bids − asks) / (bids + asks) over the levels given, in %. */
export function imbalance(bids, asks) {
  let b = 0;
  let a = 0;
  for (const [, q] of bids) b += Number(q);
  for (const [, q] of asks) a += Number(q);
  return a + b > 0 ? ((b - a) / (b + a)) * 100 : null;
}
