// TradingView public screener (no login, no cookies). Used for:
//   - the stock universe (top N by market cap per exchange)
//   - fundamentals history (annual up to ~20y, quarterly up to ~8y)
// This is an unofficial endpoint: it can change or rate-limit at any time.

import { fetchJson, UpstreamError } from './http.js';

// Common stocks + ADRs ("dr"), without preferreds / warrants / units / funds.
const STOCK_FILTER = [
  { left: 'type', operation: 'in_range', right: ['stock', 'dr'] },
  { left: 'typespecs', operation: 'has_none_of', right: ['preferred', 'warrant', 'right', 'unit', 'etn', 'etf', 'fund'] },
];

const US_LISTED_EXCHANGES = ['NASDAQ', 'NYSE', 'AMEX'];
export const SUPPORTED_EXCHANGES = ['NASDAQ', 'NYSE', 'AMEX', 'OTC', 'TSE', 'KRX'];
const EXCHANGE_MARKET = { TSE: 'japan', KRX: 'korea' };

export const marketForSymbol = (symbol) => EXCHANGE_MARKET[symbol.split(':')[0]] ?? 'america';

const UNIVERSE_COLUMNS = [
  'name',
  'description',
  'exchange',
  'currency',
  'market_cap_basic',
  'sector',
  'industry',
  'net_income_fy',
  'total_revenue_fy',
  'close',
  'change',
  'price_earnings_ttm',
  'free_cash_flow_fy',
  'Perf.All',
];

const FISCAL_HISTORY_COLUMNS = [
  'fiscal_period_fy_h',
  'fiscal_period_end_fy',
  'net_income_fy_h',
  'earnings_per_share_diluted_fy_h',
  'fundamental_currency_code',
];

export const STOCK_COLUMNS = [
  'name',
  'description',
  'exchange',
  'sector',
  'industry',
  'close',
  'currency',
  'fundamental_currency_code',
  'market_cap_basic',
  'price_earnings_ttm',
  'earnings_per_share_diluted_ttm',
  'fiscal_period_fy_h',
  'fiscal_period_end_fy',
  'net_income_fy_h',
  'earnings_per_share_diluted_fy_h',
  'total_revenue_fy_h',
  'free_cash_flow_fy_h',
  'fiscal_period_end_fq',
  'net_income_fq_h',
  'total_revenue_fq_h',
  'Perf.Y',
  'Perf.5Y',
  'Perf.10Y',
  'Perf.All',
];

