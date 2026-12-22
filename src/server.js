import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };

/** Read-only web server: the page, its data, and one live stream. Nothing can be changed through it. */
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
  };

  const json = (res, data, code = 200) => {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(data));
  };

  const known = new Set(terminal.markets.flatMap(m => [m.cfg.id, m.cfg.group]));

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const asked = url.searchParams.get('view');
    const view = known.has(asked) ? asked : 'best';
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
