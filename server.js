// Zero-dependency Node server: JSON API + SSE live quotes + static files.
//   GET /api/universe            top NASDAQ/NYSE plus quantum and gold stocks
//   GET /api/screener-history    cached fiscal-year growth and progress for the screener
//   GET /api/stock?s=NASDAQ:AAPL fundamentals + prices + valuation for one stock
//   GET /api/stream?s=NASDAQ:AAPL live price ticks (Server-Sent Events)

import http from 'node:http';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getUniverse, getScreenerHistory, getStock, subscribeQuote, isNotFound, startBackgroundRefresh } from './lib/service.js';
import { SUPPORTED_EXCHANGES } from './lib/tradingview.js';

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || undefined;
const PUBLIC_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const SYMBOL_RE = new RegExp(`^(${SUPPORTED_EXCHANGES.join('|')}):[A-Z0-9._-]{1,12}$`);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  res.end(JSON.stringify(body));
}

async function handleStream(url, req, res) {
  const symbol = (url.searchParams.get('s') ?? '').toUpperCase();
  if (!SYMBOL_RE.test(symbol)) return sendJson(res, 400, { error: 'Use ?s=EXCHANGE:TICKER, e.g. NASDAQ:AAPL or NYSE:BRK.B' });

  let unsubscribe;
  try {
    unsubscribe = subscribeQuote(symbol, (quote) => {
      if (!res.writableEnded) res.write(`data: ${JSON.stringify(quote)}\n\n`);
    });
  } catch (err) {
    console.error(`[stream] ${symbol}: ${err.message}`);
    return sendJson(res, err.status || 502, { error: err.message });
  }

  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-content-type-options': 'nosniff',
  });
  res.write(': connected\n\n');

  const keepalive = setInterval(() => {
    if (!res.writableEnded) res.write(': keepalive\n\n');
  }, 25_000);
  keepalive.unref?.();

  let cleaned = false;
  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    clearInterval(keepalive);
    unsubscribe();
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
}

async function handleApi(url, req, res) {
  try {
    if (url.pathname === '/api/universe') return sendJson(res, 200, await getUniverse());
    if (url.pathname === '/api/screener-history') {
      return sendJson(res, 200, await getScreenerHistory({ retry: url.searchParams.get('retry') === '1' }));
    }
    if (url.pathname === '/api/stock') {
      const symbol = (url.searchParams.get('s') ?? '').toUpperCase();
      if (!SYMBOL_RE.test(symbol)) return sendJson(res, 400, { error: 'Use ?s=EXCHANGE:TICKER, e.g. NASDAQ:AAPL or NYSE:BRK.B' });
      return sendJson(res, 200, await getStock(symbol));
    }
    if (url.pathname === '/api/stream') return handleStream(url, req, res);
    return sendJson(res, 404, { error: 'Unknown API route' });
  } catch (err) {
    console.error(`[api] ${url.pathname}${url.search}: ${err.message}`);
    return sendJson(res, isNotFound(err) ? 404 : 502, { error: err.message });
  }
}

async function serveStatic(url, res) {
  const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  try {
    const body = await readFile(file);
    res.writeHead(200, {
      'content-type': MIME[path.extname(file)] ?? 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-cache',
    });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  }
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET') return void res.writeHead(405).end();
  const url = new URL(req.url, 'http://localhost');
  return url.pathname.startsWith('/api/') ? handleApi(url, req, res) : serveStatic(url, res);
});

const NO_TUNNEL = process.argv.includes('--no-tunnel') || process.env.NO_TUNNEL === '1';
const CF_URL_RE = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;
let tunnelProc = null;
let tunnelRetry = null;

function startCloudflareTunnel(targetPort, attempt = 1) {
  console.log('Starting Cloudflare tunnel…');
  const child = spawn('cloudflared', ['tunnel', '--url', `http://localhost:${targetPort}`], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  tunnelProc = child;
  let foundUrl = false;
  let saw429 = false;

  const onChunk = (buf) => {
    const text = String(buf);
    if (text.includes('status 429')) saw429 = true;
    if (!foundUrl) {
      const match = CF_URL_RE.exec(text);
      if (match) {
        foundUrl = true;
        console.log(`\nPublic Cloudflare link: ${match[0]}\n(Press Ctrl+C to stop server & tunnel)\n`);
      }
    }
  };
  child.stdout.on('data', onChunk);
  child.stderr.on('data', onChunk);

  child.on('error', (err) => {
    tunnelProc = null;
    console.warn(
      err.code === 'ENOENT'
        ? 'Cloudflare tunnel skipped: cloudflared is not installed in PATH.'
        : `Cloudflare tunnel error: ${err.message}`,
    );
  });

  child.on('close', (code) => {
    if (tunnelProc === child) tunnelProc = null;
    if (!foundUrl && code !== 0 && code !== null && attempt < 3) {
      const delay = attempt * 3;
      console.warn(
        saw429
          ? `Cloudflare quick tunnel rate-limited (429); retrying in ${delay}s…`
          : `Cloudflare tunnel exited (${code}); retrying in ${delay}s…`,
      );
      tunnelRetry = setTimeout(() => startCloudflareTunnel(targetPort, attempt + 1), delay * 1000);
      tunnelRetry.unref?.();
    }
  });
}

function shutdown() {
  clearTimeout(tunnelRetry);
  if (tunnelProc && !tunnelProc.killed) tunnelProc.kill();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 500).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('exit', () => { if (tunnelProc && !tunnelProc.killed) tunnelProc.kill(); });

let port = PORT;
server.on('error', (err) => {
  if (err.code === 'EADDRINUSE' && !process.env.PORT && port < PORT + 20) {
    port += 1;
    console.warn(`Port ${port - 1} is in use, trying ${port}…`);
    server.listen(port, HOST);
    return;
  }
  console.error(err.code === 'EADDRINUSE' ? `Port ${port} is already in use.` : err.message);
  process.exit(1);
});
server.listen(port, HOST, () => {
  console.log(`Stock Analyzer running at http://${HOST || 'localhost'}:${port}`);
  startBackgroundRefresh();
  if (!NO_TUNNEL) startCloudflareTunnel(port);
});