async function scan(body, market = 'america') {
  const payload = market === 'global'
    ? { options: { lang: 'en' }, ...body }
    : { options: { lang: 'en' }, markets: [market], ...body };
  return fetchJson(`https://scanner.tradingview.com/${market}/scan`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

const zip = (columns, values) => Object.fromEntries(columns.map((c, i) => [c, values[i] ?? null]));

function universeStock(symbol, d) {
  return {
    symbol,
    ticker: d.name ?? symbol.split(':')[1],
    name: d.description ?? d.name ?? symbol,
    exchange: d.exchange ?? symbol.split(':')[0],
    currency: d.currency ?? 'USD',
    sector: d.sector,
    marketCap: d.market_cap_basic,
    price: d.close,
    changePct: d.change,
    pe: d.price_earnings_ttm,
    revenue: d.total_revenue_fy,
    netIncome: d.net_income_fy,
    fcf: d.free_cash_flow_fy,
    sinceListingGain: Number.isFinite(d['Perf.All']) ? d['Perf.All'] / 100 : null,
  };
}

/**
 * Top `limit` companies of an exchange by market cap.
 * Share classes of the same company (GOOG/GOOGL, BRK.A/BRK.B, ...) are collapsed:
 * they report identical fundamentals, so we dedupe on (net income, revenue) and keep the
 * larger one. We over-fetch so that after deduping we still have `limit` companies.
 */
export async function fetchTopByMarketCap(exchange, limit) {
  const json = await scan({
    filter: [...STOCK_FILTER, { left: 'exchange', operation: 'equal', right: exchange }],
    symbols: { query: { types: [] }, tickers: [] },
    columns: UNIVERSE_COLUMNS,
    sort: { sortBy: 'market_cap_basic', sortOrder: 'desc' },
    range: [0, limit + 80],
  });
  if (!Array.isArray(json?.data)) throw new UpstreamError('TradingView screener returned no data');

  const seen = new Set();
  const out = [];
  for (const row of json.data) {
    const d = zip(UNIVERSE_COLUMNS, row.d);
    const fundamentalsKey = d.net_income_fy != null && d.total_revenue_fy != null ? `${d.net_income_fy}|${d.total_revenue_fy}` : null;
    if (fundamentalsKey) {
      if (seen.has(fundamentalsKey)) continue;
      seen.add(fundamentalsKey);
    }
    out.push(universeStock(row.s, d));
    if (out.length === limit) break;
  }
  return out.map((s, i) => ({ ...s, rank: i + 1 }));
}

// Direct quantum computing businesses and selected diversified companies with active
// quantum computing platforms or hardware. Ticker filters follow US exchange transfers.
const QUANTUM_TICKERS = [
  'AMD', 'AMPG', 'AMZN', 'BTQ', 'FORM', 'GFS', 'GOOG', 'HON', 'HQ', 'IBM', 'INFQ',
  'INTC', 'IONQ', 'IQMX', 'KEYS', 'MSFT', 'NVDA', 'PSQL', 'QBTS', 'QNT', 'QTEX',
  'QUBT', 'QXL', 'RGTI', 'XNDU',
];

// Gold producers and developers whose names do not identify the commodity. This
// includes diversified miners with gold mines or significant gold projects.
const GOLD_TICKERS = [
  'AEM', 'AG', 'ARIS', 'B', 'BMMX', 'BVN', 'CDE', 'CMCL', 'CNL', 'EXK', 'FCX', 'FSM',
  'HBM', 'HYMC', 'IAUX', 'IDR', 'ITRG', 'MAKO', 'MUX', 'NAK', 'NAMM', 'NEM', 'NVA',
  'PAAS', 'PPTA', 'RML', 'SBSW', 'SIND', 'SKE', 'SLSR', 'SSRM', 'THM', 'TXR', 'XPL',
];
const NON_MINER_GOLD_TICKERS = new Set(['GROY', 'OGG', 'RGLD']);

// Pinned stocks guaranteed to remain in the universe regardless of market-cap cutoff.
// US-listed tickers use name filters so exchange transfers keep working; OTC and international
// symbols use exact EXCHANGE:TICKER identifiers via the global scanner (USD financials + native price).
export const PINNED_US_TICKERS = [
  'AAOI', 'AEHR', 'AMAT', 'AMD', 'AMKR', 'AMZN', 'ARM', 'ASML', 'ASX', 'AVGO', 'AXTI',
  'BB', 'CIEN', 'COHR', 'CRDO', 'ETN', 'FCX', 'GLW', 'GOOGL', 'HYMC', 'IBM', 'KLIC',
  'LITE', 'LPTH', 'LRCX', 'META', 'MRVL', 'MSFT', 'MU', 'NBIS', 'NOK', 'NOW', 'NVDA',
  'NVTS', 'ONDS', 'ONTO', 'ORCL', 'RMBS', 'SKHY', 'SMTC', 'SNDK', 'SNPS', 'TER', 'UEC',
  'VICR', 'VRT', 'WDC',
];
export const PINNED_GLOBAL_SYMBOLS = ['OTC:IFNNY', 'TSE:6954', 'TSE:6981', 'KRX:005930'];

async function findStocks(filters) {
  const out = [];
  const size = 200;
  for (let start = 0; ; start += size) {
    const json = await scan({
      filter: [...STOCK_FILTER, { left: 'exchange', operation: 'in_range', right: US_LISTED_EXCHANGES }, ...filters],
      columns: UNIVERSE_COLUMNS,
      sort: { sortBy: 'name', sortOrder: 'asc' },
      range: [start, start + size],
    });
    if (!Array.isArray(json?.data)) throw new UpstreamError('TradingView screener returned no data');
    out.push(...json.data);
    if (json.data.length < size || out.length >= json.totalCount) return out;
  }
}

export async function fetchPinnedStocks() {
  const [usRows, globalJson] = await Promise.all([
    findStocks([{ left: 'name', operation: 'in_range', right: PINNED_US_TICKERS }]),
    scan({
      symbols: { query: { types: [] }, tickers: PINNED_GLOBAL_SYMBOLS },
      columns: UNIVERSE_COLUMNS,
    }, 'global'),
  ]);
  if (!Array.isArray(globalJson?.data)) throw new UpstreamError('TradingView global screener returned no data');
  return [...usRows, ...globalJson.data].map((row) => universeStock(row.s, zip(UNIVERSE_COLUMNS, row.d)));
}

export async function fetchThemeStocks() {
  const [namedQuantum, namedGold, known] = await Promise.all([
    findStocks([{ left: 'description', operation: 'match', right: 'Quantum' }]),
    findStocks([
      { left: 'industry', operation: 'in_range', right: ['Precious Metals', 'Other Metals/Minerals'] },
      { left: 'description', operation: 'match', right: 'Gold' },
    ]),
    findStocks([{ left: 'name', operation: 'in_range', right: [...QUANTUM_TICKERS, ...GOLD_TICKERS] }]),
  ]);

  const stocks = new Map();
  const add = (row, theme) => {
    const stock = stocks.get(row.s) ?? { ...universeStock(row.s, zip(UNIVERSE_COLUMNS, row.d)), themes: [] };
    if (!stock.themes.includes(theme)) stock.themes.push(theme);
    stocks.set(row.s, stock);
  };

  for (const row of namedQuantum) {
    const { description } = zip(UNIVERSE_COLUMNS, row.d);
    if (/\bquantum comput(?:ing|ers?)\b/i.test(description ?? '')) add(row, 'quantum');
  }
  for (const row of namedGold) {
    if (!NON_MINER_GOLD_TICKERS.has(row.s.split(':')[1])) add(row, 'gold');
  }
  for (const row of known) {
    const ticker = row.s.split(':')[1];
    if (QUANTUM_TICKERS.includes(ticker)) add(row, 'quantum');
    if (GOLD_TICKERS.includes(ticker)) add(row, 'gold');
  }
  return [...stocks.values()];
}

export async function fetchFiscalHistories(symbols) {
  const byMarket = new Map();
  for (const symbol of symbols) {
    const market = marketForSymbol(symbol);
    let list = byMarket.get(market);
    if (!list) byMarket.set(market, (list = []));
    list.push(symbol);
  }
  const batchSize = 150;
  const scans = [];
  for (const [market, list] of byMarket) {
    for (let i = 0; i < list.length; i += batchSize) {
      const tickers = list.slice(i, i + batchSize);
      scans.push(scan({
        symbols: { query: { types: [] }, tickers },
        columns: FISCAL_HISTORY_COLUMNS,
        range: [0, tickers.length],
      }, market));
    }
  }
  const batches = await Promise.all(scans);
  const histories = new Map();
  for (const batch of batches) {
    if (!Array.isArray(batch?.data)) throw new UpstreamError('TradingView fiscal histories unavailable');
    for (const row of batch.data) histories.set(row.s, zip(FISCAL_HISTORY_COLUMNS, row.d));
  }
  return histories;
}

/** Full fundamentals row for one symbol like "NASDAQ:AAPL" or "TSE:6954". */
export async function fetchFundamentals(symbol) {
  const json = await scan({
    symbols: { query: { types: [] }, tickers: [symbol] },
    columns: STOCK_COLUMNS,
  }, marketForSymbol(symbol));
  const row = json?.data?.[0];
  if (!row) throw new UpstreamError(`TradingView has no data for ${symbol}`, 404);
  return zip(STOCK_COLUMNS, row.d);
}

/**
 * One-shot WebSocket snapshot for TradingView-only fundamentals (profile, segments,
 * ownership, 20y valuation ratios, analyst estimates, dividends, balance-sheet health).
 * Returns `{}` on timeout/error so the scanner baseline still renders cleanly.
 */
export async function fetchRichFundamentals(symbol, timeoutMs = 6000) {
  if (typeof globalThis.WebSocket !== 'function') return {};
  return new Promise((resolve) => {
    const ws = new WebSocket(WS_URL, { headers: { Origin: WS_ORIGIN } });
    const sid = `qs_full_${Math.random().toString(36).slice(2, 10)}`;
    const merged = {};
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ws.readyState < 2) ws.close();
      resolve(val);
    };
    const timer = setTimeout(() => finish(merged), timeoutMs);
    timer.unref?.();

    ws.addEventListener('open', () => {
      ws.send(encodeFrame('set_auth_token', ['unauthorized_user_token']));
      ws.send(encodeFrame('quote_create_session', [sid]));
      ws.send(encodeFrame('quote_add_symbols', [sid, symbol]));
    });
    ws.addEventListener('message', (ev) => {
      for (const payload of parseFrames(String(ev.data))) {
        if (payload.startsWith('~h~')) {
          if (ws.readyState === 1) ws.send(`~m~${payload.length}~m~${payload}`);
          continue;
        }
        let msg;
        try {
          msg = JSON.parse(payload);
        } catch {
          continue;
        }
        if (msg.m === 'qsd' && msg.p?.[1]?.v) Object.assign(merged, msg.p[1].v);
        if (msg.m === 'quote_completed') return finish(merged);
      }
    });
    ws.addEventListener('error', () => finish(merged));
    ws.addEventListener('close', () => finish(merged));
  });
}

