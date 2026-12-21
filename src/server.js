import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };

/** Read-only web server: the page, its data, and one live stream. Nothing can be changed through it. */
export function createServer(terminal) {
  const clients = new Set();
  const event = (name, data) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
  const send = msg => {
    for (const c of clients) if (c.writableLength < 2e6) c.write(msg); // skip a client that fell behind
  };
  terminal.onState = s => clients.size && send(event('state', s));
  terminal.onSignal = s => send(event('signal', s));

  const json = (res, data, code = 200) => {
    res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(data));
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (req.method !== 'GET') return json(res, { error: 'read only' }, 405);
    if (url.pathname === '/api/stream') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
      if (terminal.state) res.write(event('state', terminal.state));
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (url.pathname === '/api/state') return json(res, terminal.state ?? null);
    if (url.pathname === '/api/lanes') return json(res, terminal.getLanes());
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
    for (const c of clients) c.end();
  };
  return server;
}
