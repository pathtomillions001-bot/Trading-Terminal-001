import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MARKETS } from './config.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };

const readJson = req => new Promise((resolve, reject) => {
  let body = '';
  req.on('data', c => {
    body += c;
    if (body.length > 65536) { reject(new Error('request too large')); req.destroy(); }
  });
  req.on('end', () => {
    try { resolve(body ? JSON.parse(body) : {}); } catch { reject(new Error('bad JSON')); }
  });
  req.on('error', reject);
});

/** Settings and trading commands are only accepted from this same computer, never over the network. */
const loopback = req => {
  const a = req.socket.remoteAddress || '';
  return a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
};

/** The page, its data, and one live stream. The only writable routes are the MT5 panel, same-computer only. */
export function createServer(terminal) {
  const clients = new Map(); // response → the view it shows
  const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
  const free = c => c.writableLength < 2e6; // skip a client that fell behind
  terminal.onState = () => {
    const made = new Map(); // clients on the same view share one message
    for (const [c, view] of clients) {
      if (!free(c)) continue;
      if (!made.has(view)) made.set(view, event('state', terminal.view(view)));
      c.write(made.get(view));
    }
  };
  terminal.onSignal = s => {
    for (const c of clients.keys()) c.write(event('signal', s));
    terminal.executeSignal?.(s); // MT5 auto-trade hook: a no-op unless switched on in the panel
  };
  if (terminal.mt5) {
    terminal.mt5.onExec = rec => {
      for (const c of clients.keys()) c.write(event('mt5exec', rec));
    };
  }

  const json = (res, data, code = 200) => {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(data));
  };

  const known = new Set(terminal.markets.flatMap(m => [m.cfg.id, m.cfg.group]));

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const asked = url.searchParams.get('view');
    const view = known.has(asked) ? asked : 'best';

    if (req.method === 'POST') {
      if (!['/api/mt5/settings', '/api/mt5/test', '/api/mt5/closeall'].includes(url.pathname)) return json(res, { error: 'not found' }, 404);
      if (!loopback(req)) return json(res, { error: 'MT5 settings can only be changed from this computer' }, 403);
      if (!terminal.mt5) return json(res, { error: 'MT5 is not available' }, 503);
      try {
        const body = await readJson(req);
        if (url.pathname === '/api/mt5/settings') return json(res, { ok: true, settings: terminal.mt5.save(body) });
        if (url.pathname === '/api/mt5/test') {
          if (body && Object.keys(body).length) terminal.mt5.save(body);
          return json(res, await terminal.mt5.testConnection());
        }
        if (url.pathname === '/api/mt5/closeall') return json(res, await terminal.mt5.closeAll());
        return json(res, { error: 'not found' }, 404);
      } catch (err) {
        return json(res, { error: err.message }, 400);
      }
    }
    if (req.method !== 'GET') return json(res, { error: 'read only' }, 405);

    if (url.pathname === '/api/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
      if (terminal.state) res.write(event('state', terminal.view(view)));
      clients.set(res, view);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (url.pathname === '/api/state') return json(res, terminal.view(view));
    if (url.pathname === '/api/lanes') return json(res, terminal.getLanes(view));
    if (url.pathname === '/api/mt5') {
      return json(res, terminal.mt5
        ? { settings: terminal.mt5.publicSettings(), summary: terminal.mt5.summary(), executions: terminal.mt5.recentExecutions(), markets: MARKETS.map(m => ({ id: m.id, mt5: m.mt5, name: m.name })) }
        : { error: 'MT5 is not available' }, terminal.mt5 ? 200 : 503);
    }
    if (url.pathname === '/api/detail') {
      const d = terminal.detail(url.searchParams.get('m'), url.searchParams.get('tf'));
      return d ? json(res, d) : json(res, { error: 'not found' }, 404);
    }
    let file;
    try {
      file = path.normalize(path.join(ROOT, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)));
    } catch {
      return json(res, { error: 'bad path' }, 400);
    }
    if (!file.startsWith(ROOT + path.sep)) return json(res, { error: 'not found' }, 404);
    fs.readFile(file, (err, body) => {
      if (err) return json(res, { error: 'not found' }, 404);
      const type = TYPES[path.extname(file)] || 'application/octet-stream';
      res.writeHead(200, { 'content-type': type, 'cache-control': file.endsWith('.woff2') ? 'max-age=604800' : 'no-cache' });
      res.end(body);
    });
  });
  server.dropClients = () => {
    for (const c of clients.keys()) c.end();
  };
  return server;
}