/* ------------------------------------------------ live WebSocket quote stream */

const WS_URL = 'wss://data.tradingview.com/socket.io/websocket';
const WS_ORIGIN = 'https://www.tradingview.com';
const LIVE_FIELDS = ['lp', 'ch', 'chp', 'lp_time', 'volume', 'market_cap_basic', 'current_session', 'prev_close_price'];
const IDLE_CLOSE_MS = 15_000;
const MAX_BACKOFF_MS = 30_000;

const finite = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);

export function encodeFrame(m, p) {
  const body = JSON.stringify({ m, p });
  return `~m~${body.length}~m~${body}`;
}

export function parseFrames(raw) {
  const frames = [];
  for (let i = 0; i < raw.length; ) {
    if (!raw.startsWith('~m~', i)) break;
    const end = raw.indexOf('~m~', i + 3);
    if (end === -1) break;
    const len = Number.parseInt(raw.slice(i + 3, end), 10);
    if (!Number.isFinite(len) || len < 0) break;
    const start = end + 3;
    if (start + len > raw.length) break;
    frames.push(raw.slice(start, start + len));
    i = start + len;
  }
  return frames;
}

/** Merge a raw TradingView `qsd` delta into the previous normalized quote. */
export function mergeQuote(prev, v) {
  const price = finite(v.lp) ?? prev?.price ?? null;
  if (price == null) return prev ?? null;
  const prevClose = finite(v.prev_close_price) ?? prev?.prevClose ?? null;
  const change = finite(v.ch) ?? (prevClose != null ? price - prevClose : prev?.change ?? null);
  const changePct = finite(v.chp) ?? (prevClose ? ((price - prevClose) / prevClose) * 100 : prev?.changePct ?? null);
  const rawCap = finite(v.market_cap_basic);
  const shares = rawCap != null && price > 0 ? rawCap / price : prev?._shares ?? null;
  const marketCap = rawCap ?? (shares != null ? shares * price : prev?.marketCap ?? null);

  return {
    price,
    prevClose,
    change,
    changePct,
    volume: finite(v.volume) ?? prev?.volume ?? null,
    marketCap,
    session: typeof v.current_session === 'string' ? v.current_session : prev?.session ?? null,
    time: finite(v.lp_time) ?? prev?.time ?? Math.floor(Date.now() / 1000),
    _shares: shares,
  };
}

const publicQuote = ({ _shares, ...rest }) => rest;

// One shared WebSocket multiplexed across all subscribed symbols; connects on demand
// and closes after 15s idle when no clients are watching.
const stream = {
  ws: null,
  sid: null,
  open: false,
  backoff: 1000,
  reconnectTimer: null,
  idleTimer: null,
  listeners: new Map(), // symbol -> Set<fn>
  latest: new Map(), // symbol -> merged quote
};

function send(m, p) {
  if (stream.ws && stream.open && stream.ws.readyState === 1) {
    stream.ws.send(encodeFrame(m, p));
  }
}

function sendSubscribe(symbols) {
  if (!symbols.length || !stream.sid) return;
  send('quote_add_symbols', [stream.sid, ...symbols]);
  send('quote_fast_symbols', [stream.sid, ...symbols]);
}

function disconnect() {
  clearTimeout(stream.reconnectTimer);
  stream.reconnectTimer = null;
  clearTimeout(stream.idleTimer);
  stream.idleTimer = null;
  stream.open = false;
  const ws = stream.ws;
  stream.ws = null;
  stream.sid = null;
  if (ws && ws.readyState < 2) ws.close();
}

function scheduleReconnect() {
  if (stream.reconnectTimer || stream.listeners.size === 0) return;
  const delay = stream.backoff;
  stream.backoff = Math.min(stream.backoff * 2, MAX_BACKOFF_MS);
  stream.reconnectTimer = setTimeout(() => {
    stream.reconnectTimer = null;
    if (stream.listeners.size > 0) connect();
  }, delay);
  stream.reconnectTimer.unref?.();
}

function connect() {
  if (stream.ws || typeof globalThis.WebSocket !== 'function') return;
  clearTimeout(stream.idleTimer);
  stream.idleTimer = null;

  const sid = `qs_${Math.random().toString(36).slice(2, 12)}`;
  const ws = new WebSocket(WS_URL, { headers: { Origin: WS_ORIGIN } });
  stream.ws = ws;
  stream.sid = sid;
  stream.open = false;

  ws.addEventListener('open', () => {
    if (stream.ws !== ws) return;
    stream.open = true;
    stream.backoff = 1000;
    send('set_auth_token', ['unauthorized_user_token']);
    send('quote_create_session', [sid]);
    send('quote_set_fields', [sid, ...LIVE_FIELDS]);
    sendSubscribe([...stream.listeners.keys()]);
  });

  ws.addEventListener('message', (ev) => {
    for (const payload of parseFrames(String(ev.data))) {
      if (payload.startsWith('~h~')) {
        if (ws.readyState === 1) ws.send(`~m~${payload.length}~m~${payload}`);
        continue;
      }
      let msg;
      try {
        msg = JSON.parse(payload);
      } catch {
        continue;
      }
      if (msg.m !== 'qsd' || !msg.p?.[1]?.v) continue;
      const sym = msg.p[1].n;
      const set = stream.listeners.get(sym);
      if (!set?.size) continue;
      const next = mergeQuote(stream.latest.get(sym), msg.p[1].v);
      if (!next) continue;
      stream.latest.set(sym, next);
      const out = publicQuote(next);
      for (const fn of set) {
        try {
          fn(out);
        } catch {
          /* isolate listener errors */
        }
      }
    }
  });

  const onClose = () => {
    if (stream.ws !== ws) return;
    stream.ws = null;
    stream.sid = null;
    stream.open = false;
    scheduleReconnect();
  };
  ws.addEventListener('close', onClose);
  ws.addEventListener('error', onClose);
}

/**
 * Subscribe to live quote ticks for a symbol like "NASDAQ:AAPL".
 * Returns an unsubscribe function.
 */
export function subscribeQuote(symbol, onQuote) {
  if (typeof globalThis.WebSocket !== 'function') {
    throw new UpstreamError('Live streaming requires Node 22+ with global WebSocket', 501);
  }
  clearTimeout(stream.idleTimer);
  stream.idleTimer = null;

  let set = stream.listeners.get(symbol);
  const isNewSymbol = !set;
  if (!set) {
    set = new Set();
    stream.listeners.set(symbol, set);
  }
  set.add(onQuote);

  const cached = stream.latest.get(symbol);
  if (cached) {
    queueMicrotask(() => {
      if (!stream.listeners.get(symbol)?.has(onQuote)) return;
      try {
        onQuote(publicQuote(cached));
      } catch {
        /* ignore */
      }
    });
  }

  if (!stream.ws) connect();
  else if (isNewSymbol && stream.open) sendSubscribe([symbol]);

  return () => {
    const cur = stream.listeners.get(symbol);
    if (!cur) return;
    cur.delete(onQuote);
    if (cur.size === 0) {
      stream.listeners.delete(symbol);
      stream.latest.delete(symbol);
      if (stream.open && stream.sid) send('quote_remove_symbols', [stream.sid, symbol]);
    }
    if (stream.listeners.size === 0 && !stream.idleTimer) {
      stream.idleTimer = setTimeout(disconnect, IDLE_CLOSE_MS);
      stream.idleTimer.unref?.();
    }
  };
}
